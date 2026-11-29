// SPDX-License-Identifier: AGPL-3.0-only
// Who pays for new jobs, and how much API credit is left. The API tells a key
// nothing of its organisation's balance, so the person enters the balance the
// Console shows (after a top-up, say) and Eitri takes off what each run on
// API credits cost since, as the claude CLI reports it. Kept in jobs/billing.json.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AuthMode, JournalEvent } from '../../shared/src/journal.ts'
import { readJournal } from './journal.ts'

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
  writeFileSync(fileOf(root), JSON.stringify(b, null, 1))
}

/** What runs on API credits cost since `asOf`, USD: each session's total, as the CLI reported it. */
export function apiSpendSince(events: JournalEvent[], asOf: string): number {
  let auth: AuthMode | undefined
  let spent = 0
  for (const e of events) {
    if (e.type === 'job.started' || e.type === 'agent.switched') auth = e.data.auth
    else if (e.type === 'usage.recorded' && e.data.total && auth === 'api_key' && e.ts >= asOf) spent += e.data.costUsd ?? 0
  }
  return spent
}

/** The balance entered, what was spent on API credits since, and what is left. */
export function creditsLeft(root: string, b: Billing = readBilling(root)): { balanceUsd: number; asOf: string; spentUsd: number; leftUsd: number } | null {
  if (!b.credits) return null
  const dir = join(root, 'jobs')
  let spent = 0
  // shortcut: reads every journal on each ask (the window asks every few seconds); cache by size if jobs pile up.
  for (const id of existsSync(dir) ? readdirSync(dir) : []) {
    const path = join(dir, id, 'journal.jsonl')
    if (/^[\w.-]+$/.test(id) && existsSync(path)) spent += apiSpendSince(readJournal(path), b.credits.asOf)
  }
  return { ...b.credits, spentUsd: spent, leftUsd: b.credits.balanceUsd - spent }
}
