<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# Scan regions Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Analyze types every curved surface of the scan (cylinder, cone, sphere, torus, freeform), hands the types to the planner and the agent, and the pilot colours the scan by region.

**Architecture:** The adapter's `readScan` asks upstream to fit cone, sphere and torus on each curved run upstream did not already name, and a pure rule picks the kind. Analyze writes `jobs/<id>/regions.json` and adds the new kinds to the feature graph. A mesh-worker task makes `regions.bin` (one region id per scan vertex) when the pilot first asks; the pilot adds "Regions" as a third scan colouring.

**Tech Stack:** Node 22 running `.ts` directly, `node:test`, React 19 + Three.js (pilot). No new dependency.

**Spec:** `docs-pilot/specs/2026-12-04-scan-regions-design.md`

## Global Constraints

- No file outside `orchestrator/`, `pilot/`, `shared/`, `docs-pilot/` changes.
- Upstream tool names appear only in `orchestrator/src/upstream-adapter/`; each tool used is in `contract.ts`.
- No new dependency in any package.
- A typing failure of any kind never fails or stalls a job: the run is freeform and the job goes on.
- Criteria, validation and the verdict are untouched.
- `planes`, `cylinders`, `axes`, `patterns`, `symmetries` of the feature graph come out exactly as before for every scan.
- Older journals and jobs have no regions: every reader treats the new fields and files as optional.
- New files start with `// SPDX-License-Identifier: AGPL-3.0-only`. Pilot strings in `pilot/src/locale.ts`. Commit subjects `Eitri: …` / `Pilot: …`.
- The fit band is `max(3 × noise, 0.05)` mm; a fit's radius (a torus's major radius) must be under the part's diagonal; "within a tenth" means sigma ≤ 1.1 × the lowest sigma that holds; simplest first is sphere, cone, torus.

## Review Focus

1. A job made before this change (no `regions.json`): the pilot does not offer the Regions colouring, `GET …/regions.bin` answers 404, nothing throws. → Task 4 and Task 5 tests.
2. The typing's elements left in the session when `history_restore` is refused: the agent would find stray elements in its project. Expected: each element made is removed by `element_remove` instead, and the job goes on. → Task 2 test.
3. An upstream without `element_fit_marked`, or one that throws on every fit (the mock upstream of `regress`, a contract break): every untyped run is freeform, Analyze finishes `ok`. → Task 2 test.
4. A scan with many curved runs (a knurled or organic part): typing would take minutes. Expected: only the 30 largest runs by area are fitted, the rest are freeform. → Task 2 test.
5. A noisy scan where `noise` is null: the band falls back to 0.05 mm, no NaN reaches `regions.json`. → Task 1 test.

---

### Task 1: The region type and the rule that picks a kind

**Files:**
- Modify: `shared/src/journal.ts` (beside `FeatureGraph`)
- Create: `orchestrator/src/core/regions.ts`
- Test: `orchestrator/test/regions.test.ts`

**Interfaces:**
- Produces, in `shared/src/journal.ts`:

```ts
export type RegionType = 'plane' | 'cylinder' | 'cone' | 'sphere' | 'torus' | 'freeform'
export interface ScanRegion {
  id: number                       // 1…, its value in regions.bin
  type: RegionType
  sigma: number
  area: number
  box: { min: number[]; max: number[] }
  from: number[]                   // upstream's region ids
  point?: number[]                 // plane: a point on it; cylinder, cone, torus: a point on the axis (cone: the apex; torus: the centre); sphere: the centre
  axis?: number[]                  // plane: its normal; cylinder, cone, torus: the axis
  radius?: number                  // cylinder, sphere; torus: major
  minor?: number                   // torus
  halfAngleDeg?: number            // cone
  along?: number[]                 // freeform: the direction upstream says to extrude along
}
```

- Produces, in `orchestrator/src/core/regions.ts`:

