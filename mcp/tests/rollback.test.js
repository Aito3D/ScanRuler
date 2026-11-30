// SPDX-License-Identifier: AGPL-3.0-only
// A batch rolled back marks undone only the calls the page took back: a
// change that is no step of the history (history: false) stands, and no
// more calls than the steps undone. Each run is sent with its deadline, for
// the page to refuse a change still queued past it.
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { PageLink } from '../src/link.js'
import { createMcpServer } from '../src/mcp.js'
import { httpServer } from '../src/serve.js'
import { fakePage } from './fakePage.js'

const TOKEN = 'a-token-for-the-rollback-tests'
const obj = (properties = {}) => ({ type: 'object', properties, additionalProperties: false })
const change = (name, extra = {}) => ({ name, title: name, description: name, input: obj({ fail: { type: 'boolean' } }), readOnly: false, returnsFile: false, returnsImage: false, ...extra })
const COMMANDS = [change('demo.change'), change('project.rename', { history: false }), change('history.checkpoint', { history: false }), change('history.restore', { history: false })]

let link
let http
let client
let page
let steps = []
let undoAtMost = Infinity

before(async () => {
  const dir = await mkdtemp(join(tmpdir(), 'scanruler-rollback-'))
  link = new PageLink({ token: TOKEN })
  http = httpServer({})
  link.attach(http)
  await new Promise((resolve) => http.listen(0, '127.0.0.1', resolve))
  const server = createMcpServer({ link, version: '0.0.0', cwd: dir, outDir: dir, connectHelp: () => 'Pair it.', serverInfo: () => ({}), pageTimeoutMs: 50 })
  const [a, b] = InMemoryTransport.createLinkedPair()
  client = new Client({ name: 'test', version: '0.0.0' })
  await Promise.all([server.connect(a), client.connect(b)])
  ;({ page } = await fakePage(http.address().port, {
    token: TOKEN,
    commands: COMMANDS,
    answer: async (name, input) => {
      if (name === 'history.checkpoint') return { checkpoint: 'cp1' }
      if (name === 'history.restore') return { undone: steps.splice(0).reverse().slice(0, undoAtMost) }
      if (input.fail) throw { code: 'invalid_state', message: 'Not now.' }
      if (name === 'demo.change') steps.push('demo')
      return { ok: true }
    },
  }))
})
after(async () => {
  await client.close()
  page.close()
  link.close()
  http.close()
})

const batch = async (calls) => JSON.parse((await client.callTool({ name: 'scanruler_batch', arguments: { calls } })).content[0].text)

test('a rollback marks the changes the page undid, never a rename that is no step of the history', async () => {
  steps = []
  const r = await batch([{ tool: 'demo_change' }, { tool: 'project_rename' }, { tool: 'demo_change' }, { tool: 'demo_change', arguments: { fail: true } }])
  assert.deepEqual(r.undone, ['demo', 'demo'])
  assert.equal(r.callsUndone, 2)
  assert.deepEqual(r.results.map((x) => x.undone ?? false), [true, false, true, false])
  assert.equal(r.results[1].ok, true, 'the rename stands')
})

test('no more calls are marked undone than steps the page undid, the newest first', async () => {
  steps = []
  undoAtMost = 1
  try {
    const r = await batch([{ tool: 'demo_change' }, { tool: 'demo_change' }, { tool: 'demo_change', arguments: { fail: true } }])
    assert.equal(r.callsUndone, 1)
    assert.deepEqual(r.results.map((x) => x.undone ?? false), [false, true, false])
  } finally {
    undoAtMost = Infinity
  }
})

test('each run carries the deadline its answer is waited for until', async () => {
  const before = Date.now()
  await batch([{ tool: 'demo_change' }])
  const sent = page.runs.at(-1)
  assert.equal(sent.name, 'demo.change')
  assert.ok(sent.deadline > before && sent.deadline <= Date.now() + 25 * 60_000, String(sent.deadline))
})
