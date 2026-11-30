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
const change = (name, extra = {}) => ({ name, title: name, description: name, input: obj({ fail: { type: 'boolean' }, same: { type: 'boolean' } }), readOnly: false, returnsFile: false, returnsImage: false, ...extra })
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

test('with the history’s steps counted (session.brief), a change that recorded no step is not marked undone, and a refused change’s own step is not counted for another', async () => {
  const counted = new PageLink({ token: TOKEN })
  const server = httpServer({})
  counted.attach(server)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const dir = await mkdtemp(join(tmpdir(), 'scanruler-rollback-counted-'))
  const mcp = createMcpServer({ link: counted, version: '0.0.0', cwd: dir, outDir: dir, connectHelp: () => 'Pair it.', serverInfo: () => ({}), pageTimeoutMs: 50 })
  const [a, b] = InMemoryTransport.createLinkedPair()
  const c = new Client({ name: 'test', version: '0.0.0' })
  await Promise.all([mcp.connect(a), c.connect(b)])
  const past = []
  const brief = { name: 'session.brief', title: 'Brief', description: 'Brief.', input: obj(), readOnly: true, returnsFile: false, returnsImage: false }
  const { page: p } = await fakePage(server.address().port, {
    token: TOKEN,
    commands: [...COMMANDS, brief],
    answer: async (name, input) => {
      if (name === 'session.brief') return { busy: null, running: null, history: { steps: past.length } }
      if (name === 'history.checkpoint') return { checkpoint: 'cp1', steps: past.length }
      if (name === 'history.restore') return { undone: past.splice(0).reverse() }
      // A change that changed nothing records no step; a refused one may
      // have recorded its own before it failed.
      if (input.same) return { ok: true }
      past.push(input.fail ? 'failed half way' : 'demo')
      if (input.fail) throw { code: 'invalid_state', message: 'Not now.' }
      return { ok: true }
    },
  })
  try {
    const run = async (calls) => JSON.parse((await c.callTool({ name: 'scanruler_batch', arguments: { calls } })).content[0].text)
    const r = await run([{ tool: 'demo_change' }, { tool: 'demo_change', arguments: { same: true } }, { tool: 'demo_change', arguments: { fail: true } }])
    assert.deepEqual(r.undone, ['failed half way', 'demo'])
    assert.equal(r.callsUndone, 1)
    assert.deepEqual(r.results.map((x) => x.undone ?? false), [true, false, false])
    assert.equal(r.results[1].ok, true, 'the call that changed nothing stands')
    // Waited for idle before the rollback by the brief, not the whole session.
    assert.ok(p.runs.some((m) => m.name === 'session.brief'))
    assert.ok(!p.runs.some((m) => m.name === 'session.state'))
  } finally {
    await c.close()
    p.close()
    counted.close()
    server.close()
  }
})