```ts
export type Fit = { kind: 'sphere' | 'cone' | 'torus'; sigma: number; radius: number } & Pick<ScanRegion, 'point' | 'axis' | 'minor' | 'halfAngleDeg'>
export const fitBand = (noise: number | null) => Math.max(3 * (noise ?? 0), 0.05)
/** The fit to keep, or null: freeform. */
export function chooseKind(fits: Fit[], band: number, diagonal: number): Fit | null
```

- [ ] **Step 1: Write the failing tests** in `orchestrator/test/regions.test.ts`

```ts
const f = (kind: Fit['kind'], sigma: number, radius = 10): Fit => ({ kind, sigma, radius })
test('the simplest fit within a tenth of the lowest is kept', () => {
  assert.equal(chooseKind([f('torus', 0.030), f('cone', 0.032), f('sphere', 0.2)], 0.05, 100)?.kind, 'cone')
  assert.equal(chooseKind([f('torus', 0.030), f('sphere', 0.033)], 0.05, 100)?.kind, 'sphere')
  assert.equal(chooseKind([f('torus', 0.030), f('cone', 0.034)], 0.05, 100)?.kind, 'torus')
})
test('no fit within the band, or none at all: freeform', () => {
  assert.equal(chooseKind([f('sphere', 0.06), f('cone', 0.2)], 0.05, 100), null)
  assert.equal(chooseKind([], 0.05, 100), null)
})
test('a radius past the part is no fit: a shallow patch is not a huge sphere', () => {
  assert.equal(chooseKind([f('sphere', 0.01, 400)], 0.05, 100), null)
  assert.equal(chooseKind([f('sphere', 0.01, 400), f('torus', 0.04, 30)], 0.05, 100)?.kind, 'torus')
})
test('the band without a noise reading is the floor', () => {
  assert.equal(fitBand(null), 0.05)
  assert.equal(fitBand(0.04), 0.12)
  assert.equal(chooseKind([f('sphere', NaN)], fitBand(null), 100), null)
})
```

- [ ] **Step 2:** Run `node --test orchestrator/test/regions.test.ts`. Expected: FAIL, module not found.
- [ ] **Step 3:** Add the types to `shared/src/journal.ts` and implement `fitBand` and `chooseKind`. A fit holds when `sigma <= band && radius < diagonal` (NaN holds nothing).
- [ ] **Step 4:** Run the test file. Expected: 4 pass. `(cd orchestrator && npm run typecheck)`: clean.
- [ ] **Step 5:** Commit `Eitri: a scan region's type, and the rule that picks a cone, a sphere or a torus for a curved surface`.

### Task 2: Typing the curved runs in the adapter

**Files:**
- Modify: `orchestrator/src/upstream-adapter/index.ts` (`readingsFrom`, `readScan`, around lines 469–485)
- Modify: `orchestrator/src/upstream-adapter/contract.ts`
- Modify: `orchestrator/src/core/feature-graph.ts` (`CurvedRun` only)
- Modify: `orchestrator/src/run.ts:234` (`ANALYZE_CACHE_VERSION` 2 → 3)
- Modify: `docs-pilot/UPSTREAM-TOOLS.md` (the tools now used)
- Test: `orchestrator/test/regions.test.ts`

**Interfaces:**
- Consumes: `Fit`, `chooseKind`, `fitBand` (Task 1).
- Produces: `CurvedRun` gains `along?: number[]` and `fit?: Fit` (`core/feature-graph.ts`); `ScanReadings` is otherwise unchanged, so it stays what `cachedReadings` stores.
- Produces: `export const TYPED_RUNS_MAX = 30` and `export async function typeRuns(up: Upstream, readings: ScanReadings): Promise<void>` in the adapter (fills `fit` in place; `readScan` calls it after `readingsFrom`).

