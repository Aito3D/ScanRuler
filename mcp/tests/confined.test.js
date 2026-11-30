// SPDX-License-Identifier: AGPL-3.0-only
// Where the server writes and reads for a call: every path an agent names
// to write (a returned file, a batch call's to) is refused where
// scanruler_write refuses — hidden files, tool folders, agents' and tools'
// own files — and a mesh or a project is not written over without
// overwrite; every file read for a call ($file, a batch's file) lies in a
// folder a scan was opened from (before one, where the server started), or
// is an answer this copy wrote. A batch
// whose checkpoint failed says so when it cannot roll back, and an export
// still running at the answer limit answers with its job and runs on.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { PageLink } from '../src/link.js'
import { createMcpServer } from '../src/mcp.js'
import { httpServer } from '../src/serve.js'
import { saveFileResult } from '../src/tools.js'
import { fakePage } from './fakePage.js'

const TOKEN = 'a-token-for-the-confined-tests'
const obj = (properties = {}) => ({ type: 'object', properties, additionalProperties: false })
const COMMANDS = [
  { name: 'session.state', title: 'Read the session', description: 'The session.', input: obj(), readOnly: true, returnsFile: false, returnsImage: false },
  { name: 'scan.open', title: 'Open a scan', description: 'Opens.', input: obj({ bytes: { type: 'string', format: 'binary' }, name: { type: 'string' }, discard: { type: 'boolean' } }), readOnly: false, returnsFile: false, returnsImage: false },
  { name: 'export.stl', title: 'Export STL', description: 'Exports.', input: obj({ ms: { type: 'number' } }), readOnly: true, returnsFile: true, returnsImage: false },
  { name: 'demo.read', title: 'Read', description: 'Reads.', input: obj({ points: { type: 'array' } }), readOnly: true, returnsFile: false, returnsImage: false },
  { name: 'demo.change', title: 'Change', description: 'Changes.', input: obj({ fail: { type: 'boolean' } }), readOnly: false, returnsFile: false, returnsImage: false },
  { name: 'history.checkpoint', title: 'Mark the history', description: 'Marks.', input: obj(), readOnly: false, returnsFile: false, returnsImage: false },
  { name: 'history.restore', title: 'Back to a mark', description: 'Restores.', input: obj({ checkpoint: { type: 'string' } }), readOnly: false, returnsFile: false, returnsImage: false },
]

let dir
let scanDir
let link
let http
let client
let page

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'scanruler-confined-'))
  scanDir = join(dir, 'scan')
  await mkdir(scanDir, { recursive: true })
  await writeFile(join(scanDir, 'part.stl'), Buffer.alloc(84))
  link = new PageLink({ token: TOKEN })
  http = httpServer({})
  link.attach(http)
  await new Promise((resolve) => http.listen(0, '127.0.0.1', resolve))
  const server = createMcpServer({ link, version: '0.0.0', cwd: dir, outDir: dir, connectHelp: () => 'Pair it.', serverInfo: () => ({}), pageTimeoutMs: 50, answerWithinMs: 400 })
  const [a, b] = InMemoryTransport.createLinkedPair()
  client = new Client({ name: 'test', version: '0.0.0' })
  await Promise.all([server.connect(a), client.connect(b)])
  ;({ page } = await fakePage(http.address().port, {
    token: TOKEN,
    commands: COMMANDS,
    answer: async (name, input) => {
      if (name === 'session.state') return { busy: null, running: null }
      if (name === 'scan.open') return { scan: { fileName: input.name } }
      if (name === 'export.stl') {
        if (input.ms) await new Promise((r) => setTimeout(r, input.ms))
        return { file: { name: 'model.stl', mimeType: 'model/stl', bytes: new Uint8Array([1, 2, 3]) } }
      }
      if (name === 'demo.read') return { got: input.points ?? null }
      if (name === 'history.checkpoint') throw { code: 'internal', message: 'no history here' }
      if (name === 'demo.change') {
        if (input.fail) throw { code: 'invalid_state', message: 'Not now.' }
        return { ok: true }
      }
      throw { code: 'unknown_command', message: name }
    },
  }))
})
after(async () => {
  await client.close()
  page.close()
  link.close()
  http.close()
})

const call = async (name, args = {}) => {
  const r = await client.callTool({ name, arguments: args })
  const text = r.content[0].text
  return { error: r.isError === true, text, json: r.isError ? null : JSON.parse(text) }
}

