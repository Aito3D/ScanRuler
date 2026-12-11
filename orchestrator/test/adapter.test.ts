// SPDX-License-Identifier: AGPL-3.0-only
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { agentCallLimitMs, agentMayCall, agentTask, compactArgs, continuedTask, groupTask, structuralTask, rebuildTask, PICTURE_MAX_SIDE, agentTools, batchedTools, briefText, changesModel, majorPlaces, makeCall, meshFaults, buildsModel, studyTask, alignTask, axisShare, measuringCalls, scanFrameOf, setsDatums, PAGE_LOST, CONNECTION_LOST, plannerInput, refusedInCall, saveProject, type Upstream, type UpstreamTool } from '../src/upstream-adapter/index.ts'

const tool = (name: string, readOnly: boolean): UpstreamTool => ({ name, inputSchema: { type: 'object' }, annotations: { readOnlyHint: readOnly } })
const tools = [
  tool('reverse_feature_add', false),
  tool('reverse_feature_list', true),
  tool('reverse_export_step', false),
  tool('scan_open', false),
  tool('mesh_cut', false),
  tool('scanruler_wait', false),
  tool('scanruler_batch', false),
]
const byName = new Map(tools.map((t) => [t.name, t]))

test('the agent is offered modelling tools, not file or session ones', () => {
  assert.deepEqual(agentTools(tools).map((t) => t.name), ['reverse_feature_add', 'reverse_feature_list', 'scanruler_wait', 'scanruler_batch'])
  assert.ok(!agentMayCall('reverse_export_step'))
  assert.ok(!agentMayCall('scan_open'))
  assert.ok(!agentMayCall('mesh_cut'))
})

test('a snapshot follows calls that may change the model', () => {
  assert.ok(changesModel('reverse_feature_add', {}, byName))
  assert.ok(!changesModel('reverse_feature_list', {}, byName))
  assert.ok(!changesModel('scanruler_wait', {}, byName))
  assert.ok(changesModel('scanruler_batch', { calls: [{ tool: 'reverse_feature_list' }, { tool: 'reverse_feature_add' }] }, byName))
  assert.ok(!changesModel('scanruler_batch', { calls: JSON.stringify([{ tool: 'reverse_feature_list' }]) }, byName))
})

test('batched tool names are read from a plain list only; a JSON string or a file is refused', () => {
  const job = '/jobs/j1'
  assert.deepEqual(batchedTools({ calls: [{ tool: 'scan_open' }] }), ['scan_open'])
  assert.deepEqual(batchedTools({ calls: '[{"tool":"scan_open"}]' }), [])
  assert.deepEqual(refusedInCall('scanruler_batch', { calls: [{ tool: 'reverse_feature_add', arguments: {} }] }, job), [])
  assert.deepEqual(refusedInCall('scanruler_batch', { calls: [{ tool: 'scan_open' }, { tool: 'scanruler_batch', arguments: { calls: [{ tool: 'session_reset' }] } }] }, job), ['scan_open', 'session_reset'])
  for (const args of [{ calls: '{"calls":[{"tool":"scan_open"}]}' }, { calls: '[]' }, { file: '/jobs/j1/agent/calls.json' }, { calls: [], file: '/jobs/j1/agent/calls.json' }, { calls: [{ arguments: {} }] }, { calls: [null] }, {}])
    assert.equal(refusedInCall('scanruler_batch', args, job).length, 1, JSON.stringify(args))
  assert.deepEqual(refusedInCall('reverse_feature_list', { path: '/jobs/j1/agent/a/b.json' }, job), [])
  assert.equal(refusedInCall('reverse_feature_list', { path: '/jobs/j1/agent' }, job).length, 1, 'the folder itself is no file')
  // The rest of the job's folder is Eitri's: the journal, the inbox, runtime.json, the proxy's config, the snapshots.
  for (const p of ['/jobs/j1/journal.jsonl', '/jobs/j1/inbox.jsonl', '/jobs/j1/runtime.json', '/jobs/j1/agent-mcp.json', '/jobs/j1/snapshots/1/model.step', '/jobs/j1/agent/../journal.jsonl'])
    assert.equal(refusedInCall('reverse_feature_list', { path: p }, job).length, 1, p)
  assert.equal(refusedInCall('scanruler_batch', { calls: [{ tool: 'view_render', to: '/jobs/j1/journal.jsonl' }] }, job).length, 1, 'a batched answer written into the journal')
  assert.equal(refusedInCall('reverse_feature_list', { path: '/jobs/j10/x' }, job).length, 1, 'a sibling sharing the prefix')
  assert.equal(refusedInCall('reverse_feature_list', { path: 42 }, job).length, 1)
})

