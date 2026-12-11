// SPDX-License-Identifier: AGPL-3.0-only
// Eitri's settings: orchestrator/config.json (the defaults, in the repository),
// overridden key by key by orchestrator/config.local.json (yours, git-ignored).
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { Budgets, Criteria } from '../../shared/src/journal.ts'
import type { AuthMode } from './agent.ts'

export interface Profile extends Criteria {
  label: string
  /** Radius the agent breaks sharp outside edges with, mm, where the scan shows no round: the person asked for it on
   *  most parts. 0 or absent: edges left sharp. */
  edgeBreak?: number
}

export interface Config {
  units: string
  auth: { mode: AuthMode; queueMode: AuthMode | null; onCreditExhausted: 'pause_queue' | 'fallback_subscription' }
  /** models: what the pilot window offers to choose from, by the id the claude CLI takes. */
  /** sessionPerGroup: a fresh agent session per plan group (false: one session for the whole build, to compare). */
  /** study: an agent session that looks at the scan and measures it before anything is built, its account read by
   *  every session after it (false: build from the blind plan alone, to compare). */
  /** sheet: sections, levels and draft read off the aligned scan without AI, before the study, and given to every session
   *  (false, the default: each session measures for itself; the bench saw no time gained, docs-pilot/DECISIONS.md).
   *  It comes with the study's alignment. */
  /** effort: the claude CLI's --effort for the modelling agent (null: its default). Output is ~45 % of a job's cost on
   *  the largest model: compare levels with regress --compare before keeping one. */
  agent: { model: string | null; planModel: string | null; models: { id: string; label: string }[]; sessionPerGroup?: boolean; effort?: string | null; study?: boolean; sheet?: boolean }
  defaultProfile: string
  profiles: Record<string, Profile>
  budgets: Budgets
  /** Prices per million tokens by model id, for the pilot window's cost estimate; none by default. */
  pricing: Pricing
  /** maxParallel: how many jobs the queue runs at once, each with its own headless ScanRuler and agent. */
  queue: { maxParallel: number }
}

/** What the pilot window's settings page changes; saved to config.local.json. */
export interface Settings {
  maxParallel: number
  defaultProfile: string
  /** null: the claude CLI's own default. */
  model: string | null
  onCreditExhausted: Config['auth']['onCreditExhausted']
  budgets: Budgets
}

export const MAX_PARALLEL = 8

/** A model id as the claude CLI's --model takes it: an alias (opus) or a full id. */
export const MODEL_ID = /^[\w.:\[\]-]{1,80}$/

export interface ModelPrice {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
}

/** What a usage costs at a price per million tokens (as pilot/src/server.ts costOf, which the orchestrator cannot import). */
export const costOf = (u: { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number }, p: ModelPrice) =>
  ((u.input_tokens ?? 0) * p.input + (u.output_tokens ?? 0) * p.output + (u.cache_read_input_tokens ?? 0) * p.cacheRead + (u.cache_creation_input_tokens ?? 0) * p.cacheWrite) / 1e6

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
  if (c.agent.effort != null && !['low', 'medium', 'high', 'xhigh', 'max'].includes(c.agent.effort)) throw new Error('config: agent.effort is low, medium, high, xhigh, max or null')
  if (c.agent.sheet !== undefined && typeof c.agent.sheet !== 'boolean') throw new Error('config: agent.sheet is true or false')
  c.agent.sheet ??= false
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
    if (p.edgeBreak !== undefined && (typeof p.edgeBreak !== 'number' || !Number.isFinite(p.edgeBreak) || p.edgeBreak < 0)) throw new Error(`config: profiles.${name}.edgeBreak must be a radius in mm, 0 or more`)
  }
  if (!Object.hasOwn(c.profiles, c.defaultProfile)) throw new Error(`config: defaultProfile "${c.defaultProfile}" is not among the profiles`)
  num(c.budgets.maxAgentTurns, 'budgets.maxAgentTurns')
  num(c.budgets.maxWallClockMin, 'budgets.maxWallClockMin')
  num(c.budgets.maxTokens, 'budgets.maxTokens')
  c.queue ??= { maxParallel: 1 }
  if (!Number.isInteger(c.queue.maxParallel) || c.queue.maxParallel < 1 || c.queue.maxParallel > MAX_PARALLEL) throw new Error(`config: queue.maxParallel is a whole number from 1 to ${MAX_PARALLEL}`)
  if (c.agent.model !== null && !MODEL_ID.test(c.agent.model)) throw new Error('config: agent.model is a model id or null')
  if (!Number.isInteger(c.budgets.maxCorrectionIterations) || c.budgets.maxCorrectionIterations < 0) throw new Error('config: budgets.maxCorrectionIterations is a whole number ≥ 0')
  return c
}

/** `localPath`: config.local.json by default; tests pass a path with no file, to read the defaults alone. */
export function loadConfig(localPath = LOCAL): Config {
  const base = JSON.parse(readFileSync(DEFAULTS, 'utf8'))
  const local = existsSync(localPath) ? JSON.parse(readFileSync(localPath, 'utf8')) : {}
  return checkConfig(merge(base, local))
}

export const settingsOf = (c: Config): Settings => ({
  maxParallel: c.queue.maxParallel,
  defaultProfile: c.defaultProfile,
  model: c.agent.model,
  onCreditExhausted: c.auth.onCreditExhausted,
  budgets: { ...c.budgets },
})

/** Checks the settings the window sent, writes them to config.local.json over what is there, and applies them to
 *  the running config in place: the queue, the runs and the window all hold that object, so the next job takes them. */
export function saveSettings(c: Config, raw: unknown, localPath = LOCAL): Settings {
  const s = (raw ?? {}) as Partial<Settings>
  if (s.model != null && !c.agent.models.some((m) => m.id === s.model)) throw new Error(`no model ${s.model} in agent.models`)
  const patch = {
    queue: { maxParallel: s.maxParallel },
    defaultProfile: s.defaultProfile,
    agent: { model: s.model === undefined ? c.agent.model : s.model },
    auth: { onCreditExhausted: s.onCreditExhausted },
    budgets: s.budgets && typeof s.budgets === 'object' ? (({ maxCorrectionIterations, maxAgentTurns, maxWallClockMin, maxTokens }) => ({ maxCorrectionIterations, maxAgentTurns, maxWallClockMin, maxTokens }))(s.budgets) : undefined,
  }
  // merge keeps the old value where the patch has none; null for the model is a choice, kept by setting it above.
  const next = checkConfig(merge(structuredClone(c), patch))
  next.agent.model = patch.agent.model
  const local = existsSync(localPath) ? JSON.parse(readFileSync(localPath, 'utf8')) : {}
  const saved = merge(local, { queue: next.queue, defaultProfile: next.defaultProfile, auth: { onCreditExhausted: next.auth.onCreditExhausted }, budgets: next.budgets })
  saved.agent = { ...saved.agent, model: next.agent.model }
  // Whole or not at all: a torn config.local.json would stop the next start.
  writeFileSync(`${localPath}.tmp`, JSON.stringify(saved, null, 2) + '\n')
  renameSync(`${localPath}.tmp`, localPath)
  Object.assign(c, next)
  return settingsOf(c)
}

/** The profile a job is judged by: its own, else the default. */
export function profileOf(c: Config, name: string | null): { name: string; profile: Profile } {
  // Own keys only: a job's profile named "constructor" or "__proto__" is no profile.
  const n = name && Object.hasOwn(c.profiles, name) ? name : c.defaultProfile
  return { name: n, profile: c.profiles[n] }
}
