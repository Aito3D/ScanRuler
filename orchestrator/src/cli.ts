#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// eitri run <scan> [options]      one job; the pilot window follows it live
// eitri recover <jobId> [options] picks up a job whose process died, from its journal
// eitri serve [options]          the queue: scans dropped in inbox/ become jobs, one at a time; the pilot window stays up
// eitri pilot [--pilot-port n]    the pilot window alone, over the jobs on disk
// eitri fixtures [--dir path]     synthetic scans
// eitri regress [--agent mock|claude] [--auth m] [--only name] the end-to-end regression set
// eitri bench --label v1 [--runs 1]  the per-version benchmark: three real scans, once each unless asked (costs tokens)
// eitri prune                     done jobs' validation files and spare snapshot projects deleted
// eitri sync-pin                  pin the upstream the checkout holds (after a green sync:check)
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { writeSyntheticFixtures } from './fixtures.ts'
import { startPilotServer, type PilotServer } from './pilot-server.ts'
import { recoverJob, runJob, type RunOptions } from './run.ts'
import { Queue, readJobs } from './queue.ts'
import { loadConfig, saveSettings, settingsOf } from './config.ts'
import { apiKeyConfigured, type AuthMode } from './agent.ts'
import { benchFromJob, compareRegress, regress, regressTable, saveRegress } from './regress.ts'
import { BENCH_DIR, BENCH_ROOT, benchReport, versionBefore, versionBench } from './version-bench.ts'
import { pinUpstream } from './sync-check.ts'
import { draftBrief } from './intake.ts'
import { draftNote, type AssistRequest } from './assist.ts'
import { Journal, jobState, journalOf, type JournalEvent } from './journal.ts'
import { pruneJob } from './prune.ts'
import { REPO } from './upstream-adapter/index.ts'

const USAGE = `usage: eitri run <scan> [--profile name] [--agent claude|mock] [--auth subscription|api_key] [--model m] [--max-turns n] [--timeout-min n] [--root dir] [--pilot-port n] [--no-pilot]
       eitri recover <jobId> [same options]
       eitri serve [--inbox dir] [same options as run]
       eitri pilot [--root dir] [--pilot-port n]
       eitri fixtures [--dir path]
       eitri regress [--agent mock|claude] [--auth subscription|api_key] [--only name] [--model m] [--root dir] [--compare saved.json]
       eitri bench-add <jobId> [--root dir]     a real job's scan, brief, notes and result into fixtures/
       eitri bench --label v1 [--runs n] [--agent mock|claude] [--auth m] [--compare bench.json]   three real scans, 1 run each, beside the version before
       eitri prune [--root dir]                 room given back on every done job
       eitri sync-pin`

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    // Unset: claude for run, recover and serve; the mock for regress, which must cost nothing unless asked.
    agent: { type: 'string' },
    // Unset: orchestrator/config.json (and config.local.json) decide.
    auth: { type: 'string' },
    model: { type: 'string' },
    'max-turns': { type: 'string' },
    'timeout-min': { type: 'string' },
    profile: { type: 'string' },
    dir: { type: 'string', default: join(REPO, 'fixtures/synthetic') },
    root: { type: 'string', default: REPO },
    'pilot-port': { type: 'string', default: '7420' },
    'no-pilot': { type: 'boolean', default: false },
    inbox: { type: 'string' },
    only: { type: 'string' },
    compare: { type: 'string' },
    label: { type: 'string' },
    runs: { type: 'string', default: '1' },
  },
})
const [command, target] = positionals
const oneOf = <T extends string>(name: string, value: string, allowed: readonly T[]): T => {
  if (!(allowed as readonly string[]).includes(value)) throw new Error(`--${name} must be one of ${allowed.join(', ')}`)
  return value as T
}

const config = loadConfig()
if (values.profile && !config.profiles[values.profile]) {
  console.error(`No profile "${values.profile}"; there are: ${Object.keys(config.profiles).join(', ')}`)
  process.exit(2)
}
const profiles = Object.entries(config.profiles).map(([name, p]) => ({ name, ...p }))

/** The pilot window on its port, or on any free one when another Eitri holds it. */
async function pilot(queue?: Queue): Promise<PilotServer> {
  const port = Number(values['pilot-port'])
  const o = {
    root: values.root,
    queue,
    profiles,
    defaultProfile: config.defaultProfile,
    pricing: config.pricing,
    agent: {
      models: config.agent.models,
      // Getters: the settings page changes these while the server runs.
      get defaultModel() {
        return values.model ?? config.agent.model
      },
      defaultAuth: (queue ? config.auth.queueMode : null) ?? config.auth.mode,
      // Read on each ask: a key added to orchestrator/.env shows without a restart.
      get apiKey() {
        return apiKeyConfigured()
      },
      get onCreditExhausted() {
        return config.auth.onCreditExhausted
      },
    },
    ...(queue
      ? {
          settings: { get: () => settingsOf(config), set: (raw: unknown) => saveSettings(config, raw) },
          // Paid as a job added now would be: the credit fallback, else the window's billing, else the config's.
          // shortcut: a draft's cost (one planner call) is journalled nowhere, so the credit left does not count it; give drafts a journal if they come to matter.
          intake: (scan: string, line: string, profile: string | null, auth: AuthMode | null) => draftBrief(scan, line, { root: values.root, config, auth: queue.authOverride ?? auth ?? queue.defaultAuth(), profile }),
          // Paid as the job is: its chosen (or last used) model and billing.
          assist: (events: JournalEvent[], request: AssistRequest) => {
            const job = jobState(events)
            return draftNote(events, request, { auth: queue.authOverride ?? job.agentAuth ?? job.runAuth ?? queue.defaultAuth(), model: job.agentModel ?? job.runModel ?? config.agent.model ?? undefined })
          },
        }
      : {}),
  }
  try {
    return await startPilotServer({ ...o, port })
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw e
    return startPilotServer({ ...o, port: 0 })
  }
}

