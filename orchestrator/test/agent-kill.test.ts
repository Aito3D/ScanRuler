// SPDX-License-Identifier: AGPL-3.0-only
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { endProcess } from '../src/agent.ts'

test('a process that ignores SIGTERM is killed once the grace is over', async () => {
  const child = spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); console.log('ready'); setInterval(() => {}, 1000)"], { stdio: ['ignore', 'pipe', 'ignore'] })
  await once(child.stdout!, 'data')
  endProcess(child, 200)
  const [code, signal] = await once(child, 'close')
  assert.equal(code, null)
  assert.equal(signal, 'SIGKILL')
})
