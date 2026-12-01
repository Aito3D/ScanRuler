// SPDX-License-Identifier: AGPL-3.0-only
// Who pays for new jobs, and how much API credit is left. The API tells a key
// nothing of its organisation's balance, so the person enters the balance the
// Console shows (after a top-up, say) and Eitri takes off what each run on
// API credits cost since, as the claude CLI reports it. Kept in jobs/billing.json.
import { mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AuthMode, JournalEvent } from '../../shared/src/journal.ts'
import { cachedDerived, JOB_ID } from './journal.ts'
import { costOf, type Pricing } from './config.ts'

export interface Billing {
  /** The billing new jobs take when they choose none; null: the config's. */
  defaultAuth: AuthMode | null
  /** The balance the Console showed, and when it was entered. */
  credits: { balanceUsd: number; asOf: string } | null
}

const EMPTY: Billing = { defaultAuth: null, credits: null }
const fileOf = (root: string) => join(root, 'jobs', 'billing.json')

export function readBilling(root: string): Billing {
  try {
    return { ...EMPTY, ...JSON.parse(readFileSync(fileOf(root), 'utf8')) }
  } catch {
    return EMPTY
  }
}

export function writeBilling(root: string, b: Billing): void {
  mkdirSync(join(root, 'jobs'), { recursive: true })
  // Whole or not at all: a torn file would read as no billing, the balance entered lost.
  writeFileSync(`${fileOf(root)}.tmp`, JSON.stringify(b, null, 1))
  renameSync(`${fileOf(root)}.tmp`, fileOf(root))
}

/** What runs on API credits cost since `asOf`, USD: each session's total, as the CLI reported it. With `pricing`,
 *  the turns of a session that wrote no total (killed, crashed, still running) count at the configured price:
 *  without them ~21 real sessions cost nothing and the credit left read high. */
export function apiSpendSince(events: JournalEvent[], asOf: string, pricing?: Pricing): number {
  let auth: AuthMode | undefined
  let spent = 0
  // This session's turns before and after asOf: the balance entered already holds what the turns before it cost.
  let before = 0
  let after = 0
  let open: JournalEvent<'usage.recorded'>[] = []
  /** A session ended without its total: its turns since asOf, priced; they are not the next session's. */
  const lost = () => {
    if (auth === 'api_key' && pricing) for (const t of open) if (t.ts >= asOf && t.data.turn > 0) spent += priceOf(t, pricing)
    before = after = 0
    open = []
  }
  for (const e of events) {
    if (e.type === 'job.started' || e.type === 'agent.switched') {
      lost()
      auth = e.data.auth
    } else if (e.type === 'usage.recorded' && !e.data.total) {
      e.ts >= asOf ? after++ : before++
      open.push(e as JournalEvent<'usage.recorded'>)
    } else if (e.type === 'usage.recorded') {
      // shortcut: split by turns, not by each turn's tokens; exact only if the balance is entered between sessions.
      if (auth === 'api_key' && e.ts >= asOf) spent += ((e.data.costUsd ?? 0) * (before + after ? after / (before + after) : 1))
      before = after = 0
      open = []
    }
  }
  lost()
  return spent
}

const priceOf = (e: JournalEvent<'usage.recorded'>, pricing: Pricing) => (e.data.model && pricing.models[e.data.model] ? costOf(e.data.usage, pricing.models[e.data.model]) : 0)

/** What the whole job cost, every run of it, from its journal: metrics.jsonl misses a run that ended without its
 *  record (killed, recovered), which left one bench reference at $1.66 and 15 turns for $6.02 and 88. Each session at
 *  the CLI's total, else its streamed turns at the configured price. */
export function journalSpend(events: JournalEvent[], pricing: Pricing): { costUsd?: number; turns?: number } {
  let cost = 0
  let turns = 0
  let open: JournalEvent<'usage.recorded'>[] = []
  /** Turns no total followed (a session killed, or still running): counted as streamed. */
  const lost = () => {
    const streamed = open.filter((t) => t.data.turn > 0)
    cost += streamed.reduce((c, t) => c + priceOf(t, pricing), 0)
    turns += streamed.length
    open = []
  }
  for (const e of events) {
    // A run or a recovery begins: what is still open belongs to a session that never wrote its total.
    if (e.type === 'job.started' || e.type === 'job.recovered') lost()
    if (e.type !== 'usage.recorded') continue
    if (!e.data.total) {
      open.push(e as JournalEvent<'usage.recorded'>)
      continue
    }
    const streamed = open.filter((t) => t.data.turn > 0)
    cost += e.data.costUsd ?? streamed.reduce((c, t) => c + priceOf(t, pricing), 0)
    turns += e.data.costUsd !== undefined ? e.data.turn : streamed.length
    open = []
  }
  lost()
  return { costUsd: cost || undefined, turns: turns || undefined }
}

/** The balance entered, what was spent on API credits since, and what is left. */
export function creditsLeft(root: string, b: Billing = readBilling(root), pricing?: Pricing): { balanceUsd: number; asOf: string; spentUsd: number; leftUsd: number } | null {
  if (!b.credits) return null
  const dir = join(root, 'jobs')
  let spent = 0
  for (const id of statSync(dir, { throwIfNoEntry: false }) ? readdirSync(dir) : []) {
    if (!JOB_ID.test(id)) continue
    // Each journal is read again only when it changed: the window asks every second.
    const asOf = b.credits.asOf
    spent += cachedDerived(join(dir, id, 'journal.jsonl'), `spend:${asOf}`, (events) => apiSpendSince(events, asOf, pricing))
  }
  return { ...b.credits, spentUsd: spent, leftUsd: b.credits.balanceUsd - spent }
}