test('the contract names what moved: a parameter gone, a blocked tool renamed', async () => {
  const { checkTools, TOOLS_USED, BLOCKED_MUST_EXIST } = await import('../src/upstream-adapter/contract.ts')
  const full = [...new Set([...Object.keys(TOOLS_USED), ...BLOCKED_MUST_EXIST])].map((name) => ({
    name,
    inputSchema: { type: 'object' as const, properties: Object.fromEntries((TOOLS_USED[name] ?? []).map((p) => [p, {}])) },
  }))
  assert.ok(checkTools(full).filter((i) => i.item !== 'agent tool set').every((i) => i.ok))
  const moved = full
    .filter((t) => t.name !== 'session_reset')
    .map((t) => (t.name === 'reverse_body_review' ? { ...t, inputSchema: { type: 'object' as const, properties: { tolerance: {} } } } : t))
  const broken = checkTools(moved).filter((i) => !i.ok && i.item !== 'agent tool set')
  assert.deepEqual(
    broken.map((b) => `${b.item}: ${b.detail}`),
    ['tool reverse_body_review: parameters gone: picture', 'blocked session_reset: renamed or gone: the agent block no longer applies to it'],
  )
})

test('the brief reaches the planner, and nothing is said without one', () => {
  assert.ok(plannerInput({}, {}, [], 'The key slot is broken').includes(briefText('The key slot is broken')))
  assert.ok(!plannerInput({}, {}, []).includes('Brief'))
})

test('majorPlaces keeps the places deeper than the profile’s maxDeviation, the place criterion’s own limit', () => {
  const review = { bodies: 1, byFeature: [], features: [], places: [{ kind: 'excess', mm3: 900, maxDepth: 4, maker: null }, { kind: 'off', mm3: 50, maxDepth: 0.15, maker: null }, { kind: 'missing', mm3: 20, maker: null }] }
  assert.deepEqual(majorPlaces(review, 0.3).map((p) => p.mm3), [900, 20])
  assert.deepEqual(majorPlaces(review, 0.1).map((p) => p.mm3), [900, 50, 20], 'the 0.15 mm place fails a 0.1 mm limit')
})

test('a project export replaces the job’s earlier one whole, leaving no partial file', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'eitri-save-'))
  const path = join(dir, 'part.scanruler')
  writeFileSync(path, 'first run')
  const asked: Record<string, unknown>[] = []
  // As the app does: a project is never written over an existing file.
  const up = {
    call: async (_tool: string, args: Record<string, unknown>) => {
      asked.push(args)
      writeFileSync(String(args.path), 'correction pass', { flag: 'wx' })
      return { file: { path: args.path } }
    },
  } as unknown as Upstream
  assert.equal(await saveProject(up, path), path)
  assert.equal(readFileSync(path, 'utf8'), 'correction pass')
  assert.deepEqual(readdirSync(dir), ['part.scanruler'])
  assert.match(String(asked[0].path), /part\.saving-\d+-\d+\.scanruler$/, 'saved under a fresh name, still a project file')
})

test('one call gives up at its deadline, queued waits included, in words that say the tab is lost', async () => {
  const asked: Record<string, unknown>[] = []
  // A job that never finishes: queued, then running at every wait.
  const client = {
    callTool: async (r: { name: string; arguments?: Record<string, unknown> }, _s: unknown, o?: { timeout?: number }) => {
      asked.push({ name: r.name, ...r.arguments, timeout: o?.timeout })
      await new Promise((d) => setTimeout(d, 30))
      return { content: [{ type: 'text', text: r.name === 'scanruler_wait' ? '{"state":"running"}' : '{"queued":true,"job":"j1"}' }] }
    },
  }
  const { raw } = makeCall(client as any, 100)
  await assert.rejects(raw('reverse_body_review'), (e: Error) => PAGE_LOST.test(e.message) && /reverse_body_review/.test(e.message))
  assert.ok(asked.length >= 2 && asked.length <= 5, `${asked.length} calls`)
  assert.ok(asked.every((a) => (a.timeout as number) <= 100), 'no call outlives the deadline')
  assert.equal(asked[1].name, 'scanruler_wait')
  assert.equal(asked[1].timeoutSeconds, 1)
})