test('a mesh or a project is not written over without overwrite; another kind is', async () => {
  const at = await mkdtemp(join(tmpdir(), 'scanruler-overwrite-'))
  const file = (name) => ({ file: { name, mimeType: 'application/octet-stream', bytes: new Uint8Array([9]) } })
  for (const name of ['part.stl', 'work.scanruler']) {
    await writeFile(join(at, name), 'keep')
    await assert.rejects(saveFileResult(file(name), { path: name }, { cwd: at, outDir: at }), { code: 'invalid_input', message: /overwrite: true/ })
    assert.equal(await readFile(join(at, name), 'utf8'), 'keep')
    await saveFileResult(file(name), { path: name, overwrite: true }, { cwd: at, outDir: at })
    assert.deepEqual([...(await readFile(join(at, name)))], [9])
  }
  await writeFile(join(at, 'part.step'), 'old')
  await saveFileResult(file('part.step'), { path: 'part.step' }, { cwd: at, outDir: at })
  assert.deepEqual([...(await readFile(join(at, 'part.step')))], [9])
})

test('before a scan was opened from a folder, a $file is read only in the folder the server started in', async () => {
  await writeFile(join(dir, 'stations.json'), '[1,2]')
  assert.deepEqual((await call('demo_read', { points: { $file: 'stations.json' } })).json.got, [1, 2])
  const elsewhere = join(await mkdtemp(join(tmpdir(), 'scanruler-elsewhere-')), 'stations.json')
  await writeFile(elsewhere, '[1,2]')
  const r = await call('demo_read', { points: { $file: elsewhere } })
  assert.match(r.text, /^invalid_input: \$file: .*where this server started/)
})

test('a returned file is not written where agents or tools take instructions from, and a mesh not over one there', async () => {
  assert.equal((await call('scan_open', { path: join(scanDir, 'part.stl') })).error, false)
  for (const path of [join(scanDir, '.claude', 'model.stl'), join(dir, 'other', '.config', 'model.stl'), join(scanDir, 'settings.json'), join(scanDir, '.model.stl')]) {
    const r = await call('export_stl', { path })
    assert.equal(r.error, true, path)
    assert.match(r.text, /is refused/, path)
  }
  // An ordinary folder, the scan's or another, takes it — once, then only with overwrite.
  const target = join(dir, 'out', 'model.stl')
  assert.equal((await call('export_stl', { path: target })).json.file.path, target)
  const again = await call('export_stl', { path: target })
  assert.match(again.text, /already there .* overwrite: true/)
  assert.equal((await call('export_stl', { path: target, overwrite: true })).error, false)
  const { tools } = await client.listTools()
  const schema = tools.find((t) => t.name === 'export_stl').inputSchema
  assert.equal(schema.properties.overwrite.type, 'boolean')
  assert.ok(schema.properties.wait, 'an export runs as a job, so it takes wait')
})

test('a batch answer is not written to a tool’s file; one written anywhere else is read back by $file, another file outside the scan’s folder is not', async () => {
  const refused = await call('scanruler_batch', { calls: [{ tool: 'demo_read', arguments: { points: [1] }, to: join(scanDir, 'settings.json') }] })
  assert.match(refused.text, /^invalid_input: calls\[0\]\.to: .*is refused.*Nothing was run\.$/)
  const answer = join(dir, 'answers', 'read.json')
  const wrote = await call('scanruler_batch', { calls: [{ tool: 'demo_read', arguments: { points: [4, 5] }, to: answer }, { tool: 'demo_read', arguments: { points: { $file: answer, $at: 'got' } } }] })
  assert.deepEqual(wrote.json.results[1].result.got, [4, 5])

  const stranger = join(dir, 'secret.json')
  await writeFile(stranger, '[7]')
  const r = await call('demo_read', { points: { $file: stranger } })
  assert.match(r.text, /outside the folders/)
  const fromFile = await call('scanruler_batch', { file: stranger })
  assert.match(fromFile.text, /^invalid_input: file: .*outside the folders/)

  // In the scan's folder, but a tool's: not read either, nor by scanruler_read.
  await mkdir(join(scanDir, '.claude'), { recursive: true })
  await writeFile(join(scanDir, '.claude', 'settings.json'), '[8]')
  assert.match((await call('demo_read', { points: { $file: join(scanDir, '.claude', 'settings.json') } })).text, /is refused/)
  assert.match((await call('scanruler_read', { path: '.claude/settings.json' })).text, /is refused/)
  await writeFile(join(scanDir, 'stations.json'), '[3]')
  assert.deepEqual((await call('demo_read', { points: { $file: 'stations.json' } })).json.got, [3])
})

