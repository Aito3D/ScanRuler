#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// eitri run <scan> [options]      one job; the pilot window follows it live
// eitri recover <jobId> [options] picks up a job whose process died, from its journal
// eitri pilot [--pilot-port n]    the pilot window alone, over the jobs on disk
// eitri fixtures [--dir path]     synthetic scans
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { writeSyntheticFixtures } from './fixtures.ts'
import { startPilotServer, type PilotServer } from './pilot-server.ts'
import { recoverJob, runJob } from './run.ts'
import { REPO } from './upstream-adapter/index.ts'

const USAGE = `usage: eitri run <scan> [--agent claude|mock] [--auth subscription|api_key] [--model m] [--max-turns n] [--timeout-min n] [--root dir] [--pilot-port n] [--no-pilot]
       eitri recover <jobId> [same options]
       eitri pilot [--root dir] [--pilot-port n]
       eitri fixtures [--dir path]`

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    agent: { type: 'string', default: 'claude' },
    auth: { type: 'string', default: 'subscription' },
    model: { type: 'string' },
    'max-turns': { type: 'string', default: '150' },
    'timeout-min': { type: 'string', default: '60' },
    dir: { type: 'string', default: join(REPO, 'fixtures/synthetic') },
    root: { type: 'string', default: REPO },
    'pilot-port': { type: 'string', default: '7420' },
    'no-pilot': { type: 'boolean', default: false },
  },
})
const [command, target] = positionals
const oneOf = <T extends string>(name: string, value: string, allowed: readonly T[]): T => {
  if (!(allowed as readonly string[]).includes(value)) throw new Error(`--${name} must be one of ${allowed.join(', ')}`)
  return value as T
}

/** The pilot window on its port, or on any free one when another Eitri holds it. */
async function pilot(): Promise<PilotServer> {
  const port = Number(values['pilot-port'])
  try {
    return await startPilotServer({ root: values.root, port })
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw e
    return startPilotServer({ root: values.root, port: 0 })
  }
}

if (command === 'fixtures') {
  for (const path of writeSyntheticFixtures(values.dir)) console.log(path)
} else if (command === 'pilot') {
  const server = await pilot()
  console.error(`[eitri] pilot window: ${server.url}  (Ctrl-C to stop)`)
} else if ((command === 'run' || command === 'recover') && target) {
  const server = values['no-pilot'] ? null : await pilot()
  if (server) console.error(`[eitri] pilot window: ${server.url}`)
  const r = await (command === 'run' ? runJob : recoverJob)(target, {
    agent: oneOf('agent', values.agent, ['claude', 'mock'] as const),
    auth: oneOf('auth', values.auth, ['subscription', 'api_key'] as const),
    model: values.model,
    maxTurns: Number(values['max-turns']),
    timeoutMin: Number(values['timeout-min']),
    root: values.root,
    log: (line) => console.error(`[eitri] ${line}`),
  })
  await server?.close()
  console.log(JSON.stringify(r, null, 2))
  process.exit(r.status === 'failed' ? 1 : 0)
} else {
  console.error(USAGE)
  process.exit(2)
}
