// SPDX-License-Identifier: AGPL-3.0-only
// What the pilot server says about itself: the tolerance profiles, token prices
// and whether a queue runs. Asked once per page; every reader shares the answer.
import { useEffect, useState } from 'react'
import { onLive } from './live.ts'

export interface ProfileInfo {
  name: string
  label: string
  tolerance: number
  /** The rest of the exit criteria, for the settings page to show what a profile asks. */
  minWithinPct?: number
  maxDeviation?: number
  maxVolumeErrorPct?: number
  edgeBreak?: number
}

export interface ModelPrice {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
}

/** What these tokens cost at a model's price per million tokens. */
export function costOf(u: { input_tokens: number; output_tokens: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number }, p: ModelPrice): number {
  return (u.input_tokens * p.input + u.output_tokens * p.output + (u.cache_read_input_tokens ?? 0) * p.cacheRead + (u.cache_creation_input_tokens ?? 0) * p.cacheWrite) / 1e6
}

export interface AgentInfo {
  models: { id: string; label: string }[]
  defaultModel: string | null
  defaultAuth: 'subscription' | 'api_key'
  /** Whether an API key is set up, so jobs can run on API credits. */
  apiKey: boolean
  onCreditExhausted: 'pause_queue' | 'fallback_subscription'
}

export interface ServerInfo {
  profiles: ProfileInfo[]
  defaultProfile: string | null
  pricing: { currency: string; models: Record<string, ModelPrice> }
  agent: AgentInfo
}

const EMPTY: ServerInfo = {
  profiles: [],
  defaultProfile: null,
  pricing: { currency: 'USD', models: {} },
  agent: { models: [], defaultModel: null, defaultAuth: 'subscription', apiKey: false, onCreditExhausted: 'pause_queue' },
}
let asked: Promise<ServerInfo> | null = null
const RETRY_MIN_MS = 1000
const RETRY_MAX_MS = 30_000
let retryMs = RETRY_MIN_MS
const infoReaders = new Set<() => void>()
/** After the settings change the defaults: every reader, mounted or not, asks the server again. */
export const forgetServerInfo = () => {
  asked = null
  infoReaders.forEach((f) => f())
}

export function useServerInfo(): ServerInfo {
  const [info, setInfo] = useState(EMPTY)
  const [round, setRound] = useState(0)
  useEffect(() => {
    const again = () => setRound((n) => n + 1)
    infoReaders.add(again)
    return () => void infoReaders.delete(again)
  }, [])
  useEffect(() => {
    asked ??= fetch('/api/profiles')
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((j: Partial<ServerInfo>) => {
        retryMs = RETRY_MIN_MS
        return { ...EMPTY, ...j, pricing: j.pricing ?? EMPTY.pricing, agent: j.agent ?? EMPTY.agent }
      })
      .catch(() => {
        // Not answered (the server starting, say): every reader asks again a little later, rather than keep nothing for good.
        asked = null
        setTimeout(forgetServerInfo, retryMs)
        retryMs = Math.min(retryMs * 2, RETRY_MAX_MS)
        return EMPTY
      })
    let live = true
    asked.then((i) => live && setInfo(i))
    return () => {
      live = false
    }
  }, [round])
  // Whether there is a key and who pays by default can change while the page is open: the billing poll has them.
  const b = useBilling()
  return b ? { ...info, agent: { ...info.agent, apiKey: b.apiKey, defaultAuth: b.defaultAuth } } : info
}

/** Whether `eitri serve` runs the queue (scans can be added, jobs moved), as the server sends it. */
export function useQueueInfo(): { serving: boolean; paused: string | null } {
  const [q, setQ] = useState({ serving: false, paused: null as string | null })
  useEffect(() => onLive<{ serving?: boolean; paused: string | null }>('queue', (j) => setQ({ serving: Boolean(j.serving), paused: j.paused })), [])
  return q
}

export interface BillingInfo {
  /** What new jobs take when they choose none. */
  defaultAuth: 'subscription' | 'api_key'
  /** Set in the window (null: the config decides). */
  chosen: 'subscription' | 'api_key' | null
  apiKey: boolean
  credits: { balanceUsd: number; asOf: string; spentUsd: number; leftUsd: number } | null
}

// One copy for the page, shared by every reader: the header, the add-scan dialog, the job's picker.
let billing: BillingInfo | null = null
const billingReaders = new Set<(b: BillingInfo) => void>()
let billingLive: (() => void) | null = null
const setBilling = (b: BillingInfo) => {
  billing = b
  billingReaders.forEach((f) => f(b))
}

export function useBilling(): BillingInfo | null {
  const [b, setB] = useState(billing)
  useEffect(() => {
    billingReaders.add(setB)
    billingLive ??= onLive<BillingInfo>('billing', (b) => b && setBilling(b))
    return () => {
      billingReaders.delete(setB)
      if (!billingReaders.size && billingLive) {
        billingLive()
        billingLive = null
      }
    }
  }, [])
  return b
}

/** Changes who pays for new jobs, or the balance the Console shows; returns an error to show, or null. */
export async function updateBilling(change: { defaultAuth?: 'subscription' | 'api_key' | null; balanceUsd?: number | null }): Promise<string | null> {
  try {
    const r = await fetch('/api/billing', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(change) })
    const body = await r.json().catch(() => null)
    if (!r.ok) return body?.error ?? String(r.status)
    setBilling(body)
    return null
  } catch (e) {
    return e instanceof Error ? e.message : String(e)
  }
}