test('an answer spilled to a file for its size is read whole from it, not taken for the stub', async () => {
  const file = join(mkdtempSync(join(tmpdir(), 'eitri-spill-')), 'scan_segment.json')
  writeFileSync(file, JSON.stringify({ found: 2, regions: [{ id: 1 }, { id: 2 }] }))
  const client = { callTool: async () => ({ content: [{ type: 'text', text: JSON.stringify({ truncated: true, file, brief: { found: 2 } }) }] }) }
  const { call } = makeCall(client as any)
  assert.equal((await call('scan_segment', { limit: 200 })).regions.length, 2)
})

test('the task gives the edge break, and points a freeform part to the surface route', () => {
  const scan = { triangles: 1, vertices: 1, size: 1, bounds: { min: [0, 0, 0], max: [1, 1, 1] } } as any
  const criteria = { tolerance: 0.3, minWithinPct: 80, maxDeviation: 1, maxVolumeErrorPct: 5 }
  const t = agentTask(scan, '/s.stl', { graph: {}, plan: { archetype: 'freeform', groups: [] }, criteria, edgeBreak: 1 })
  assert.match(t, /Edge break: 1 mm/)
  assert.match(t, /freeform: model its skin as surfaces/)
  const plain = agentTask(scan, '/s.stl', { graph: {}, plan: { archetype: 'prismatic', groups: [] }, criteria })
  assert.doesNotMatch(plain, /Edge break|freeform/)
})

test('a build split by plan group: each session gets its group and what the ones before did; only the last hands over', () => {
  const plan = { groups: [{ name: 'Base', features: [{ kind: 'extrude' }] }, { name: 'Holes', features: [{ kind: 'hole' }] }] }
  const before = { features: [{ name: 'Plate' }], progress: ['plate done'], questions: ['draft? → assumed: none'], metrics: { withinPct: 80 }, summary: 'plate built' }
  const first = groupTask('BASE', plan, 0, before)
  assert.match(first, /^BASE\n/)
  assert.match(first, /group 1 of 2, "Base"/)
  assert.match(first, /Do not call finish_job/)
  assert.doesNotMatch(first, /plate built/, 'the first session has nobody before it')
  const second = groupTask('BASE', plan, 1, before)
  assert.match(second, /group 2 of 2, "Holes": \[\{"kind":"hole"\}\]/)
  assert.match(second, /"name":"Plate"/)
  assert.match(second, /The last session said: plate built/)
  assert.match(second, /- draft\? → assumed: none/)
  assert.match(second, /finish_job with every feature/)
})

