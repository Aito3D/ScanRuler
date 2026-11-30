// SPDX-License-Identifier: AGPL-3.0-only
// Who pays for new jobs, and how much API credit is left. The API tells a key
// nothing of its organisation's balance, so the person enters the balance the
// Console shows (after a top-up, say) and Eitri takes off what each run on
// API credits cost since, as the claude CLI reports it. Kept in jobs/billing.json.
import { mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AuthMode, JournalEvent } from '../../shared/src/journal.ts'
import { JOB_ID, readJournal } from './journal.ts'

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

const spends = new Map<string, { key: string; spent: number }>()

/** The balance entered, what was spent on API credits since, and what is left. */
export function creditsLeft(root: string, b: Billing = readBilling(root)): { balanceUsd: number; asOf: string; spentUsd: number; leftUsd: number } | null {
  if (!b.credits) return null
  const dir = join(root, 'jobs')
  let spent = 0
  for (const id of statSync(dir, { throwIfNoEntry: false }) ? readdirSync(dir) : []) {
    const path = join(dir, id, 'journal.jsonl')
    const st = JOB_ID.test(id) ? statSync(path, { throwIfNoEntry: false }) : undefined
    if (!st) continue
    // Each journal is read again only when it changed: the window asks every second.
    const key = `${st.size}:${st.mtimeMs}:${b.credits.asOf}`
    let hit = spends.get(path)
    if (hit?.key !== key) spends.set(path, (hit = { key, spent: apiSpendSince(readJournal(path), b.credits.asOf) }))
    spent += hit.spent
  }
  return { ...b.credits, spentUsd: spent, leftUsd: b.credits.balanceUsd - spent }
}