- [ ] **Step 1: Read the real answers first.** With `npm run dev` and a scan that has a cone or a sphere open (`fixtures/synthetic/` has turned parts; else build one with `orchestrator/src/fixtures.ts` `revolve`), call through the MCP server: `scan_segment { limit: 200 }`, `history_checkpoint`, `scan_segment { mark: [ids of one run] }`, `element_fit_marked { kind: 'cone', marked: true }` (then sphere, torus), `history_restore`. Write down, in `docs-pilot/UPSTREAM-TOOLS.md`, the answer paths for: the element's id, its fit sigma, and per kind the centre/apex, axis, radius, minor radius and half-angle; and the run's `along` shape. These paths are what `typeRuns` reads and what `contract.ts` checks. If a path the plan needs is not answered (no sigma, say), stop and report: the spec's approach B rests on it.

- [ ] **Step 2: Write the failing tests**, with a fake `Upstream` whose `call(tool, args)` is a function the test supplies and that records the calls:

```ts
test('a run upstream names a cylinder, or gives along for, is not fitted', …)
  // runs: [{ regions: [1,2], area: 50, cylinder: {…} }, { regions: [3,4], area: 40, along: [0,0,1] }]
  // after typeRuns: no 'element_fit_marked' call recorded; neither run has fit
test('any other run takes the kind the rule picks, and the session is put back', …)
  // fake answers cone sigma 0.02, sphere 0.3, torus 0.021 → run.fit.kind === 'cone'
  // calls in order per run: history_checkpoint, scan_segment{mark:[5,6]}, element_fit_marked ×3, history_restore
test('a fit that throws is no fit; all throwing: the run stays untyped and typeRuns resolves', …)
test('a refused history_restore removes the elements made instead', …)
  // history_restore rejects → one element_remove per element id answered; typeRuns resolves
test('only the 30 largest runs are fitted', …)
  // 35 untyped runs → element_fit_marked called for 30 runs, the 5 smallest by area have no fit
test('readingsFrom keeps along', …)
  // readingsFrom(scan, qa, { regions: [], curvedRuns: [{ regions: [1], area: 2, along: { dir: [0,0,1] } }] }).curvedRuns[0].along deepEquals [0,0,1]
```

(Use the `along` shape found in Step 1 in the last test.)

- [ ] **Step 3:** Run the test file. Expected: the six new tests FAIL.
- [ ] **Step 4:** Implement. `readingsFrom` keeps `along`. `typeRuns`: runs without `cylinder` and without `along`, largest area first, at most `TYPED_RUNS_MAX`; per run one checkpoint, mark, three fits each in its own try/catch, restore (on refusal `element_remove` each id made, in its own try/catch); `run.fit = chooseKind(fits, fitBand(readings.noise), diagonal of readings.bounds) ?? undefined`. The whole of `typeRuns` is wrapped so that nothing it throws leaves `readScan`. Bump `ANALYZE_CACHE_VERSION` to 3.
- [ ] **Step 5:** `contract.ts`: add `element_fit_marked`, `history_checkpoint`, `history_restore`, `element_remove` with the arguments used, and an `expect('answer element_fit_marked', …)` on the paths from Step 1, following the `scan_segment` entry at line 105.
- [ ] **Step 6:** Run `node --test orchestrator/test/regions.test.ts` (all pass), `(cd orchestrator && npm run typecheck)`.
- [ ] **Step 7:** Commit `Eitri: Analyze asks upstream for a cone, a sphere or a torus on each curved surface it left unnamed`.

### Task 3: The regions of a job, and the graph the planner reads

**Files:**
- Modify: `orchestrator/src/core/regions.ts`
- Modify: `shared/src/journal.ts` (`FeatureGraph`, `EventMap['analysis.created']`)
- Modify: `orchestrator/src/core/feature-graph.ts` (`buildFeatureGraph`)
- Modify: `orchestrator/src/run.ts:395-404` (Analyze)
- Modify: the planner's system prompt (`PLANNER_SYSTEM_PROMPT`, find with grep) and `orchestrator/src/upstream-adapter/agent-guide.md` (the `scan_segment` line, 42)
- Test: `orchestrator/test/regions.test.ts`, and the existing feature-graph tests

