// SPDX-License-Identifier: AGPL-3.0-only
// The agent's MCP proxy, against a fake upstream: who may call it, which tools
// it forwards or refuses, what it journals, and how stops, pauses, budgets and
// notes reach the agent.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { keptSnapshots } from '../../shared/src/jobState.ts'
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { Journal, applyEvent, jobState, type JournalEvent } from '../src/journal.ts'
import { AGENT_TOOL_PATTERN, MCP_OUTPUT_TOKENS, PROXY_SERVER_NAME, STEP_MEND_CALLS, startProxy, type BudgetHit, type ProxyOptions } from '../src/proxy.ts'
import { PROXY_INSTRUCTIONS, STUDY_CALLS, ALIGN_CALLS, type RawResult, type Upstream, type UpstreamTool } from '../src/upstream-adapter/index.ts'

const schema = { type: 'object' as const }
const TOOLS: UpstreamTool[] = [
  { name: 'reverse_feature_add', inputSchema: { type: 'object', properties: { detail: { type: 'string', enum: ['none', 'brief', 'full'] } } } },
  { name: 'reverse_feature_list', inputSchema: schema, annotations: { readOnlyHint: true } },
  { name: 'scanruler_batch', inputSchema: schema },
  { name: 'scan_open', inputSchema: schema },
  { name: 'reverse_export_step', inputSchema: schema },
  { name: 'mesh_cut', inputSchema: schema },
  { name: 'reverse_note_add', inputSchema: schema },
  { name: 'guide_read', inputSchema: schema, annotations: { readOnlyHint: true } },
  { name: 'scan_heightmap', inputSchema: schema, annotations: { readOnlyHint: true } },
]

/** An upstream that answers every forwarded call `ok`, has one feature named Base and no bodies. */
function fakeUpstream(o: { features?: string[]; failRaw?: boolean; bodies?: boolean; saveFiles?: boolean; rawError?: string; rawText?: string } = {}) {
  const raw: [string, Record<string, unknown>][] = []
  const calls: string[] = []
  const up: Upstream = {
    tools: async () => TOOLS,
    raw: async (tool, args = {}): Promise<RawResult> => {
      raw.push([tool, args])
      if (o.failRaw) throw new Error('tab crashed')
      if (o.rawError) return { content: [{ type: 'text', text: o.rawError }], isError: true }
      return { content: [{ type: 'text', text: o.rawText ?? `{"ran":"${tool}"}` }] }
    },
    call: async (tool, args: Record<string, any> = {}) => {
      calls.push(tool)
      if (o.saveFiles && tool === 'project_save') {
        writeFileSync(args.path, 'p')
        return { file: { path: args.path } }
      }
      if (o.bodies && tool === 'reverse_build') return { bodies: [{}] }
      if (tool === 'reverse_body_compare') return { withinShare: 0.5, tolerance: 0.1 }
      if (tool === 'reverse_feature_list') return { features: (o.features ?? ['Base']).map((name) => ({ name })) }
      if (tool === 'reverse_build') return { bodies: [] }
      if (tool === 'session_state') return { scan: {} }
      if (tool === 'reverse_body_probe') return { points: [{}] }
      if (tool === 'project_save') return { file: { path: '/p.scanruler' } }
      return {}
    },
    instructions: () => undefined,
    pids: () => [],
    close: async () => {},
  }
  return { up, raw, calls }
}

async function setup(o: Partial<ProxyOptions> & { features?: string[]; failRaw?: boolean; bodies?: boolean; saveFiles?: boolean; rawError?: string; rawText?: string; before?: (j: Journal) => void } = {}) {
  const jobDir = mkdtempSync(join(tmpdir(), 'eitri-proxy-'))
  const journal = new Journal(join(jobDir, 'journal.jsonl'))
  journal.append('job.created', { jobId: 'j', scan: '/s.stl', units: 'mm' })
  journal.append('job.started', { mode: 'fresh', attempt: 1 })
  o.before?.(journal)
  const live = jobState(journal.events())
  journal.onEvent((e) => applyEvent(live, e))
  const { up, raw, calls } = fakeUpstream(o)
  const proxy = await startProxy({ up, journal, jobDir, live, ...o })
  const server = proxy.mcpConfig().mcpServers[PROXY_SERVER_NAME] as { url: string; headers: Record<string, string> }
  const client = new Client({ name: 'test', version: '0' })
  await client.connect(new StreamableHTTPClientTransport(new URL(server.url), { requestInit: { headers: server.headers } }))
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { type: string; text?: string }[] }
    return { isError: Boolean(r.isError), text: r.content.map((c) => c.text ?? '').join('\n') }
  }
  const of = <T extends JournalEvent['type']>(type: T) => journal.events().filter((e) => e.type === type) as JournalEvent<T>[]
  const close = async () => {
    await client.close()
    await proxy.close()
  }
  return { proxy, server, journal, live, raw, calls, call, of, close, jobDir, client }
}

