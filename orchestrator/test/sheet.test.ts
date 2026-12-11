// SPDX-License-Identifier: AGPL-3.0-only
// The measurement sheet: where the scan is cut, and what the agent is given to read.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { buildFeatureGraph } from '../src/core/feature-graph.ts'
import { chooseCuts, directionsOf, sheetText, type Cut, type Outline } from '../src/core/sheet.ts'
import { latestSheet, takeSheet } from '../src/run.ts'
import { readingsFrom, readSheet, type Upstream } from '../src/upstream-adapter/index.ts'
import type { FeatureGraph, JournalEvent } from '../../shared/src/journal.ts'

const graphOf = (name: string) => {
  const r = JSON.parse(readFileSync(new URL(`./data/${name}.readings.json`, import.meta.url), 'utf8'))
  return buildFeatureGraph(readingsFrom(r.scan, r.qa, r.segment))
}
const near = (a: number, b: number, tol: number, what: string) => assert.ok(Math.abs(a - b) <= tol, `${what}: ${a} vs ${b}`)

let ids = 0
/** A flat face; its box is a point on it, all the sheet reads of where along the normal it lies. */
const face = (normal: number[], offset: number, area: number): FeatureGraph['planes'][number] => {
  const p = normal.map((v) => v * offset)
  return { id: `P${++ids}`, normal, offset, area, sigma: 0.01, box: { min: p, max: p } }
}
/** A cylinder round all its turn unless `turn` says less. */
const round = (axis: number[], point: number[], radius: number, length: number, turn = 1): FeatureGraph['cylinders'][number] => ({ id: `C${++ids}`, kind: 'hole', radius, axis, point, from: 0, to: length, sigma: 0.01, area: 2 * Math.PI * radius * length * turn })
const graph = (planes: FeatureGraph['planes'], cylinders: FeatureGraph['cylinders'] = []): FeatureGraph => ({ size: { min: [-50, -50, -50], max: [50, 50, 50] }, noise: 0.01, planes, cylinders, axes: [], extrusions: [], symmetries: [], patterns: [], notes: [] })
const [x, y, z] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]]
const minus = (v: number[]) => v.map((c) => -c)
const both = (n: number[], from: number, to: number, area: number) => [face(minus(n), -from, area), face(n, to, area)]
/** 18° about x: the way a leaning wall rises, and what it faces. */
const [s, c] = [Math.sin(Math.PI / 10), Math.cos(Math.PI / 10)]
const rise = [0, -s, c]
const across = [0, c, s]
const dot = (a: number[], b: number[]) => a.reduce((t, v, i) => t + v * b[i], 0)
const names = (cuts: Cut[]) => cuts.map((k) => k.name)
const T = 0.3
const cutsOf = (g: FeatureGraph, mapped = {}) => chooseCuts(g, directionsOf(g), mapped, T)

test('a square part is cut along the world axes, the one with the most flat area first', () => {
  const d = directionsOf(graph([...both(z, 0, 10, 4000), ...both(x, 0, 40, 800), ...both(y, 0, 100, 500)]))
  assert.equal(d.primary, 'z')
  assert.deepEqual(d.dirs.map((k) => [k.along, k.area]), [['z', 8000], ['x', 1600], ['y', 1000]])
})

test('walls and a hole that lean give two directions more: along the hole, and square to it', () => {
  const d = directionsOf(graph([...both(z, 0, 10, 3000), ...both(across, 0, 4, 1000), ...both(rise, 0, 30, 400)], [round(rise, [0, 0, 0], 8, 10)]))
  const [L, M] = ['L', 'M'].map((k) => d.dirs.find((q) => q.along === k)!)
  near(Math.abs(dot(L.dir, rise)), 1, 1e-6, 'L along the hole')
  near(Math.abs(dot(M.dir, across)), 1, 1e-6, 'M across the walls')
  near(dot(L.dir, M.dir), 0, 1e-9, 'square to each other')
})

test('little flat area off the axes is no direction of its own', () => {
  const d = directionsOf(graph([...both(z, 0, 10, 4600), ...both(across, 0, 4, 400)], [round(rise, [0, 0, 0], 8, 10)]))
  assert.deepEqual(d.dirs.map((k) => k.along), ['z', 'x', 'y'])
})

