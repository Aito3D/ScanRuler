#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// eitri run <scan> [--agent claude|mock] [--auth subscription|api_key] [--model m] [--max-turns n] [--timeout-min n]
// eitri recover <jobId> [same options]: picks up a job whose process died, from its journal
// eitri fixtures [--dir fixtures/synthetic]
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { writeSyntheticFixtures } from './fixtures.ts'
import { recoverJob, runJob } from './run.ts'
import { REPO } from './upstream-adapter/index.ts'

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    agent: { type: 'string', default: 'claude' },
    auth: { type: 'string', default: 'subscription' },
    model: { type: 'string' },
    'max-turns': { type: 'string', default: '150' },
    'timeout-min': { type: 'string', default: '60' },
    dir: { type: 'string', default: join(REPO, 'fixtures/synthetic') },
    root: { type: 'string' },
  },
})
const [command, target] = positionals
const oneOf = <T extends string>(name: string, value: string, allowed: readonly T[]): T => {
  if (!(allowed as readonly string[]).includes(value)) throw new Error(`--${name} must be one of ${allowed.join(', ')}`)
  return value as T
}

if (command === 'fixtures') {
  for (const path of writeSyntheticFixtures(values.dir)) console.log(path)
} else if ((command === 'run' || command === 'recover') && target) {
  const r = await (command === 'run' ? runJob : recoverJob)(target, {
    agent: oneOf('agent', values.agent, ['claude', 'mock'] as const),
    auth: oneOf('auth', values.auth, ['subscription', 'api_key'] as const),
    model: values.model,
    maxTurns: Number(values['max-turns']),
    timeoutMin: Number(values['timeout-min']),
    root: values.root,
    log: (line) => console.error(`[eitri] ${line}`),
  })
  console.log(JSON.stringify(r, null, 2))
  process.exit(r.status === 'failed' ? 1 : 0)
} else {
  console.error('usage: eitri run <scan> [--agent claude|mock] [--auth subscription|api_key] [--model m] [--max-turns n] [--timeout-min n] [--root dir]\n       eitri recover <jobId> [same options]\n       eitri fixtures [--dir path]')
  process.exit(2)
}