test('only /mcp with the bearer token is served', async () => {
  const p = await setup()
  try {
    assert.equal(AGENT_TOOL_PATTERN, 'mcp__eitri')
    assert.match(p.server.url, /^http:\/\/127\.0\.0\.1:\d+\/mcp$/)
    const post = (url: string, headers: Record<string, string> = {}) =>
      fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers }, body: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' })
    assert.equal((await post(p.server.url.replace('/mcp', '/other'), p.server.headers)).status, 404)
    assert.equal((await post(p.server.url)).status, 401, 'no token')
    assert.equal((await post(p.server.url, { authorization: 'Bearer nope' })).status, 401, 'wrong token')
    assert.equal((await post(p.server.url, { authorization: `${p.server.headers.Authorization}x` })).status, 401, 'longer token')
  } finally {
    await p.close()
  }
})

test('the agent is offered its upstream tools and Eitri own, never the blocked ones', async () => {
  const p = await setup()
  try {
    const { tools } = await (async () => {
      const server = p.server
      const c = new Client({ name: 'list', version: '0' })
      await c.connect(new StreamableHTTPClientTransport(new URL(server.url), { requestInit: { headers: server.headers } }))
      try {
        return await c.listTools()
      } finally {
        await c.close()
      }
    })()
    const names = tools.map((t) => t.name).sort()
    assert.deepEqual(names, ['checkpoint', 'finish_job', 'guide_read', 'log_open_question', 'read_notes', 'report_progress', 'resolve_note', 'reverse_feature_add', 'reverse_feature_list', 'scan_heightmap', 'scanruler_batch'])
    assert.equal(p.client.getInstructions(), PROXY_INSTRUCTIONS, "Eitri's own line, not upstream's call to read whole guides")
  } finally {
    await p.close()
  }
})