test('leaning faces with no hole: the largest family of them gives the direction', () => {
  const d = directionsOf(graph([...both(z, 0, 10, 2000), ...both(across, 0, 4, 1000), ...both(rise, 0, 30, 300)]))
  near(Math.abs(dot(d.dirs.find((k) => k.along === 'L')!.dir, across)), 1, 1e-6, 'L')
})

test('several leaning cylinders a little apart are one direction, weighted by their area', () => {
  const lean = (deg: number) => [0, -Math.sin((deg * Math.PI) / 180), Math.cos((deg * Math.PI) / 180)]
  const d = directionsOf(graph([...both(z, 0, 10, 2000), ...both(across, 0, 4, 1000)], [round(lean(17), [0, 0, 0], 8, 10), round(minus(lean(19)), [20, 0, 0], 8, 10)]))
  near(Math.abs(dot(d.dirs.find((k) => k.along === 'L')!.dir, lean(18))), 1, 1e-5, 'half way')
})

test('a ball, with no flat face at all, still has the world axes and no cut', () => {
  const g = graph([])
  assert.deepEqual(directionsOf(g), { primary: 'z', dirs: [{ along: 'z', dir: z, area: 0 }, { along: 'x', dir: x, area: 0 }, { along: 'y', dir: y, area: 0 }] })
  assert.deepEqual(cutsOf(g), [])
})

test('plate with a hole: one cut through the hole, one in the thickness', () => {
  const cuts = cutsOf(graphOf('plate-hole'))
  assert.deepEqual(cuts.find((k) => k.along === 'z'), { name: 'Z4', along: 'z', offset: 4, why: 'material' })
  assert.deepEqual(cuts[0], { name: 'X30', along: 'x', offset: 30, why: 'axis' })
})

test('the material of a tray’s floor is cut before the room above it', () => {
  const g = graph([face(minus(z), 0, 1000), face(z, 3, 900), face(z, 20, 100)])
  assert.deepEqual(cutsOf(g).map((k) => [k.name, k.why]), [['Z1.5', 'material'], ['Z11.5', 'gap']])
})

test('faces closer than two tolerances are not cut between', () => {
  assert.deepEqual(cutsOf(graph(both(z, 0, 0.5, 100))), [])
})

test('at most five cuts along the main direction, fourteen in all, those through an axis kept', () => {
  const many = (n: number[], k: number, area: number) => Array.from({ length: k }, (_, i) => face(i % 2 ? n : minus(n), (i % 2 ? 1 : -1) * i * 5, area))
  const g = graph([...many(z, 12, 500), ...many(x, 12, 40), ...many(y, 12, 50), ...many(rise, 12, 200), ...many(across, 12, 200)], [round(z, [3, 4, 0], 5, 10), round(z, [13, 14, 0], 4, 10), round(x, [0, 23, 24], 3, 10)])
  const cuts = cutsOf(g)
  assert.equal(cuts.filter((k) => k.along === 'z').length, 5)
  assert.equal(cuts.length, 14, names(cuts).join(' '))
  assert.equal(cuts.filter((k) => k.why === 'axis').length, 3)
  assert.deepEqual(cuts.map((k) => k.why), [...cuts.map((k) => k.why)].sort((a, b) => ['axis', 'material', 'gap'].indexOf(a) - ['axis', 'material', 'gap'].indexOf(b)), 'in order of use')
  assert.equal(new Set(names(cuts)).size, cuts.length)
  assert.equal(cuts.some((k) => k.along === 'x' && k.why !== 'axis'), false, 'the direction with the least flat area gives way first')
})

test('a level only the height map saw is cut to; one that repeats a face is not a second', () => {
  const g = graph(both(z, 0, 10, 1000))
  assert.deepEqual(names(cutsOf(g, { z: [{ at: 10.4, facing: 1 }] })), ['Z5'])
  assert.deepEqual(names(cutsOf(g, { z: [{ at: 30, facing: 1 }] })), ['Z5', 'Z20'])
})

test('ribs seen only by their tops are cut half way down to the base under them', () => {
  const g = graph([...both(z, 0, 5, 3000), ...both(across, 10, 14, 1000)], [round(rise, [0, 0, 0], 8, 10)])
  const L = directionsOf(g).dirs.find((k) => k.along === 'L')!.dir
  const up = L[2] > 0 ? 1 : -1
  // A rib's top 20 above the base's upper face, along the way it rises.
  const place = [0, -20 * s, 5 + 20 * c]
  const cut = cutsOf(g, { L: [{ at: dot(place, L), facing: up, place }] }).find((k) => k.along === 'L')
  assert.equal(cut?.why, 'material')
  near(cut!.offset, dot([0, -10 * s, 5 + 10 * c], L), 0.06, 'half way')
})

