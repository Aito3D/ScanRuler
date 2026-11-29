// SPDX-License-Identifier: AGPL-3.0-only
// Eitri's settings: orchestrator/config.json (the defaults, in the repository),
// overridden key by key by orchestrator/config.local.json (yours, git-ignored).
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { Budgets, Criteria } from '../../shared/src/journal.ts'
import type { AuthMode } from './agent.ts'

export interface Profile extends Criteria {
  label: string
}

export interface Config {
  units: string
  auth: { mode: AuthMode; queueMode: AuthMode | null; onCreditExhausted: 'pause_queue' | 'fallback_subscription' }
  /** models: what the pilot window offers to choose from, by the id the claude CLI takes. */
  agent: { model: string | null; planModel: string | null; models: { id: string; label: string }[] }
  defaultProfile: string
  profiles: Record<string, Profile>
  budgets: Budgets
  /** Prices per million tokens by model id, for the pilot window's cost estimate; none by default. */
  pricing: Pricing
}

/** A model id as the claude CLI's --model takes it: an alias (opus) or a full id. */
export const MODEL_ID = /^[\w.:\[\]-]{1,80}$/

export interface ModelPrice {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
}

export interface Pricing {
  currency: string
  models: Record<string, ModelPrice>
}

const DEFAULTS = fileURLToPath(new URL('../config.json', import.meta.url))
const LOCAL = fileURLToPath(new URL('../config.local.json', import.meta.url))

const merge = (a: any, b: any): any =>
  b && typeof b === 'object' && !Array.isArray(b) && a && typeof a === 'object' ? Object.fromEntries([...new Set([...Object.keys(a), ...Object.keys(b)])].map((k) => [k, merge(a[k], b[k])])) : (b ?? a)

/** Checks what a person could get wrong in the file; throws a message that says where. */
export function checkConfig(c: Config): Config {
  const num = (v: unknown, where: string, min = 0) => {
    if (typeof v !== 'number' || !Number.isFinite(v) || v <= min) throw new Error(`config: ${where} must be a number above ${min}`)
  }
  if (!['subscription', 'api_key'].includes(c.auth.mode)) throw new Error('config: auth.mode is subscription or api_key')
  if (c.auth.queueMode !== null && !['subscription', 'api_key'].includes(c.auth.queueMode)) throw new Error('config: auth.queueMode is subscription, api_key or null')
  if (!['pause_queue', 'fallback_subscription'].includes(c.auth.onCreditExhausted)) throw new Error('config: auth.onCreditExhausted is pause_queue or fallback_subscription')
  c.agent.models ??= []
  for (const m of c.agent.models) if (typeof m?.id !== 'string' || !MODEL_ID.test(m.id) || typeof m.label !== 'string') throw new Error('config: agent.models are { id, label }, id as the claude CLI takes it')
  c.pricing ??= { currency: 'USD', models: {} }
  if (typeof c.pricing.currency !== 'string' || !/^[A-Z]{3}$/.test(c.pricing.currency)) throw new Error('config: pricing.currency is a currency code such as USD or EUR')
  for (const [model, price] of Object.entries(c.pricing.models ?? {}))
    for (const k of ['input', 'output', 'cacheRead', 'cacheWrite'] as const) {
      const v = (price as Partial<ModelPrice>)[k]
      if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw new Error(`config: pricing.models.${model}.${k} must be a price per million tokens, 0 or more`)
    }
  for (const [name, p] of Object.entries(c.profiles)) {
    if (!/^[\w-]{1,40}$/.test(name)) throw new Error(`config: profile name "${name}"`)
    num(p.tolerance, `profiles.${name}.tolerance`)
    num(p.minWithinPct, `profiles.${name}.minWithinPct`)
    if (p.minWithinPct > 100) throw new Error(`config: profiles.${name}.minWithinPct is a percentage`)
    num(p.maxDeviation, `profiles.${name}.maxDeviation`)
    num(p.maxVolumeErrorPct, `profiles.${name}.maxVolumeErrorPct`)
  }
  if (!c.profiles[c.defaultProfile]) throw new Error(`config: defaultProfile "${c.defaultProfile}" is not among the profiles`)
  num(c.budgets.maxAgentTurns, 'budgets.maxAgentTurns')
  num(c.budgets.maxWallClockMin, 'budgets.maxWallClockMin')
  num(c.budgets.maxTokens, 'budgets.maxTokens')
  if (!Number.isInteger(c.budgets.maxCorrectionIterations) || c.budgets.maxCorrectionIterations < 0) throw new Error('config: budgets.maxCorrectionIterations is a whole number ≥ 0')
  return c
}

export function loadConfig(): Config {
  const base = JSON.parse(readFileSync(DEFAULTS, 'utf8'))
  const local = existsSync(LOCAL) ? JSON.parse(readFileSync(LOCAL, 'utf8')) : {}
  return checkConfig(merge(base, local))
}

/** The profile a job is judged by: its own, else the default. */
export function profileOf(c: Config, name: string | null): { name: string; profile: Profile } {
  const n = name && c.profiles[name] ? name : c.defaultProfile
  return { name: n, profile: c.profiles[n] }
}