test('blocked tools are refused, batched ones too, and nothing reaches upstream', async () => {
  const p = await setup()
  try {
    const r = await p.call('scan_open', { path: '/etc/passwd' })
    assert.ok(r.isError)
    assert.match(r.text, /Not available in Eitri: scan_open/)
    const b = await p.call('scanruler_batch', { calls: [{ tool: 'reverse_feature_list' }, { tool: 'reverse_export_step' }, { tool: 'mesh_cut' }] })
    assert.ok(b.isError)
    assert.match(b.text, /reverse_export_step; mesh_cut/)
    assert.doesNotMatch(b.text, /reverse_feature_list/)
    assert.equal((await p.call('mesh_cut')).isError, true, 'outside the agent namespaces')
    // Forms whose inner tools Eitri cannot read are refused whatever they hold.
    const asString = await p.call('scanruler_batch', { calls: JSON.stringify({ calls: [{ tool: 'session_reset' }] }) })
    assert.match(asString.text, /Not available in Eitri: scanruler_batch unless calls is a list/)
    const fromFile = await p.call('scanruler_batch', { file: join(p.jobDir, 'calls.json') })
    assert.match(fromFile.text, /scanruler_batch unless calls is a list/)
    const own = await p.call('scanruler_batch', { calls: [{ tool: 'reverse_feature_list' }, { tool: 'read_notes' }] })
    assert.equal(own.isError, true)
    assert.match(own.text, /read_notes: Eitri's own tool.*Call it on its own/)
    assert.equal((await p.call('scanruler_batch', { calls: ['{"tool":"scan_open"}'] })).isError, true, 'a call as a string')
    assert.equal((await p.call('scanruler_batch', { calls: [{ tool: 'reverse_feature_list', arguments: '{"path":"/tmp/x"}' }] })).isError, true, 'arguments as a string')
    assert.deepEqual(p.raw, [])
    const results = p.of('tool.result')
    assert.equal(results.length, 8)
    assert.ok(results.every((e) => !e.data.ok))
    assert.deepEqual(p.of('tool.called').map((e) => e.data.id), [1, 2, 3, 4, 5, 6, 7, 8])
    assert.equal(p.of('snapshot.created').length, 0)
  } finally {
    await p.close()
  }
})

test('files the agent names are refused outside its folder of the job, at the top level and inside a batch', async () => {
  const p = await setup()
  try {
    const inJob = join(p.jobDir, 'agent', 'answers', 'list.json')
    for (const [tool, args] of [
      ['reverse_feature_list', { path: '/etc/x.json' }],
      ['reverse_feature_list', { path: 'relative.json' }],
      ['reverse_feature_list', { path: join(p.jobDir, '..', 'other', 'x.json') }],
      ['reverse_feature_list', { saveTo: join(tmpdir(), 'kept.scanruler') }],
      ['scanruler_batch', { calls: [{ tool: 'reverse_feature_list', arguments: { path: '/etc/x.json' } }] }],
      ['scanruler_batch', { calls: [{ tool: 'reverse_feature_list', to: join(tmpdir(), 'x.json') }] }],
      ['scanruler_batch', { to: inJob, calls: [{ tool: 'reverse_feature_list' }], file: inJob }],
      ['reverse_feature_list', { path: join(p.jobDir, 'journal.jsonl') }],
      ['scanruler_batch', { calls: [{ tool: 'reverse_feature_list', to: join(p.jobDir, 'runtime.json') }] }],
    ] as const) {
      const r = await p.call(tool, args)
      assert.ok(r.isError, JSON.stringify(args))
      assert.match(r.text, /Not available in Eitri/)
    }
    assert.equal(p.raw.length, 0, 'none reached upstream')
    assert.equal((await p.call('reverse_feature_list', { path: inJob })).isError, false)
    assert.equal((await p.call('scanruler_batch', { calls: [{ tool: 'reverse_feature_list', arguments: { path: inJob }, to: inJob }] })).isError, false)
    assert.deepEqual(p.raw.map(([t]) => t), ['reverse_feature_list', 'scanruler_batch'])
  } finally {
    await p.close()
  }
})

test('a new agent session gets the open notes again with its first call, and its hand-over checked again', async () => {
  const p = await setup({ features: ['Base', 'Hole'] })
  try {
    p.journal.append('note.created', { noteId: 'n9', text: 'chamfer', priority: 'info', anchor: { kind: 'part' } })
    assert.match((await p.call('reverse_feature_list')).text, /"noteId":"n9"/)
    assert.doesNotMatch((await p.call('reverse_feature_list')).text, /pilotNotes/)
    p.journal.append('note.resolved', { noteId: 'n9', outcome: 'applied', reply: 'ok' })
    const half = { summary: 's', features: [{ name: 'Base', support: 'measured' }], roundings: [] }
    assert.equal((await p.call('finish_job', half)).isError, true, 'sent back once')
    p.journal.append('note.created', { noteId: 'n10', text: 'wider', priority: 'info', anchor: { kind: 'part' } })
    p.journal.append('note.read', { noteId: 'n10' })
    p.proxy.newSession()
    assert.match((await p.call('reverse_feature_list')).text, /"noteId":"n10"/, 'read by the last session, never resolved')
    p.journal.append('note.resolved', { noteId: 'n10', outcome: 'declined', reply: 'no' })
    assert.equal((await p.call('finish_job', half)).isError, true, 'the new session is checked too')
  } finally {
    await p.close()
  }
})

test('a forwarded call that may change the model is followed by a snapshot; a read is not', async () => {
  const p = await setup()
  try {
    const add = await p.call('reverse_feature_add', { feature: { kind: 'extrude' } })
    assert.equal(add.isError, false)
    assert.equal(add.text, '{"ran":"reverse_feature_add"}')
    await p.call('reverse_feature_list')
    assert.deepEqual(p.raw.map(([t]) => t), ['reverse_feature_add', 'reverse_feature_list'])
    assert.equal(p.calls.filter((t) => t === 'reverse_export_step').length, 0, 'no STEP between checkpoints')
    assert.deepEqual(p.raw[0][1], { feature: { kind: 'extrude' }, detail: 'brief' }, 'the compact answer where the agent gave no detail')
    const snaps = p.of('snapshot.created')
    assert.equal(snaps.length, 1)
    assert.equal(snaps[0].data.n, 1)
    assert.equal(snaps[0].data.afterTool, 'reverse_feature_add')
    assert.equal(snaps[0].data.project, '/p.scanruler', 'the first snapshot saves the project')
    assert.equal(p.live.snapshots, 1)
  } finally {
    await p.close()
  }
})

test('changes close together share one snapshot, caught up at the next call after the interval and at the hand-over', async () => {
  const p = await setup({ snapshotEveryMs: 200 })
  try {
    await p.call('reverse_feature_add')
    await p.call('reverse_feature_add')
    await p.call('reverse_feature_add')
    assert.deepEqual(p.of('snapshot.created').map((e) => e.data.afterTool), ['reverse_feature_add'], 'the first at once, the next two wait')
    await new Promise((r) => setTimeout(r, 250))
    await p.call('reverse_feature_list')
    assert.equal(p.of('snapshot.created').length, 2, 'caught up before the next call')
    await p.call('reverse_feature_add')
    await p.call('finish_job', { summary: 's', features: [{ name: 'Base', support: 'measured' }], roundings: [] })
    assert.equal(p.of('snapshot.created').length, 3, 'the hand-over shows the model as it is')
  } finally {
    await p.close()
  }
})

test('a checkpoint answers with the validation, lists the features, and its snapshot reads the same quick compare as every other', async () => {
  const p = await setup({ bodies: true, snapshotEveryMs: 0, onCheckpoint: async () => ({ met: false, metrics: { bodies: 1, withinPct: 91.5, tolerance: 0.1, rms: 0.05, p95: 0.2, p99: 0.4 } }) })
  try {
    const cp = JSON.parse((await p.call('checkpoint')).text)
    assert.equal(cp.metrics.withinPct, 91.5)
    assert.deepEqual(cp.features, [{ name: 'Base' }])
    await p.proxy.settle()
    // One scale on the timeline: the full review's 91.5 stays in the validation, not in the snapshot.
    assert.ok(p.calls.includes('reverse_body_compare'), 'the checkpoint snapshot reads its quick compare')
    assert.notEqual(p.of('snapshot.created').at(-1)?.data.metrics?.withinPct, 91.5)
    assert.ok(p.of('snapshot.created').at(-1)?.data.step !== undefined, 'a checkpoint asks for its STEP')
  } finally {
    await p.close()
  }
})

test('only the newest project saved between checkpoints is kept; a checkpoint keeps its own', async () => {
  let now = 0
  const realNow = Date.now
  Date.now = () => realNow() + now
  const p = await setup({ saveFiles: true, snapshotEveryMs: 0 })
  try {
    // When a snapshot is journaled, the project the journal named before is still there: a crash then recovers from it.
    // Noted, not asserted, in the listener: a throw there is caught as a failed snapshot and would pass unseen.
    const named: string[] = []
    const gone: string[] = []
    p.journal.onEvent((e) => {
      if (e.type !== 'snapshot.created') return
      if (named.length && !existsSync(named.at(-1)!)) gone.push(named.at(-1)!)
      if (e.data.project) named.push(e.data.project)
    })
    await p.call('reverse_feature_add')
    now += 61_000
    await p.call('reverse_feature_add')
    await p.proxy.settle()
    const [a, b] = p.of('snapshot.created').map((e) => e.data.project!)
    assert.ok(!existsSync(a) && existsSync(b))
    await p.call('checkpoint')
    await p.proxy.settle()
    const c = p.of('snapshot.created').at(-1)!.data.project!
    assert.ok(!existsSync(b) && existsSync(c))
    now += 61_000
    await p.call('reverse_feature_add')
    await p.proxy.settle()
    assert.ok(existsSync(c), 'the checkpoint project stays')
    assert.deepEqual(gone, [], 'no project deleted before the next one was journaled')
    // The window reads which projects went: a snapshot whose project was deleted is offered as no result.
    assert.deepEqual(p.of('snapshot.project_dropped').map((e) => e.data.n), [1, 2])
    assert.deepEqual(keptSnapshots(p.journal.events()).map((e) => e.data.project !== null && existsSync(e.data.project)), [false, false, true, true])
  } finally {
    Date.now = realNow
    await p.close()
  }
})

test('a hand-over with a place still off is sent back once, with the hand-over\'s deliberate places passed to judge it', async () => {
  const seen: unknown[] = []
  const p = await setup({ onFinish: async (deliberate) => (seen.push(deliberate), [{ kind: 'excess', maxDepth: 3, at: [1, 2, 3] }]) })
  try {
    const args = { summary: 's', features: [{ name: 'Base', support: 'measured' }], roundings: [], deliberate: [{ at: [0, 0, 0], why: 'brief' }] }
    const r = await p.call('finish_job', args)
    assert.ok(r.isError)
    assert.match(r.text, /1 place\(s\).*still off by more than the job.s maximum deviation.*"maxDepth":3/)
    assert.deepEqual(seen, [[{ at: [0, 0, 0], why: 'brief' }]])
    assert.equal(p.of('agent.finished').length, 0)
    assert.equal((await p.call('finish_job', args)).isError, false, 'the second hand-over goes through')
    assert.equal(p.of('agent.finished').length, 1)
  } finally {
    await p.close()
  }
})

test('a hand-over whose STEP does not read back as one solid is sent back once a session, with what the reader said', async () => {
  let asked = 0
  const p = await setup({ onFinishStep: async () => (asked++, ['Solid 1 has 1 edge with one face (made by Pocket cut)']) })
  try {
    const args = { summary: 's', features: [{ name: 'Base', support: 'measured' }], roundings: [] }
    const r = await p.call('finish_job', args)
    assert.ok(r.isError)
    assert.match(r.text, /not one valid closed solid.*made by Pocket cut/)
    assert.equal((await p.call('finish_job', args)).isError, false, 'the second hand-over goes through, the criteria judge it')
    p.proxy.newSession()
    assert.ok((await p.call('finish_job', args)).isError, 'a new session may have broken it again')
    assert.equal(asked, 2)
  } finally {
    await p.close()
  }
})

test('a lost tab is restarted from the last save and the agent told what is gone, a few times at most', async () => {
  let restarted = 0
  const p = await setup({ rawError: 'unavailable: The ScanRuler page closed the connection before it answered.', onPageLost: async () => `checkpoint ${++restarted}` })
  try {
    const r = await p.call('reverse_feature_add')
    assert.ok(r.isError)
    assert.match(r.text, /restarted the app and reloaded checkpoint 1\. .*reverse_feature_list/)
    for (let i = 0; i < 4; i++) await p.call('reverse_feature_add')
    assert.equal(restarted, 3)
    assert.equal(p.of('snapshot.created').length, 0)
  } finally {
    await p.close()
  }
})

test('an upstream that throws becomes an error result, journaled, no snapshot', async () => {
  const p = await setup({ failRaw: true })
  try {
    const r = await p.call('reverse_feature_add')
    assert.ok(r.isError)
    assert.match(r.text, /Eitri could not run reverse_feature_add: tab crashed/)
    assert.equal(p.of('tool.result')[0].data.ok, false)
    assert.equal(p.of('snapshot.created').length, 0)
  } finally {
    await p.close()
  }
})

test('own tools journal progress and numbered questions; a bad stage is dropped', async () => {
  const p = await setup()
  try {
    await p.call('report_progress', { message: 'starting', stage: 'build' })
    await p.call('report_progress', { message: 'odd', stage: 'dance' })
    assert.deepEqual(p.of('progress.reported').map((e) => e.data), [{ message: 'starting', stage: 'build' }, { message: 'odd' }])
    const q1 = JSON.parse((await p.call('log_open_question', { question: 'thread?', assumption: 'none' })).text)
    const q2 = JSON.parse((await p.call('log_open_question', { question: 'draft?', assumption: '1°' })).text)
    assert.deepEqual([q1.questionId, q2.questionId], ['q1', 'q2'])
    assert.deepEqual(p.of('question.opened').map((e) => e.data.question), ['thread?', 'draft?'])
    const unknown = await p.call('resolve_note', { noteId: 'nope', outcome: 'applied', reply: 'x' })
    assert.ok(unknown.isError)
    assert.match(unknown.text, /No note nope\. Open notes: none/)
    await p.call('checkpoint', { label: 'base' })
    await p.proxy.settle()
    assert.equal(p.of('snapshot.created').at(-1)?.data.afterTool, 'checkpoint: base')
  } finally {
    await p.close()
  }
})

test('notes left before the run come with the first call, are marked read, and hold finish_job until resolved', async () => {
  const p = await setup({
    before: (j) => j.append('note.created', { noteId: 'n1', text: 'hole is 10', priority: 'info', anchor: { kind: 'feature', feature: 'Hole' } }),
  })
  try {
    const first = await p.call('reverse_feature_list')
    assert.match(first.text, /pilotNotes/)
    assert.match(first.text, /"noteId":"n1".*"feature":"Hole"/)
    assert.deepEqual(p.of('note.read').map((e) => e.data.noteId), ['n1'])
    assert.doesNotMatch((await p.call('reverse_feature_list')).text, /pilotNotes/, 'once only')
    const held = await p.call('finish_job', { summary: 's', features: [{ name: 'Base', support: 'measured' }], roundings: [] })
    assert.ok(held.isError)
    assert.match(held.text, /1 note\(s\) still open/)
    assert.equal((await p.call('resolve_note', { noteId: 'n1', outcome: 'maybe', reply: 'x' })).isError, true, 'outcome is checked')
    assert.equal((await p.call('resolve_note', { noteId: 'n1', outcome: 'applied', reply: 'done' })).isError, false)
    assert.equal(p.live.notes[0].status, 'applied')
    assert.equal((await p.call('finish_job', { summary: 's', features: [{ name: 'Base', support: 'measured' }], roundings: [] })).isError, false)
  } finally {
    await p.close()
  }
})

test('a correction note arrives once the current change is done, not on a read', async () => {
  const p = await setup()
  try {
    await p.call('reverse_feature_list')
    p.journal.append('note.created', { noteId: 'n2', text: 'wider', priority: 'correction', anchor: { kind: 'part' } })
    assert.doesNotMatch((await p.call('reverse_feature_list')).text, /pilotNotes/)
    assert.match((await p.call('reverse_feature_add')).text, /pilotNotes.*\n.*"noteId":"n2".*"wholePart":true/)
    const read = JSON.parse((await p.call('read_notes')).text)
    assert.deepEqual(read.notes.map((n: { noteId: string }) => n.noteId), ['n2'], 'still unresolved after being read')
  } finally {
    await p.close()
  }
})

test('finish_job sends a mislabelled hand-over back once, and keeps only well-formed deliberate places', async () => {
  const p = await setup({ features: ['Base', 'Hole'] })
  try {
    const back = await p.call('finish_job', { summary: 's', features: [{ name: 'Base', support: 'measured' }, { name: 'Boss', support: 'inferred' }, { name: 'Hole', support: 'guessed' }], roundings: [] })
    assert.ok(back.isError)
    assert.match(back.text, /Not labelled: \["Hole"\]/, 'a feature with an unknown support counts as unlabelled')
    assert.match(back.text, /Not in the model: \["Boss"\]/)
    assert.equal(p.of('agent.finished').length, 0)
    const ok = await p.call('finish_job', {
      summary: 'box',
      features: [{ name: 'Base', support: 'measured' }],
      roundings: [{ what: 'L', measured: 39.98, nominal: 40, why: 'round' }],
      deliberate: [{ at: [1, 2, 3], why: '  broken tab  ' }, { at: [1, 2], why: 'x' }, { at: [1, 2, 3], why: '   ' }, { at: [1, 'a', 3], why: 'x' }, null],
    })
    assert.equal(ok.isError, false, 'the second hand-over is taken as it is')
    const f = p.of('agent.finished')
    assert.equal(f.length, 1)
    assert.equal(f[0].data.summary, 'box')
    assert.deepEqual(f[0].data.features, [{ name: 'Base', support: 'measured' }])
    assert.deepEqual(f[0].data.deliberate, [{ at: [1, 2, 3], why: 'broken tab' }])
  } finally {
    await p.close()
  }
})

test('over budget: modelling calls are refused, the hand-over tools still work, and the agent is ended after a grace', async () => {
  const hits: BudgetHit[] = []
  let stops = 0
  let over: BudgetHit | null = null
  const p = await setup({ overBudget: () => over, onBudget: (h) => hits.push(h), onStop: () => stops++ })
  try {
    assert.equal((await p.call('reverse_feature_list')).isError, false)
    over = { what: 'turns', used: 151, limit: 150 }
    const r = await p.call('reverse_feature_add')
    assert.ok(r.isError)
    assert.match(r.text, /Budget reached \(turns: 151 of 150\)/)
    assert.equal((await p.call('report_progress', { message: 'handing over' })).isError, false)
    assert.equal((await p.call('checkpoint')).isError, true, 'checkpoint is not a hand-over tool')
    for (let i = 0; i < 3; i++) await p.call('reverse_feature_list')
    await new Promise((r) => setTimeout(r, 20))
    assert.equal(hits.length, 1, 'said once')
    assert.equal(stops, 1, 'ended after five refused calls')
    assert.deepEqual(p.raw.map(([t]) => t), ['reverse_feature_list'])
  } finally {
    await p.close()
  }
})

test('a stop answers every later call with a halt, and ends the agent once', async () => {
  let stops = 0
  const p = await setup({ onStop: () => stops++ })
  try {
    p.journal.append('note.created', { noteId: 'halt', text: 'wrong part', priority: 'stop', anchor: { kind: 'part' } })
    p.journal.append('job.stop_requested', { noteId: 'halt' })
    const r = await p.call('reverse_feature_add')
    assert.ok(r.isError)
    assert.match(r.text, /The person stopped this job/)
    assert.match(r.text, /wrong part/, 'the stop note is said')
    assert.match((await p.call('finish_job', { summary: 's', features: [], roundings: [] })).text, /stopped/)
    await new Promise((r) => setTimeout(r, 20))
    assert.equal(stops, 1)
    assert.deepEqual(p.raw, [])
    assert.equal(p.of('tool.called').length, 0, 'a halted call is not journaled as run')
  } finally {
    await p.close()
  }
})

test('a stop that accepts the model says so', async () => {
  const p = await setup({ before: (j) => j.append('job.stop_requested', { accepted: true }) })
  try {
    assert.match((await p.call('reverse_feature_list')).text, /satisfied with the model/)
  } finally {
    await p.close()
  }
})

test('while paused a call waits, and runs on resume', async () => {
  const p = await setup({ before: (j) => j.append('job.paused', {}) })
  try {
    let done = false
    const pending = p.call('reverse_feature_list').then((r) => ((done = true), r))
    await new Promise((r) => setTimeout(r, 100))
    assert.equal(done, false)
    assert.equal(p.raw.length, 0)
    p.journal.append('job.resumed', {})
    assert.equal((await pending).isError, false)
    assert.deepEqual(p.raw.map(([t]) => t), ['reverse_feature_list'])
  } finally {
    await p.close()
  }
})

test('a repeated read with no change since is answered from the first, a long one with a pointer once; a change or a new session reads again', async () => {
  const p = await setup({ rawText: `{"rows":"${'x'.repeat(3000)}"}` })
  try {
    const first = await p.call('reverse_feature_list')
    const again = await p.call('reverse_feature_list')
    assert.match(again.text, /^Unchanged: nothing has changed the model since you made this same reverse_feature_list call/)
    assert.equal((await p.call('reverse_feature_list')).text, first.text, 'asked once more after the pointer: in full')
    assert.equal(p.raw.length, 1, 'from memory, not upstream')
    await p.call('reverse_feature_list', { feature: 'Base' })
    assert.equal(p.raw.length, 2, 'other arguments, another read')
    await p.call('guide_read', { topic: 'model', section: 'Building' })
    await p.call('reverse_feature_add')
    await p.call('reverse_feature_list')
    assert.equal(p.raw.length, 5, 'the list is read again after a change')
    assert.match((await p.call('guide_read', { topic: 'model', section: 'Building' })).text, /^Unchanged/, 'a guide does not change with the model')
    p.proxy.newSession()
    await p.call('reverse_feature_list')
    await p.call('guide_read', { topic: 'model', section: 'Building' })
    assert.equal(p.raw.length, 7, 'a new conversation has none of the earlier answers')
  } finally {
    await p.close()
  }
})

test('batched calls get the compact answer too; an answer past the limit is cut, saying how to ask for less', async () => {
  const p = await setup({ rawText: 'y'.repeat(MCP_OUTPUT_TOKENS * 4) })
  try {
    const r = await p.call('scanruler_batch', { calls: [{ tool: 'reverse_feature_add', arguments: { feature: { kind: 'extrude' } } }, { tool: 'reverse_feature_add', arguments: { detail: 'none' } }] })
    assert.deepEqual(p.raw[0][1], { calls: [{ tool: 'reverse_feature_add', arguments: { feature: { kind: 'extrude' }, detail: 'brief' } }, { tool: 'reverse_feature_add', arguments: { detail: 'none' } }] })
    assert.ok(r.text.length < MCP_OUTPUT_TOKENS * 3)
    assert.match(r.text, /cut at \d+ of 32000 characters\. Ask for less/)
  } finally {
    await p.close()
  }
})

test('the note tools and wiping the feature list are refused', async () => {
  const p = await setup()
  try {
    for (const tool of ['reverse_note_add', 'reverse_feature_clear', 'element_remove']) assert.match((await p.call(tool)).text, new RegExp(`Not available in Eitri: ${tool}\\.`))
    assert.deepEqual(p.raw, [])
  } finally {
    await p.close()
  }
})

test('the snapshot of a change comes after the agent has its answer, and before its next call', async () => {
  const p = await setup({ snapshotEveryMs: 0 })
  try {
    await p.call('reverse_feature_add')
    await p.call('report_progress', { message: 'next' })
    const order = p.journal.events().map((e) => e.type).filter((t) => t === 'tool.result' || t === 'snapshot.created')
    assert.deepEqual(order, ['tool.result', 'snapshot.created', 'tool.result'])
  } finally {
    await p.close()
  }
})

test('once the model has stopped gaining for too long, only the hand-over tools are answered', async () => {
  let flat = false
  const p = await setup({ features: ['Base'], mustHandOver: () => flat })
  try {
    assert.equal((await p.call('reverse_feature_list')).isError, false)
    flat = true
    const refused = await p.call('reverse_feature_add', { feature: {} })
    assert.equal(refused.isError, true)
    assert.match(refused.text, /finish_job now/)
    assert.equal(p.raw.some(([tool]) => tool === 'reverse_feature_add'), false, 'nothing reached the app')
    assert.equal((await p.call('report_progress', { message: 'handing over' })).isError, false)
  } finally {
    await p.close()
  }
})

test('a hand-over sent back for its STEP lets a few calls through past the budget, to look into it and mend it', async () => {
  let over: BudgetHit | null = null
  const p = await setup({ overBudget: () => over, onFinishStep: async () => ['Solid 1 has a degenerate edge (made by Wall)'] })
  try {
    over = { what: 'turns', used: 151, limit: 150 }
    assert.ok((await p.call('reverse_feature_list')).isError, 'over budget, nothing to mend yet')
    assert.match((await p.call('finish_job', { summary: 's', features: [{ name: 'Base', support: 'measured' }], roundings: [] })).text, new RegExp(`${STEP_MEND_CALLS} more calls`))
    for (let i = 0; i < STEP_MEND_CALLS; i++) assert.equal((await p.call('reverse_feature_add')).isError, false, `call ${i + 1} goes through`)
    assert.ok((await p.call('reverse_feature_add')).isError, 'the allowance is spent')
  } finally {
    await p.close()
  }
})

test('a reading of the deviation map makes the map first when there is none or the model changed since, and says so', async () => {
  const p = await setup({ tolerance: () => 0.2 })
  try {
    const made = () => p.calls.filter((t) => t === 'reverse_body_compare_in_deviation').length
    assert.match((await p.call('scan_heightmap', { of: 'deviation' })).text, /Eitri ran reverse_body_compare_in_deviation first/)
    assert.equal(made(), 1)
    assert.doesNotMatch((await p.call('scan_heightmap', { of: 'deviation' })).text, /Eitri ran/, 'the map still stands')
    await p.call('scan_heightmap', { of: 'height' })
    assert.equal(made(), 1, 'a height map needs none')
    await p.call('reverse_feature_add')
    await p.call('scanruler_batch', { calls: [{ tool: 'scan_heightmap', arguments: { of: 'deviation' } }] })
    assert.equal(made(), 2, 'stale after a change, inside a batch too')
    await p.call('reverse_feature_add')
    await p.call('scanruler_batch', { calls: [{ tool: 'reverse_body_compare_in_deviation' }, { tool: 'scan_heightmap', arguments: { of: 'deviation' } }] })
    assert.equal(made(), 2, 'a batch that makes its own map is left alone')
  } finally {
    await p.close()
  }
})

test('an alignment session sets datums and builds nothing; once locked, the frame is refused to every session after', async () => {
  const p = await setup()
  try {
    p.proxy.align(true)
    assert.equal((await p.call('align_datum')).isError, false, 'the alignment sets the datums')
    const built = await p.call('reverse_feature_add')
    assert.match(built.text, /This session is the alignment: reverse_feature_add is for the build[^]*the datums as your message/)
    for (let i = 1; i < ALIGN_CALLS; i++) await p.call('view_render')
    assert.match((await p.call('view_render')).text, new RegExp(`has had its ${ALIGN_CALLS} tool calls`))
    p.proxy.align(false)
    assert.equal((await p.call('align_datum')).isError, false, 'not locked: the build may still set its frame')
    p.proxy.lockDatums()
    const again = await p.call('align_datum')
    assert.ok(again.isError)
    assert.match(again.text, /The datums were set in the alignment step and are locked/)
    assert.ok((await p.call('scanruler_batch', { calls: [{ tool: 'section_cut' }, { tool: 'align_auto' }] })).isError, 'nor inside a batch')
    assert.equal((await p.call('reverse_feature_add')).isError, false)
    assert.equal(p.raw.filter(([tool]) => tool === 'align_datum').length, 2, 'the locked call did not reach the app')
  } finally {
    await p.close()
  }
})

test('a study session reads and measures but builds nothing, and is told to write once it has had its calls', async () => {
  const p = await setup()
  try {
    p.proxy.study(true)
    assert.equal((await p.call('reverse_feature_list')).isError, false, 'a read goes through')
    const built = await p.call('reverse_feature_add')
    assert.ok(built.isError)
    assert.match(built.text, /This session is the study: reverse_feature_add is for the build/)
    assert.ok((await p.call('scanruler_batch', { calls: [{ tool: 'reverse_feature_list' }, { tool: 'reverse_feature_add' }] })).isError, 'nor inside a batch')
    for (const own of ['checkpoint', 'finish_job']) assert.ok((await p.call(own)).isError, `${own} is the build's`)
    assert.equal((await p.call('report_progress', { message: 'reading sections' })).isError, false)
    assert.deepEqual(p.raw.map(([tool]) => tool), ['reverse_feature_list'], 'nothing refused reached the app')
    // The one read and the progress line were counted; the rest of its calls, then it is told to write.
    for (let i = 2; i < STUDY_CALLS; i++) await p.call('scan_heightmap')
    assert.match((await p.call('scan_heightmap')).text, new RegExp(`has had its ${STUDY_CALLS} tool calls`))
    p.proxy.study(false)
    assert.equal((await p.call('reverse_feature_add')).isError, false, 'the build after it builds')
  } finally {
    await p.close()
  }
})