test('a turned part, all round and no flat face, is cut through its axis', () => {
  const [cut, ...rest] = cutsOf(graph([], [round(z, [7, -16, 0], 30, 10)]))
  assert.deepEqual(rest, [])
  assert.deepEqual(cut, { name: 'X7', along: 'x', offset: 7, why: 'axis' })
})

test('a wide corner arc is not taken for a hole, however large', () => {
  const g = graph([], [round(z, [40, 40, 0], 32, 34, 0.105), round(z, [0, 0, 0], 8.2, 10, 0.21)])
  assert.deepEqual(names(cutsOf(g)), ['X0'])
})

test('a hole that leans is cut along a plane that holds its axis; names carry a minus and one decimal', () => {
  const g = graph([...both(z, 0, 5, 2000), ...both(across, 10, 14, 1000)], [round(rise, [-16, 0, 0], 8, 10)])
  const cuts = cutsOf(g)
  assert.equal(cuts[0].name, 'X-16')
  assert.ok(names(cuts).includes('Z2.5'), names(cuts).join(' '))
  // The direction's sign is the sheet's to choose.
  assert.ok(names(cuts).some((n) => n === 'M12' || n === 'M-12'), names(cuts).join(' '))
})

// ---- The text --------------------------------------------------------------------

const outline = (name: string, n = 1): Outline => ({
  cut: { name, along: 'z', offset: Number(name.slice(1)), why: 'material' }, normal: z, u: x, v: y,
  chains: Array.from({ length: n }, () => ({ closed: true, pieces: [{ kind: 'line', a: [0, 0], b: [10, 0] }, { kind: 'arc', a: [10, 0], b: [0, 10], center: [5, 5], radius: 5 }] })),
})
const empty = { outlines: [], levels: [], draft: null, failed: [] }

test('an outline reads as its plane, its axes and its lines and arcs, two decimals', () => {
  const t = sheetText({ ...empty, outlines: [outline('Z2.5')], failed: ['X7'], levels: [{ along: 'z', from: '+', at: 12.311, sigma: 0.15, area: 1553.2, place: [-33.5, 19.4, 12.3], box: { min: [-88, -23], max: [15, 67] } }], draft: { pull: rise, walls: [{ deg: 0.661, sigma: 0.016, facing: [0, 0.95, 0.31], at: [-31, 43, 23], area: 587 }] } })
  assert.match(t, /Z2\.5: plane z = 2\.5, u \(1, 0, 0\), v \(0, 1, 0\)/)
  assert.match(t, /closed: line \(0\.00, 0\.00\) \(10\.00, 0\.00\); arc c \(5\.00, 5\.00\) r 5\.00 \(10\.00, 0\.00\) \(0\.00, 10\.00\)/)
  assert.match(t, /Not read: X7/)
  assert.match(t, /12\.31/)
  assert.match(t, /0\.66°/)
})

test('a sheet too long leaves out whole outlines, the last chosen first, and names them', () => {
  const t = sheetText({ ...empty, outlines: [outline('Z1', 4), outline('Z2', 4), outline('Z3', 40)] }, 2500)
  assert.ok(t.length <= 2500, String(t.length))
  assert.equal(t.match(/closed: /g)?.length, 8, 'the two kept are whole')
  assert.match(t, /Z3: plane z = 3.*open, not listed here/)
})

test('nothing read is no sheet', () => {
  assert.equal(sheetText(empty), '')
  assert.equal(sheetText({ ...empty, failed: ['Z1'] }), '')
})

// ---- Read through the app --------------------------------------------------------

