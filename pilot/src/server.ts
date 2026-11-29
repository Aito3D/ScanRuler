// SPDX-License-Identifier: AGPL-3.0-only
// What the pilot server says about itself: the tolerance profiles, token prices
// and whether a queue runs. Asked once per page; every reader shares the answer.
import { useEffect, useState } from 'react'

export interface ProfileInfo {
  name: string
  label: string
  tolerance: number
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

export function useServerInfo(): ServerInfo {
  const [info, setInfo] = useState(EMPTY)
  useEffect(() => {
    asked ??= fetch('/api/profiles')
      .then((r) => r.json())
      .then((j: Partial<ServerInfo>) => ({ ...EMPTY, ...j, pricing: j.pricing ?? EMPTY.pricing, agent: j.agent ?? EMPTY.agent }))
      .catch(() => {
        asked = null
        return EMPTY
      })
    let live = true
    asked.then((i) => live && setInfo(i))
    return () => {
      live = false
    }
  }, [])
  // Whether there is a key and who pays by default can change while the page is open: the billing poll has them.
  const b = useBilling()
  return b ? { ...info, agent: { ...info.agent, apiKey: b.apiKey, defaultAuth: b.defaultAuth } } : info
}

/** Whether `eitri serve` runs the queue (scans can be added, jobs moved), polled every few seconds. */
export function useQueueInfo(): { serving: boolean; paused: string | null } {
  const [q, setQ] = useState({ serving: false, paused: null as string | null })
  useEffect(() => {
    const load = () =>
      fetch('/api/queue')
        .then((r) => r.json())
        .then((j: { serving?: boolean; paused: string | null }) => setQ({ serving: Boolean(j.serving), paused: j.paused }))
        .catch(() => {})
    load()
    const timer = setInterval(() => !document.hidden && load(), 3000)
    return () => clearInterval(timer)
  }, [])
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

// One poll for the page, shared by every reader: the header, the add-scan dialog, the job's picker.
let billing: BillingInfo | null = null
const billingReaders = new Set<(b: BillingInfo) => void>()
let billingTimer: ReturnType<typeof setInterval> | null = null
const loadBilling = () =>
  fetch('/api/billing')
    .then((r) => (r.ok ? r.json() : null))
    .then((b: BillingInfo | null) => b && setBilling(b))
    .catch(() => {})
const setBilling = (b: BillingInfo) => {
  billing = b
  billingReaders.forEach((f) => f(b))
}

export function useBilling(): BillingInfo | null {
  const [b, setB] = useState(billing)
  useEffect(() => {
    billingReaders.add(setB)
    if (!billingTimer) {
      loadBilling()
      billingTimer = setInterval(() => !document.hidden && loadBilling(), 5000)
    }
    return () => {
      billingReaders.delete(setB)
      if (!billingReaders.size && billingTimer) {
        clearInterval(billingTimer)
        billingTimer = null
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