test('a batch of more calls than its schema takes is refused with nothing run; a file of them is the way to more', async () => {
  const runs = page.runs.length
  const r = await call('scanruler_batch', { calls: Array.from({ length: 201 }, () => ({ tool: 'demo_read', arguments: { points: [1] } })) })
  assert.match(r.text, /^invalid_input: calls: at most 200 in one batch, not 201/)
  assert.equal(page.runs.length, runs)
  assert.equal((await call('scanruler_batch', { calls: Array.from({ length: 200 }, () => ({ tool: 'demo_read', arguments: { points: [1] } })) })).json.ran, 200)
})

test('a batch whose checkpoint failed says why it could not roll back', async () => {
  const r = await call('scanruler_batch', { calls: [{ tool: 'demo_change' }, { tool: 'demo_change', arguments: { fail: true } }] })
  assert.equal(r.json.failed.index, 1)
  assert.match(r.json.rollbackError, /^no checkpoint: internal: no history here/)
})

test('an export still running at the answer limit answers with its job, and its file is written', async () => {
  const target = join(dir, 'slow', 'model.stl')
  const r = await call('export_stl', { path: target, ms: 800 })
  assert.equal(r.json.queued, true)
  let done
  for (let i = 0; i < 20 && !done; i++) {
    const w = await call('scanruler_wait', { for: 'job', job: r.json.job, timeoutSeconds: 1 })
    if (w.json.state === 'done') done = w.json
  }
  assert.equal(done.result.file.path, target)
  assert.deepEqual([...(await readFile(target))], [1, 2, 3])
})

test('a returned file goes under its own extension only, and nowhere hidden or run at login, wherever the folder; an ordinary one outside the scan’s takes it', async () => {
  for (const [path, why] of [
    [join(dir, 'home', '.bashrc.d', 'a.stl'), /"\.bashrc\.d" is a hidden folder/],
    [join(dir, 'home', '.docker', 'model.stl'), /"\.docker" holds/],
    [join(dir, 'home', 'Library', 'LaunchAgents', 'model.stl'), /runs or reads what is in "launchagents"/],
    [join(dir, 'AppData', 'Roaming', 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'model.stl'), /"start menu"/],
    [join(scanDir, 'model.sh'), /written under that extension only/],
    [join(scanDir, 'model'), /written under that extension only/],
    [join(scanDir, 'model.stl:x.stl'), /colon/],
  ]) {
    const r = await call('export_stl', { path })
    assert.equal(r.error, true, path)
    assert.match(r.text, why, path)
  }
  // As the orchestrator writes: a job's folder, never a scan's.
  const job = join(dir, 'jobs', 'job-1', 'snapshots', '1', 'Model.STL')
  assert.equal((await call('export_stl', { path: job })).json.file.path, job)
})

test('a returned file or a batch answer is written only in the output folder or a folder a scan was opened from', async () => {
  const elsewhere = await mkdtemp(join(tmpdir(), 'scanruler-elsewhere-'))
  const r = await call('export_stl', { path: join(elsewhere, 'model.stl') })
  assert.equal(r.error, true)
  assert.match(r.text, /outside the folders this server writes into/)
  const folder = await call('export_stl', { path: `${elsewhere}/` })
  assert.match(folder.text, /outside the folders this server writes into/)
  const batch = await call('scanruler_batch', { calls: [{ tool: 'demo_read', arguments: { points: [1] }, to: join(elsewhere, 'read.json') }] })
  assert.match(batch.text, /outside the folders this server writes into/)
  await assert.rejects(readFile(join(elsewhere, 'model.stl')))
  await assert.rejects(readFile(join(elsewhere, 'read.json')))
})

test('a batch answer is not written over a file there unless overwrite is true', async () => {
  const answer = join(dir, 'answers', 'kept.json')
  await mkdir(join(dir, 'answers'), { recursive: true })
  await writeFile(answer, '{"theirs":1}')
  // Refused before anything runs: the change before it is not made and
  // then rolled back.
  const runs = page.runs.length
  const refused = await call('scanruler_batch', { calls: [{ tool: 'demo_change' }, { tool: 'demo_read', arguments: { points: [1] }, to: answer }] })
  assert.match(refused.text, /^invalid_input: calls\[1\]\.to: .*already there .* overwrite: true.*Nothing was run\.$/)
  assert.equal(page.runs.length, runs)
  assert.equal(await readFile(answer, 'utf8'), '{"theirs":1}')
  const replaced = await call('scanruler_batch', { calls: [{ tool: 'demo_read', arguments: { points: [2] }, to: answer, overwrite: true }] })
  assert.equal(replaced.json.results[0].ok, true)
  assert.deepEqual(JSON.parse(await readFile(answer, 'utf8')), { got: [2] })
})