type Call = { tool: string; args: any }
const fitOf = (extra: object = {}) => ({
  plane: { origin: [0, 0, 4], normal: z, basisU: x, basisV: y },
  sketch: { add: [0, 0] },
  chains: [{ index: 0, closed: true, pieces: [{ id: 1, kind: 'line', world: { a: [1, 2, 4], b: [3, 2, 4] } }, { id: 2, kind: 'arc', radius: 5, world: { center: [8, 2, 4], a: [3, 2, 4], b: [8, 7, 4] } }] }],
  ...extra,
})
/** An app that answers every reading of the sheet; `also` answers first where it has something to say. */
function app(also: (c: Call) => unknown = () => undefined) {
  const calls: Call[] = []
  const call = async (tool: string, args: any = {}) => {
    calls.push({ tool, args })
    const own = await also({ tool, args })
    if (own !== undefined) return own
    if (tool === 'element_construct') return { element: { id: 9, fit: { normal: [args.params.nx, args.params.ny, args.params.nz] } } }
    if (tool === 'scan_heightmap') return { levels: [] }
    if (tool === 'section_cut') return { section: { id: 1 } }
    if (tool === 'reverse_section_fit') return fitOf()
    if (tool === 'scan_draft') return { patches: [{ draftDeg: 1.07, sigmaDeg: 0.02, facing: x, centroid: [1, 2, 3], area: 200 }] }
    throw new Error(`no ${tool}`)
  }
  const made = (tool: string) => calls.filter((k) => k.tool === tool).map((k) => k.args)
  return { up: { call } as unknown as Upstream, calls, made }
}
const refuse = () => Promise.reject(new Error('refused'))
const leaning = () => graph([...both(z, 0, 10, 3000), ...both(across, 0, 4, 1000), ...both(rise, 0, 30, 400)], [round(rise, [0, 0, 0], 8, 10)])

test('each section is cut under its name and fitted; its points are the sketch’s own', async () => {
  const a = app()
  const r = await readSheet(a.up, graphOf('plate-hole'), T)
  assert.ok(a.made('section_cut').some((k) => k.across === 'XY' && k.offset === 4 && k.name === 'Z4'), JSON.stringify(a.made('section_cut')))
  assert.ok(a.made('section_cut').some((k) => k.across === 'YZ' && k.offset === 30 && k.name === 'X30'))
  assert.ok(a.made('reverse_section_fit').some((k) => k.section === 'Z4' && k.maxChains === 40 && k.candidates === false))
  assert.match(r.text, /line \(1\.00, 2\.00\) \(3\.00, 2\.00\); arc c \(8\.00, 2\.00\) r 5\.00/)
  assert.match(r.text, /1\.07°/)
  assert.deepEqual(r.failed, [])
  assert.equal(r.sections, a.made('section_cut').length)
})

test('a sketch that turns the section’s axes is read in its own', async () => {
  const a = app((k) => (k.tool === 'reverse_section_fit' ? fitOf({ sketch: { origin: [0, 0, 4], basisU: y, basisV: minus(x) } }) : undefined))
  const r = await readSheet(a.up, graphOf('plate-hole'), T)
  assert.match(r.text, /line \(2\.00, -1\.00\) \(2\.00, -3\.00\)/)
})

test('a leaning direction is cut off a plane of its own, on the side the app put it', async () => {
  const a = app()
  await readSheet(a.up, leaning(), T)
  const plane = a.made('element_construct')[0]
  assert.deepEqual([plane.kind, plane.method, plane.name], ['plane', 'plane-coords', 'Sheet L'])
  const offsets = (b: typeof a) => b.made('section_cut').filter((k) => k.across === 'Sheet L').map((k) => k.offset)
  assert.ok(offsets(a).length > 0)
  const flipped = app((k) => (k.tool === 'element_construct' ? { element: { id: 9, fit: { normal: [-k.args.params.nx, -k.args.params.ny, -k.args.params.nz] } } } : undefined))
  await readSheet(flipped.up, leaning(), T)
  assert.deepEqual(offsets(flipped), offsets(a).map((o) => -o))
})

test('no plane for a leaning direction: no cut along it, the rest is read', async () => {
  const a = app((k) => (k.tool === 'element_construct' ? refuse() : undefined))
  const r = await readSheet(a.up, leaning(), T)
  assert.equal(a.made('section_cut').some((k) => String(k.across).startsWith('Sheet')), false)
  assert.ok(r.sections > 0)
})