const runOptions = (): RunOptions => ({
  agent: oneOf('agent', values.agent ?? 'claude', ['claude', 'mock'] as const),
  auth: values.auth ? oneOf('auth', values.auth, ['subscription', 'api_key'] as const) : config.auth.mode,
  model: values.model,
  ...(values['max-turns'] ? { maxTurns: Number(values['max-turns']) } : {}),
  ...(values['timeout-min'] ? { timeoutMin: Number(values['timeout-min']) } : {}),
  root: values.root,
  config,
  log: (line) => console.error(`[eitri] ${line}`),
})

if (command === 'regress') {
  const agent = oneOf('agent', values.agent ?? 'mock', ['claude', 'mock'] as const)
  const auth = values.auth ? oneOf('auth', values.auth, ['subscription', 'api_key'] as const) : config.auth.mode
  const results = await regress({ agent, only: values.only, model: values.model, config: { ...config, auth: { ...config.auth, mode: auth } }, root: values.root === REPO ? undefined : values.root, log: (l) => console.error(`[eitri] ${l}`) })
  console.log(regressTable(results))
  if (values.compare) console.log(`\nagainst ${values.compare}:\n${compareRegress(JSON.parse(readFileSync(values.compare, 'utf8')), { results })}`)
  console.log(`saved: ${saveRegress(results, agent, values.model)}`)
  process.exit(results.every((r) => r.ok) ? 0 : 1)
} else if (command === 'bench-add') {
  if (!target) throw new Error('bench-add needs a job id')
  console.log(`fixture: ${benchFromJob(target, values.root)} (expectations in fixtures/expectations.json)`)
} else if (command === 'bench') {
  const agent = oneOf('agent', values.agent ?? 'claude', ['claude', 'mock'] as const)
  const auth = values.auth ? oneOf('auth', values.auth, ['subscription', 'api_key'] as const) : 'subscription'
  // The mock's figures and models say nothing of a version: kept apart.
  const mock = join(REPO, 'outbox', 'bench-mock')
  const [dir, root] = agent === 'mock' ? [mock, mock] : [BENCH_DIR, BENCH_ROOT]
  const v = await versionBench({ label: values.label ?? '', runs: Number(values.runs), agent, dir, root, config: { ...config, auth: { ...config.auth, mode: auth } }, log: (l) => console.error(`[eitri] ${l}`) })
  console.log(benchReport(v, values.compare ? JSON.parse(readFileSync(values.compare, 'utf8')) : versionBefore(v, dir)))
  console.log(`\nsaved: ${join(dir, `${v.label}.json`)}\nto see the models: npm --prefix orchestrator run eitri -- pilot --root ${root} --pilot-port 7421`)
} else if (command === 'prune') {
  // Jobs that ended before pruning existed: the same room given back, for every job that is done.
  for (const { jobId, state } of readJobs(values.root)) if (state.status === 'done') console.log(`${jobId}: ${pruneJob(new Journal(journalOf(values.root, jobId)), join(values.root, 'jobs', jobId))} snapshot projects dropped`)
} else if (command === 'sync-pin') {
  console.log(`pinned upstream ${pinUpstream()} in orchestrator/upstream.lock.json`)
} else if (command === 'fixtures') {
  for (const path of writeSyntheticFixtures(values.dir)) console.log(path)
} else if (command === 'serve') {
  const queue = new Queue({ ...runOptions(), root: values.root, inboxDir: values.inbox, config })
  try {
    queue.start()
  } catch (e) {
    console.error(`[eitri] ${e instanceof Error ? e.message : e}`)
    process.exit(1)
  }
  const server = await pilot(queue)
  console.error(`[eitri] watching ${values.inbox ?? join(values.root, 'inbox')}; pilot window: ${server.url}  (Ctrl-C to stop)`)
  let stopping = false
  // SIGTERM (kill, a service manager) stops the same way as Ctrl-C: the running jobs finish first.
  const stop = async () => {
    // A second Ctrl-C leaves at once; the job running is recovered from its journal next time.
    if (stopping) process.exit(130)
    stopping = true
    // Paused runs are not waited for: the next serve recovers them, still paused.
    console.error(queue.busy ? `[eitri] finishing the running jobs; Ctrl-C again to quit now` : '[eitri] stopping')
    await queue.stop()
    await server.close()
    process.exit(0)
  }
  process.on('SIGINT', stop)
  process.on('SIGTERM', stop)
} else if (command === 'pilot') {
  const server = await pilot()
  console.error(`[eitri] pilot window: ${server.url}  (Ctrl-C to stop)`)
} else if ((command === 'run' || command === 'recover') && target) {
  const server = values['no-pilot'] ? null : await pilot()
  if (server) console.error(`[eitri] pilot window: ${server.url}`)
  const r = command === 'run' ? await runJob(target, { ...runOptions(), profile: values.profile }) : await recoverJob(target, runOptions())
  await server?.close()
  console.log(JSON.stringify(r, null, 2))
  process.exit(r.status === 'failed' ? 1 : 0)
} else {
  console.error(USAGE)
  process.exit(2)
}