test('a review still running past its limit answers the agent, who can narrow it, without reading as a lost tab', async () => {
  const client = {
    callTool: async (r: { name: string }) => {
      await new Promise((d) => setTimeout(d, 20))
      return { content: [{ type: 'text', text: r.name === 'scanruler_wait' ? '{"state":"running"}' : '{"queued":true,"job":"j7"}' }] }
    },
  }
  const { raw } = makeCall(client as any, 10_000)
  const r = await raw('reverse_body_review', { tolerance: 0.3 }, 50)
  assert.equal(r.isError, true)
  const t = r.content[0].text!
  assert.doesNotMatch(t, PAGE_LOST)
  assert.match(t, /goes on in the app as job j7.*narrow it \(within/)
  assert.equal(agentCallLimitMs('reverse_body_review'), 3 * 60_000)
  assert.equal(agentCallLimitMs('reverse_build'), undefined, 'builds keep the long deadline')
})

test('the compact answer: brief, else score; never for one named feature', () => {
  const byName = new Map<string, UpstreamTool>([
    ['reverse_feature_list', { name: 'reverse_feature_list', inputSchema: { type: 'object', properties: { detail: { enum: ['brief', 'full'] } } } }],
    ['reverse_body_compare', { name: 'reverse_body_compare', inputSchema: { type: 'object', properties: { detail: { enum: ['score', 'full'] } } } }],
    ['reverse_section_fit', { name: 'reverse_section_fit', inputSchema: { type: 'object', properties: { detail: { type: 'number' } } } }],
  ])
  assert.deepEqual(compactArgs('reverse_feature_list', {}, byName), { detail: 'brief' })
  assert.deepEqual(compactArgs('reverse_feature_list', { feature: 'Base' }, byName), { feature: 'Base' })
  assert.deepEqual(compactArgs('reverse_body_compare', { range: 1 }, byName), { range: 1, detail: 'score' })
  assert.deepEqual(compactArgs('reverse_section_fit', {}, byName), {}, 'a numeric detail is not an answer size')
})

test('the structural pass and a renewed conversation carry the part: scan box, criteria, graph', () => {
  const scan = { triangles: 1, vertices: 1, size: 1, bounds: { min: [0, 0, 0], max: [4, 5, 6] } } as any
  const base = agentTask(scan, '/s.stl', { graph: { planes: ['P1'] }, plan: null, criteria: { tolerance: 0.3, minWithinPct: 80, maxDeviation: 1, maxVolumeErrorPct: 5 } })
  const review = { bodies: 1, byFeature: [], places: [], features: [] }
  const s = structuralTask(base, [{ criterion: 'within', value: 70, limit: 80 }], review, { tolerance: 0.3, maxDeviation: 1 } as any)
  assert.match(s, /max \[4, 5, 6\]/)
  assert.match(s, /tolerance ±0\.3 mm/)
  assert.match(s, /"planes":\["P1"\]/)
  assert.match(s, /does not meet the job's exit criteria/)
  const c = continuedTask('TASK', { features: [{ name: 'Base' }], progress: ['base done'], questions: [], metrics: { withinPct: 90 } })
  assert.match(c, /^TASK\n\nThis is a fresh conversation/)
  assert.match(c, /"name":"Base"[\s\S]*- base done/)
})

test('a picture the agent asks for is held within PICTURE_MAX_SIDE, its shape kept', () => {
  const none = new Map<string, UpstreamTool>()
  assert.equal(PICTURE_MAX_SIDE, 800)
  assert.deepEqual(compactArgs('section_render', { plane: 'YZ' }, none), { plane: 'YZ', width: 800 }, 'unasked: not upstream\'s 1200')
  assert.deepEqual(compactArgs('section_render', { plane: 'YZ', width: 1200, height: 1000 }, none), { plane: 'YZ', width: 800, height: 667 })
  assert.deepEqual(compactArgs('view_render', { height: 1600 }, none), { height: 800 })
  assert.deepEqual(compactArgs('view_render', { width: 600 }, none), { width: 600 }, 'a small one as asked')
  assert.deepEqual(compactArgs('scan_query', { width: 3000 }, none), { width: 3000 }, 'only pictures')
  const batched = compactArgs('scanruler_batch', { calls: [{ tool: 'section_render', arguments: { section: 'S1', width: 1600 } }] }, none) as any
  assert.deepEqual(batched.calls[0].arguments, { section: 'S1', width: 800 }, 'in a batch too')
})

test('the build from the scan again says what the first model was and where it stayed off', () => {
  const review = { bodies: 1, byFeature: [], places: [{ kind: 'excess', mm3: 40, maxDepth: 3, at: [1, 2, 3] }, { kind: 'missing', mm3: 5, maxDepth: 0.5 }], features: [] } as any
  const t = rebuildTask('BASE', { features: [{ name: 'Base' }], questions: ['Sharp edges? → assumed: sharp'], metrics: { withinPct: 72 } }, [{ criterion: 'within', value: 72, limit: 80 }], review, { tolerance: 0.3, maxDeviation: 1 })
  assert.match(t, /^BASE\n\nA first model/)
  assert.match(t, /"name":"Base"/)
  assert.match(t, /"withinPct":72/)
  assert.match(t, /"maxDepth":3/)
  assert.doesNotMatch(t, /"maxDepth":0\.5/, 'places no deeper than the maximum deviation left out')
  assert.match(t, /- Sharp edges\? → assumed: sharp/)
  assert.match(t, /keeps whichever of the two models measures better/)
  assert.match(t, /any alignment the first build made is gone/)
  const aligned = rebuildTask('BASE', { features: [], questions: [], metrics: null }, [], review, { tolerance: 0.3, maxDeviation: 1 }, true)
  assert.match(aligned, /as it was aligned, with no model/)
  assert.doesNotMatch(aligned, /alignment the first build made is gone/)
})

test('a lost connection to the app is told from a failure of the part', () => {
  for (const e of ['MCP error -32000: Connection closed', 'Not connected', 'MCP error -32001: Request timed out', 'reverse_body_review: unavailable: The ScanRuler page closed the connection before it answered.'])
    assert.match(e, CONNECTION_LOST)
  for (const e of ['The agent built no solid body.', 'project_save: invalid_input: … is already there']) assert.doesNotMatch(e, CONNECTION_LOST)
})

test('faces the mesher fails on are read off the body check, in the app\'s words; none when it answers nothing', async () => {
  const up = (answer: unknown) => ({ call: async (tool: string) => (tool === 'reverse_body_check' ? answer : null) }) as unknown as Upstream
  assert.deepEqual(await meshFaults(up({ bodies: [{ meshFaults: [{ words: 'The mesher failed on face 203' }] }, { meshFaults: [] }] })), ['The mesher failed on face 203'])
  assert.deepEqual(await meshFaults(up({ bodies: [{}] })), [])
  assert.deepEqual(await meshFaults(up(null)), [])
})

test('the alignment: its task asks for the datums alone, the study after it is told them, and the frame is scored on the scan\'s flat faces', () => {
  const task = alignTask('BASE')
  assert.match(task, /^BASE\n\nTHIS SESSION SETS THE DATUMS ONLY: build nothing/)
  for (const head of ['PRIMARY:', 'SECONDARY:', 'ORIGIN:', 'SYMMETRY:', 'LEFT OFF THE AXES:']) assert.ok(task.includes(head), head)
  assert.match(studyTask('BASE', 'PRIMARY: hub foot'), /2\. The datums are set and locked[^\n]*\nPRIMARY: hub foot\n3\./)
  assert.match(studyTask('BASE'), /2\. Set the datums from function/)
  assert.deepEqual(['align_datum', 'align_auto', 'align_clear', 'section_cut'].map((t) => setsDatums(t, {})), [true, true, true, false])
  assert.equal(setsDatums('scanruler_batch', { calls: [{ tool: 'section_cut' }, { tool: 'align_symmetry' }] }), true)
  const c = Math.cos(Math.PI / 6)
  const planes = [
    { id: 'P1', normal: [0, 0, 1], area: 300 },
    { id: 'P2', normal: [-1, 0, 0], area: 100 },
    { id: 'P3', normal: [c, 0.5, 0], area: 100 },
  ]
  const I = [1, 0, 0, 0, 1, 0, 0, 0, 1]
  assert.deepEqual(axisShare(planes, I), { pct: 80, off: [{ id: 'P3', area: 100, deg: 30 }] })
  // Turned 30° about Z, P3 comes onto X and P2 leaves it.
  assert.deepEqual(axisShare(planes, [c, 0.5, 0, -0.5, c, 0, 0, 0, 1]), { pct: 80, off: [{ id: 'P2', area: 100, deg: 30 }] })
  assert.deepEqual(axisShare([], I), { pct: null, off: [] })
})

test('a study task forbids building and asks for the account; the build task that follows carries the study', () => {
  const scan = { triangles: 10, vertices: 5, size: 50, bounds: { min: [0, 0, 0], max: [10, 20, 30] } } as never
  const criteria = { tolerance: 0.2, minWithinPct: 85, maxDeviation: 0.6, maxVolumeErrorPct: 3 }
  const base = agentTask(scan, '/s.stl', { graph: {}, plan: { archetype: 'moulded', groups: [] }, criteria })
  const study = studyTask(base)
  assert.ok(study.startsWith(base))
  assert.match(study, /THIS SESSION IS THE STUDY ONLY: build nothing/)
  for (const head of ['PART:', 'DESIGN:', 'DATUMS:', 'SCAN DEFECTS:', 'DEFORMATION:', 'DRAFT:', 'MEMBERS:', 'CONSTRUCTION:', 'ROUNDS:', 'RISKS:', 'OPEN:']) assert.ok(study.includes(head), head)
  const build = agentTask(scan, '/s.stl', { graph: {}, plan: null, criteria, study: 'ROUNDS: arm underside R3 to R5, runs on round the hub ring' })
  assert.match(build, /Study of the part, made on the scan before anything was built[^\n]*\nROUNDS: arm underside R3 to R5/)
  assert.doesNotMatch(base, /Study of the part/)
  assert.deepEqual(['reverse_feature_add', 'reverse_sketch_edit', 'reverse_parameter_add', 'reverse_plan_set', 'align_datum', 'section_cut', 'element_fit'].map((t) => buildsModel(t, {})), [true, true, true, false, false, false, false])
  assert.equal(buildsModel('scanruler_batch', { calls: [{ tool: 'section_cut' }, { tool: 'reverse_feature_update' }] }), true)
})

test('the task says which frame the graph stands in', () => {
  const scan = { fileName: 's.stl', vertices: 3, triangles: 1, size: 1, bounds: { min: [0, 0, 0], max: [1, 1, 1] } } as Parameters<typeof agentTask>[0]
  const x = { graph: { planes: ['P1'] }, plan: { archetype: 'moulded', groups: [] }, criteria: { tolerance: 0.3, minWithinPct: 80, maxDeviation: 1, maxVolumeErrorPct: 5 } }
  const posed = agentTask(scan, '/s.stl', { ...x, posed: true })
  assert.match(posed, /in the aligned frame/)
  assert.match(posed, /its sizes and order hold, its positions are in the frame before the alignment/)
  const raw = agentTask(scan, '/s.stl', x)
  assert.match(raw, /in the scan's own frame, as opened: once an alignment is applied, its sizes hold and its positions do not/)
  assert.doesNotMatch(raw, /in the aligned frame/)
})

test('the frame the scan stands in is read in one call: the alignment and the box; neither when the app says neither', async () => {
  const up = (scan: unknown) => ({ call: async () => ({ scan }) }) as unknown as Upstream
  const bounds = { min: [0, 0, 0], max: [1, 2, 3] }
  assert.deepEqual(await scanFrameOf(up({ bounds, appliedAlignment: { rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1], translation: [1, 2, 3] } })), { pose: { r: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [1, 2, 3] }, bounds })
  assert.deepEqual(await scanFrameOf(up({ bounds })), { pose: null, bounds })
  assert.deepEqual(await scanFrameOf({ call: async () => Promise.reject(new Error('busy')) } as unknown as Upstream), { pose: null, bounds: null })
})

test('the calls that measure the scan are counted, those of a batch one by one', () => {
  for (const t of ['reverse_section_fit', 'reverse_section_stack', 'section_cut', 'section_render', 'scan_draft', 'scan_heightmap', 'element_fit', 'element_fit_marked']) assert.equal(measuringCalls(t, {}), 1, t)
  for (const t of ['reverse_feature_add', 'reverse_body_review', 'checkpoint', 'view_render', 'scan_open', 'session_state']) assert.equal(measuringCalls(t, {}), 0, t)
  assert.equal(measuringCalls('scanruler_batch', { calls: [{ tool: 'reverse_section_fit' }, { tool: 'reverse_feature_add' }, { tool: 'element_fit' }] }), 2)
})

test('the sheet goes to the build and to the study, each told what to do with it', () => {
  const scan = { fileName: 's.stl', vertices: 3, triangles: 1, size: 1, bounds: { min: [0, 0, 0], max: [1, 1, 1] } } as Parameters<typeof agentTask>[0]
  const x = { graph: {}, plan: null, criteria: { tolerance: 0.3, minWithinPct: 80, maxDeviation: 1, maxVolumeErrorPct: 5 } }
  const t = agentTask(scan, '/s.stl', { ...x, sheet: 'SHEET-TEXT' })
  assert.match(t, /take outline numbers from it/)
  assert.match(t, /SHEET-TEXT/)
  assert.doesNotMatch(agentTask(scan, '/s.stl', x), /[Mm]easurement sheet/)
  assert.match(studyTask('BASE', 'D', true), /cut only what the sheet lacks/)
  assert.doesNotMatch(studyTask('BASE', 'D'), /sheet/)
})