test('tiers are read from both sides, at their place along the direction', async () => {
  // Seen from below along z, then along a leaning direction, whose heights run along the normal looked against.
  const a = app((k) => {
    if (k.tool !== 'scan_heightmap') return undefined
    const tier = (height: number, normal = z) => ({ height, sigma: 0.02, area: 300, box: { min: [0, 0], max: [1, 1] }, plane: { origin: [5, 6, height], normal } })
    if (k.args.axis) return { levels: [tier(k.args.axis === '-z' ? 25 : 2)] }
    return { plane: { normal: k.args.plane.normal }, levels: [tier(12, k.args.plane.normal)] }
  })
  const r = await readSheet(a.up, leaning(), T)
  assert.match(r.text, /z from \+: 25\.00/)
  assert.match(r.text, /z from -: 2\.00/)
  assert.match(r.text, /L from \+: 12\.00/)
  assert.match(r.text, /L from -: -12\.00/)
})

test('a tier that leans off the direction is no level of it: not listed, not cut to', async () => {
  // A height map takes slopes up to 10° for flat: on a real cap, the base seen along the ribs read as five tiers.
  const a = app((k) => (k.tool === 'scan_heightmap' && k.args.axis === '-z' ? { levels: [{ height: 40, sigma: 0.1, area: 300, plane: { origin: [5, 6, 40], normal: [0, 0.155, 0.988] } }] } : undefined))
  const r = await readSheet(a.up, graphOf('plate-hole'), T)
  assert.doesNotMatch(r.text, /40\.00/)
  assert.deepEqual(a.made('section_cut').filter((k) => k.across === 'XY').map((k) => k.name), ['Z4'])
})

test('a speck of a tier is not one: under half a hundredth of the flat area it places no cut', async () => {
  const a = app((k) => (k.tool === 'scan_heightmap' && k.args.axis === '-z' ? { levels: [{ height: 40, sigma: 0.1, area: 5, plane: { origin: [5, 6, 40], normal: z } }] } : undefined))
  await readSheet(a.up, graphOf('plate-hole'), T)
  assert.deepEqual(a.made('section_cut').filter((k) => k.across === 'XY').map((k) => k.name), ['Z4'])
})

test('one section refused: it is named, the others are read', async () => {
  const a = app((k) => (k.tool === 'reverse_section_fit' && k.args.section === 'Z4' ? refuse() : undefined))
  const r = await readSheet(a.up, graphOf('plate-hole'), T)
  assert.deepEqual(r.failed, ['Z4'])
  assert.match(r.text, /Not read: Z4/)
  assert.match(r.text, /X30: plane/)
})

test('an app that refuses everything, answers nonsense or hangs leaves no sheet and fails nothing', async () => {
  assert.equal((await readSheet(app(refuse).up, leaning(), T)).text, '')
  assert.equal((await readSheet(app(() => ({})).up, leaning(), T)).text, '')
  assert.equal((await readSheet(app().up, leaning(), T, 0)).text, '')
  const started = Date.now()
  assert.equal((await readSheet(app(() => new Promise(() => {})).up, leaning(), T, 50)).text, '')
  assert.ok(Date.now() - started < 2000, 'given up on when the time is out')
})

test('levels and draft with no section are no sheet: the study must still cut its own', async () => {
  const tiers = (k: Call) => (k.tool === 'scan_heightmap' ? { levels: [{ height: 25, sigma: 0.1, area: 9000, plane: { origin: [5, 6, 25], normal: z } }] } : undefined)
  const r = await readSheet(app((k) => (k.tool === 'reverse_section_fit' ? refuse() : tiers(k))).up, graphOf('plate-hole'), T)
  assert.deepEqual([r.text, r.sections], ['', 0])
  assert.equal((await readSheet(app(tiers).up, graph([]), T)).text, '', 'a freeform part, nowhere to cut')
})

test('a section says which of its outlines are missing', async () => {
  const a = app((k) => (k.tool === 'reverse_section_fit' ? fitOf({ leftOut: { maxChains: 4 }, chains: [...fitOf().chains, { index: 1, closed: true, points: 9, error: 'no fit' }] }) : undefined))
  const r = await readSheet(a.up, graphOf('plate-hole'), T)
  assert.match(r.text, /Z4: plane.*INCOMPLETE: 4 shorter outlines not listed, 1 not fitted/)
  assert.doesNotMatch((await readSheet(app().up, graphOf('plate-hole'), T)).text, /INCOMPLETE/)
})