**Interfaces:**
- Consumes: `ScanRegion`, `Fit`, `CurvedRun.fit`, `CurvedRun.along`.
- Produces: `export function regionsOf(readings: ScanReadings): ScanRegion[]` in `core/regions.ts`.
- Produces: `FeatureGraph` gains optional `cones`, `spheres`, `tori`, `freeforms`:

```ts
cones?: { id: string; apex: number[]; axis: number[]; halfAngleDeg: number; sigma: number; area: number }[]      // K1…
spheres?: { id: string; center: number[]; radius: number; sigma: number; area: number }[]                       // S1…
tori?: { id: string; center: number[]; axis: number[]; radius: number; minor: number; sigma: number; area: number }[]  // T1…
freeforms?: { id: string; box: { min: number[]; max: number[] }; area: number; along?: number[] }[]             // F1…
```

- Produces: `'analysis.created'` gains `regions?: number` (how many were written to `regions.json`).
- Produces: the file `jobs/<jobId>/regions.json`, a `ScanRegion[]`.

- [ ] **Step 1: Write the failing tests**

```ts
test('regions: each flat region outside a run is a plane, each run one region of its type', …)
  // readings: regions 1 (flat), 2,3 (curved, in a run with cylinder), 4,5 (run with fit cone), 6,7 (run with along), 8 (run, nothing)
  // regionsOf → types ['plane','cylinder','cone','freeform','freeform'], ids 1…5, from [[1],[2,3],[4,5],[6,7],[8]]
  // the cone carries point, axis, halfAngleDeg; the third freeform… the first freeform carries along; a run's box is the union of its regions' boxes
test('the graph names cones, spheres, tori and freeforms and leaves planes and cylinders as they were', …)
  // buildFeatureGraph(readings with fits) → cones.length 1 with id 'K1'; freeforms[0].along set
  // planes and cylinders deepEqual those of buildFeatureGraph(the same readings with fit and along removed)
test('readings without typed runs give a graph without the new fields', …)   // older cache, mock upstream
```

- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement `regionsOf` (a cylinder's `point`: use the axis point `feature-graph.ts` already derives for its `cylinders`, exporting that helper; if it cannot be taken out without changing the graph, leave `point` undefined) and the four graph fields, omitted when empty.
- [ ] **Step 4:** In Analyze, after `buildFeatureGraph`: write `regions.json` beside the journal (temp name then rename, as `cachedReadings` does), inside a try/catch that only logs; `analysis.created` carries `regions: n` when written; add `cones`, `spheres`, `tori`, `freeforms` counts to the `stage.finished` info when non-zero.
- [ ] **Step 5:** One sentence in the planner prompt: what `cones`, `spheres`, `tori` and `freeforms` are, and that a freeform with `along` is an extruded profile. In `agent-guide.md` line 42, append that the graph already names the cones, spheres and tori among the `curvedRuns`.
- [ ] **Step 6:** Run `(cd orchestrator && npm test && npm run typecheck)`: all pass, including the untouched feature-graph tests. `npm --prefix orchestrator run regress`: green.
- [ ] **Step 7:** Commit `Eitri: the feature graph names cones, spheres, tori and freeform surfaces, and each job keeps its regions`.

### Task 4: Which region each scan vertex belongs to, served to the pilot

**Files:**
- Modify: `orchestrator/src/core/regions.ts`
- Modify: `orchestrator/src/mesh-worker.ts` (`MeshTask`, `inputsOf`), `orchestrator/src/deviation-worker.ts`
- Modify: `orchestrator/src/pilot-server.ts` (beside `scan.bin`, line 568)
- Test: `orchestrator/test/regions.test.ts`, `orchestrator/test/pilot-server.test.ts`

**Interfaces:**
- Consumes: `ScanRegion`, `fitBand`, `IndexedMesh` (`mesh.ts`: `positions`, `index`).
- Produces: `export function membership(positions: Float32Array, index: Uint32Array, regions: ScanRegion[], band: number, maxDeg = 15): Uint16Array` in `core/regions.ts`.
- Produces: `MeshTask` gains `{ kind: 'regions'; scanMeshPath: string; regionsPath: string; band: number }`; the file is the raw `Uint16Array` bytes.
- Produces: `GET /api/jobs/<id>/regions.json` and `GET /api/jobs/<id>/regions.bin`; 404 `{"error":"no regions"}` when the job has no `regions.json`.

- [ ] **Step 1: Write the failing tests**

```ts
test('each vertex goes to the surface it lies on; the round between two faces to none', …)
  // Built in the test: a plane z=0 patch (grid), a sphere cap R10 centred [30,0,0], a cone patch, each as a small indexed mesh merged into one;
  // plus a few vertices 1 mm off every surface. regions: one per surface with exact point/axis/radius/halfAngleDeg and boxes round each.
  // membership(…, 0.05) → every vertex of a patch has that region's id; the off-surface vertices 0.
test('a vertex on a surface but outside its box, or facing the other way, is not taken', …)
  // a second plane patch at z=0 outside region 1's box → 0; a patch on the plane with flipped winding → 0
test('a freeform takes what is left in its box', …)
  // a wavy patch inside a freeform's box → its id; plane vertices inside that same box keep the plane's id
```

and in `pilot-server.test.ts`:

```ts
test('a job without regions answers 404 for both files; with regions.json, the json and one Uint16 per scan vertex', …)
```

- [ ] **Step 2:** Run both files. Expected: the new tests FAIL.
- [ ] **Step 3:** Implement `membership`: vertex normals from the triangles; per vertex, among regions whose box (grown by `band`) holds it, the one with the smallest distance to its surface, taken when the distance ≤ `band` and the vertex normal is within `maxDeg` of the surface's normal there (either sign for a cylinder, cone, sphere or torus: a hole and a boss both count; same sign for a plane). Then freeforms and regions without `point`: the untaken vertices in their box. More than 65 535 regions cannot happen (upstream lists 200).
- [ ] **Step 4:** Add the `regions` task to the worker and `inputsOf`; in `pilot-server.ts`, `regions.bin` is `made(join(dir, 'regions.bin'), { kind: 'regions', scanMeshPath: await scanMesh(dir), regionsPath, band })` with `band = fitBand(noise of the job's last analysis.created graph)`, sent `no-cache`; `regions.json` is the file as written.
- [ ] **Step 5:** Run `(cd orchestrator && npm test && npm run typecheck)`. Expected: all pass.
- [ ] **Step 6:** Commit `Eitri: the pilot server tells which region each vertex of the scan belongs to`.

### Task 5: The pilot colours the scan by region

**Files:**
- Modify: `pilot/src/ViewerPanels.tsx:282-302` (`ScanColor`, `COLORINGS`, `ColorMenu`)
- Modify: `pilot/src/scene.ts` (beside `thicknessColor`), `pilot/src/Viewer.tsx` (lines 221–234 and the colouring effect at 705–722)
- Modify: `pilot/src/locale.ts`, `pilot/src/styles.css` only if the hover line needs a rule
- Test: `pilot/src/scene.test.ts`, the test file that covers `ColorMenu` (grep `ColorMenu` in `pilot/src/*.test.ts`; create `pilot/src/ViewerPanels.test.ts` with `testRender.ts` if none)

**Interfaces:**
- Consumes: `GET …/regions.json` (`ScanRegion[]`), `GET …/regions.bin` (Uint16 per vertex of `scan.bin`), `analysis.created.regions` from the job's events.
- Produces: `ScanColor = 'none' | 'deviation' | 'thickness' | 'regions'`; `ColorMenu` takes `regions: boolean` and lists the colouring only when true.
- Produces: `export function regionColor(region: ScanRegion | undefined, out: THREE.Color): THREE.Color` in `scene.ts`; `export function regionLine(r: ScanRegion): string` in `locale.ts` as `t.regions.line`.

- [ ] **Step 1: Write the failing tests**

```ts
test('one hue per type, shades apart within a type, grey for no region', () => {
  // regionColor(undefined) equals GREY
  // two planes (ids 1, 2): same hue (HSL h equal within 0.01), different lightness
  // a plane and a cone: hues differ by more than 0.05
})
test('the line under the pointer says the type and its sizes', () => {
  assert.equal(t.regions.line({ id: 1, type: 'cone', halfAngleDeg: 12, sigma: 0.03, … }), 'Cone · half-angle 12.0° · σ 0.03')
  assert.equal(t.regions.line({ type: 'cylinder', radius: 9.2, sigma: 0.02, … }), 'Cylinder · Ø 18.40 · σ 0.02')
  assert.equal(t.regions.line({ type: 'torus', radius: 20, minor: 3, sigma: 0.04, … }), 'Torus · R 20.00 · r 3.00 · σ 0.04')
  assert.equal(t.regions.line({ type: 'sphere', radius: 10, sigma: 0.01, … }), 'Sphere · Ø 20.00 · σ 0.01')
  assert.equal(t.regions.line({ type: 'plane', sigma: 0.01, … }), 'Plane · σ 0.01')
  assert.equal(t.regions.line({ type: 'freeform', along: [0, 0, 1], … }), 'Freeform · extruded profile')
  assert.equal(t.regions.line({ type: 'freeform', … }), 'Freeform')
})
test('Regions is offered only when the job has them', () => {
  // render(ColorMenu { …, regions: false }) does not match /Regions/; with regions: true it does
})
```

- [ ] **Step 2:** Run `(cd pilot && npm test)`. Expected: the new tests FAIL.
- [ ] **Step 3:** Implement. Lengths in the line are millimetres as the pilot shows them elsewhere (`fmt`). In `Viewer.tsx`: `shown.regions` beside `shown.thickness` (saved views without it read as false); the two files are fetched once per job when the colouring is first chosen and dropped with the job (as `deviations.current` is reset at line 488); the colouring effect writes `regionColor(byId.get(ids[i]), c)` per vertex; the pointer's reading (where the deviation value under the pointer is told today) shows `t.regions.line` of the vertex's region, nothing on a vertex with none. A fetch that fails turns the colouring back to `none`.
- [ ] **Step 4:** Run `(cd pilot && npm test && npx tsc --noEmit -p .)`. Expected: all pass. `npm --prefix pilot run build`.
- [ ] **Step 5: See it.** `npm --prefix orchestrator run eitri -- run fixtures/synthetic/<a turned part> --agent mock`, then `npm --prefix orchestrator run eitri -- serve`, open `http://127.0.0.1:7420`, choose Regions: faces in one colour family, the round surfaces in others, the hover line right. Open a job made before this change: no Regions entry.
- [ ] **Step 6:** Commit `Pilot: the scan can be coloured by region, each telling its type and sizes under the pointer`.

### Task 6: The whole thing against upstream, and the question the spec leaves open

**Files:** none new.

- [ ] **Step 1:** `(cd pilot && npm test && npx tsc --noEmit -p .)`, `(cd orchestrator && npm test && npm run typecheck)`, `npm --prefix orchestrator run regress`, `npm --prefix orchestrator run sync:check` (the contract with the four new tools on a live tab). Expected: all green; `git status` shows nothing outside the Eitri folders.
- [ ] **Step 2:** Time Analyze on the largest real scan at hand, with the analyze cache cleared (`jobs/.cache/analyze`): report the seconds typing adds. Over a minute: lower `TYPED_RUNS_MAX` and say so.
- [ ] **Step 3:** Report to the person, do not decide: the spec's open risk (do typed regions make the model more faithful?) needs a few `--agent claude` runs on `bench-add` fixtures, which cost tokens. Ask before running them.