test('an arc says how far and which way it turns, in the sketch’s own axes', async () => {
  const arc = (extra: object) => fitOf({ chains: [{ closed: true, pieces: [{ kind: 'arc', radius: 5, sweepDeg: 270, world: { center: [0, 0, 4], a: [5, 0, 4], b: [0, -5, 4] } }] }], ...extra })
  const read = async (extra: object) => (await readSheet(app((k) => (k.tool === 'reverse_section_fit' ? arc(extra) : undefined)).up, graphOf('plate-hole'), T)).text
  assert.match(await read({}), /arc c \(0\.00, 0\.00\) r 5\.00 \(5\.00, 0\.00\) \(0\.00, -5\.00\) sweep 270\.0°/)
  // A sketch that looks at the plane from its other side sees it turn the other way.
  assert.match(await read({ sketch: { origin: [0, 0, 4], basisU: y, basisV: x } }), /sweep -270\.0°/)
})

const pose = { r: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [0, 0, 0] }
const box = { min: [0, 0, 0] as [number, number, number], max: [60, 40, 8] as [number, number, number] }
/** The step between the alignment and the study, on an app and with what it did to the project and the tab. */
const take = async (a: ReturnType<typeof app>, saves = true) => {
  const did: string[] = []
  const r = await takeSheet({ up: a.up, graph: graphOf('plate-hole'), pose, bounds: box, tolerance: T, budgetMs: 50, aliveMs: 50, save: async () => (did.push('save'), saves), reopen: async () => void did.push('reopen') })
  return { ...r, did }
}

test('the sheet is kept once the project is saved with its sections', async () => {
  const r = await take(app((k) => (k.tool === 'session_state' ? { scan: {} } : undefined)))
  assert.match(r.sheet ?? '', /Z4: plane/)
  assert.deepEqual(r.did, ['save'])
  const unsaved = await take(app((k) => (k.tool === 'session_state' ? { scan: {} } : undefined)), false)
  assert.equal(unsaved.sheet, null, 'a restart would lose the sections it says are open')
})

test('a tab lost or hung during the sheet is opened again at once, and its sheet dropped', async () => {
  for (const lost of [refuse, () => new Promise(() => {})]) {
    let cuts = 0
    const started = Date.now()
    const r = await take(app((k) => (k.tool === 'session_state' || (k.tool === 'section_cut' && ++cuts > 1) ? lost() : undefined)))
    assert.deepEqual([r.sheet, r.did], [null, ['reopen']])
    assert.ok(Date.now() - started < 2000, 'not the ten minutes a call may take')
  }
})

test('a tab that will not open again does not end the job here: the proxy tries once more at the next call', async () => {
  const a = app(refuse)
  const r = await takeSheet({ up: a.up, graph: graphOf('plate-hole'), pose, bounds: box, tolerance: T, aliveMs: 50, save: async () => true, reopen: () => Promise.reject(new Error('no tab')) })
  assert.equal(r.sheet, null)
  assert.match(r.message, /no tab/)
})

test('no sheet to be had: the tab is left alone and nothing is saved', async () => {
  const r = await take(app((k) => (k.tool === 'session_state' ? { scan: {} } : refuse())))
  assert.deepEqual([r.sheet, r.did], [null, []])
  assert.match(r.message, /no measurement sheet/)
})

test('the sheet a session is given is of this analysis and in the frame the scan stands in', () => {
  const ev = (type: string, data: object = {}) => ({ seq: 0, ts: 't', type, data }) as JournalEvent
  const made = (sheet: string, p: object | undefined = pose) => ev('sheet.created', { sheet, ms: 1, ...(p ? { pose: p } : {}) })
  assert.equal(latestSheet([ev('analysis.created'), made('OLD'), ev('analysis.created')], pose), null)
  const two = [ev('analysis.created'), made('OLD'), ev('analysis.created'), made('NEW')]
  assert.equal(latestSheet(two, pose), 'NEW')
  assert.equal(latestSheet(two, { ...pose, t: [0.0001, 0, 0] }), 'NEW', 'rounding')
  // A correction on an earlier run's result, or a recovery that aligned the scan again.
  assert.equal(latestSheet(two, { ...pose, t: [5, 0, 0] }), null)
  assert.equal(latestSheet(two, { ...pose, r: [0, -1, 0, 1, 0, 0, 0, 0, 1] }), null)
  assert.equal(latestSheet([ev('analysis.created'), ev('sheet.created', { sheet: 'X', ms: 1 })], pose), null, 'no frame said')
  assert.equal(latestSheet([], pose), null)
})
