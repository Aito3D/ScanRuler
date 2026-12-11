<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# Measurement sheet Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The agent builds from numbers in its own frame, and from section outlines, levels and drafts Eitri read before it started.

**Architecture:** The feature graph is posed whenever a task is written, from the alignment the app holds at that moment. After the alignment, the orchestrator cuts and fits sections through the adapter, writes them as one text (the sheet) to the journal, and saves a project that a rebuild or a crashed tab restarts from. Geometry and text are pure modules; only the adapter calls the app.

**Tech Stack:** Node 22.18 running TypeScript directly, `node:test`, the ScanRuler MCP tools. No new dependency.

**Spec:** `docs-pilot/specs/2026-12-10-measurement-sheet-design.md`

## Global Constraints

- Branch `measurement-sheet`. Files in `orchestrator/`, `shared/` and `docs-pilot/` only; no upstream file changes; no new dependency.
- Upstream tool names only in `orchestrator/src/upstream-adapter/`.
- New files start with `// SPDX-License-Identifier: AGPL-3.0-only`. Comments say why, not what.
- Imports carry the `.ts` extension. No Three.js and no app call in `orchestrator/src/core/`.
- Limits: 14 sections in all; 5 along the primary direction, 4 along each leaning one, 2 along each other world axis; 3 through hole axes; sheet at most 40,000 characters; 60 s for the whole reading; gaps under 2 T skipped; lean counted from 2° off and 10 % of the flat area.
- A reading that fails never fails the job.
- No `--agent claude` run without the person's word. Commit subjects start with `Eitri:`.
- Run from `orchestrator/`: one file `node --test test/<x>.test.ts`; all `npm test && npm run typecheck`. `e2e-mock.test.ts` fails while a file outside the Eitri folders is uncommitted.

## Review Focus

1. **The agent aligns itself mid-build** (`agent.study` false): no pose when the first task is written, one later. The task must say which frame its numbers are in. → Task 1.
2. **A tab crash after the alignment, when the newest snapshot predates it** (Nacra: snapshot 1). It must restart from the aligned project, not that snapshot. → Task 2.
3. **The same part run again**: a sheet of the run before must not reach the new run. → Task 4.
4. **A turned or near-round part**: few flat faces, so no levels; the sheet must still hold the sections through the axis, and nothing may divide by a zero area. → Task 3.
5. **A part with no useful cut, or every fit refused**: no sheet, one progress line, the run goes on. → Task 4.

## Files

| File | Change |
|---|---|
| `src/core/feature-graph.ts` | `poseGraph` |
| `src/core/sheet.ts` (new) | directions, cuts, sheet text; pure |
| `src/upstream-adapter/index.ts` | `scanFrameOf`, `readSheet`, `isMeasuring`, prompts |
| `src/upstream-adapter/contract.ts` | the tools and fields `readSheet` uses |
| `src/run.ts` | `partTask` posed, aligned project, sheet step |
| `src/metrics.ts`, `src/regress.ts` | the two measures |
| `src/config.ts` | `agent.sheet` |
| `../shared/src/journal.ts` | `sheet.created` |
| `README.md` | the sheet, the setting, the measures |

---

### Task 1: The graph follows the alignment

**Files:**
- Modify: `orchestrator/src/core/feature-graph.ts`, `orchestrator/src/upstream-adapter/index.ts` (`agentTask`, near `scanPoseOf`), `orchestrator/src/run.ts` (`partTask` and its 4 callers, the align step)
- Test: `orchestrator/test/feature-graph.test.ts`, `orchestrator/test/adapter.test.ts`

**Interfaces:**
- Produces: `export interface Pose { r: number[]; t: number[] }` and `poseGraph(g: FeatureGraph, pose: Pose, size: FeatureGraph['size']): FeatureGraph` in `feature-graph.ts`; `scanFrameOf(up: Upstream): Promise<{ pose: Pose | null; bounds: ScanInfo['bounds'] | null }>` in the adapter, one `session_state` call; `agentTask`'s `extra` gains `posed?: boolean`; in `run.ts`, `partTask: () => Promise<string>`.

- [ ] **Step 1: Write the failing tests for `poseGraph`**

In `feature-graph.test.ts`, with `turn = { r: [0, -1, 0, 1, 0, 0, 0, 0, 1], t: [100, 0, 5] }` (90° about z, then moved) and `size = { min: [60, 0, 5], max: [100, 60, 13] }`:

```ts
test('a graph posed as the scan was aligned: places and offsets move, ids and sizes stay', () => {
  const g = graphOf('plate-hole')
  const p = poseGraph(g, turn, size)
  assert.deepEqual(p.planes.map((x) => x.id), g.planes.map((x) => x.id))
  assert.deepEqual(p.planes.map((x) => x.area), g.planes.map((x) => x.area))
  assert.deepEqual(p.size, size)
  const [h] = p.cylinders
  near(h.radius, g.cylinders[0].radius, 0, 'radius')
  near(h.point[0], 80, 0.05, 'hole (30, 20) lands at x 80')
  near(h.point[1], 30, 0.05, 'hole lands at y 30')
  near(Math.min(h.from, h.to), 5, 0.1, 'the hole starts at the moved underside')
  near(Math.abs(h.to - h.from), 8, 0.1, 'its length stays')
  for (const x of p.planes) for (const k of [0, 1, 2]) assert.ok(x.box.min[k] <= x.box.max[k], `${x.id} box in order`)
  assert.match(p.notes.at(-1)!, /boxes .* looser/)
})
test('posed there and back, the graph is the one it was', () => {
  const g = graphOf('stepped-shaft')
  const back = { r: [0, 1, 0, -1, 0, 0, 0, 0, 1], t: [0, 100, -5] }
  const p = poseGraph(poseGraph(g, turn, size), back, g.size)
  p.planes.forEach((x, i) => near(x.offset, g.planes[i].offset, 0.002, x.id))
  p.cylinders.forEach((x, i) => x.point.forEach((v, k) => near(v, g.cylinders[i].point[k], 0.002, x.id)))
})
test('cones, spheres, tori, freeforms, mirrors and a ring of holes are posed too', () => { /* below */ })
```

Third test: a hand-made graph with one of each at known places; assert `apex`, `center`, `axis`, `along`, the mirror's `offset` (`n'·t` added), and that the pattern detail `4 × Ø5 on a circle Ø20 about 30, 20, 0` becomes `… about 80, 30, 5`.

- [ ] **Step 2: Run** `node --test test/feature-graph.test.ts`. Expected: FAIL, `poseGraph` is not exported.

- [ ] **Step 3: Implement `poseGraph`**

Directions: `d' = R d`. Points: `p' = R p + t`. With `s = d'·t`: plane and mirror `offset + s`; cylinder `from + s`, `to + s`. A cylinder's and an axis's `point` is the line's foot of the origin: take `footOfOrigin(p', d')`. Boxes: box of the 8 turned corners. Round with `r4`. Do not re-sign directions (a canonical flip would turn offsets and `from`/`to` round). Add the note `Plane boxes were turned with the scan's alignment: they are looser than the faces.`

- [ ] **Step 4: Run the file again.** Expected: PASS.

- [ ] **Step 5: Write the failing test for the task's wording** in `adapter.test.ts`:

```ts
test('the task says which frame the graph stands in', () => {
  const x = { graph: { planes: ['P1'] }, plan: { archetype: 'moulded', groups: [] }, criteria }
  const posed = agentTask(scan, '/s.stl', { ...x, posed: true })
  assert.match(posed, /in the aligned frame/)
  assert.match(posed, /its sizes and order hold, its positions are in the frame before the alignment/)
  const raw = agentTask(scan, '/s.stl', x)
  assert.match(raw, /in the scan's own frame, as opened: once an alignment is applied, its sizes hold and its positions do not/)
  assert.doesNotMatch(raw, /in the aligned frame/)
})
```

- [ ] **Step 6: Run it** (FAIL), **then change `agentTask`** so the graph's and the plan's lines say exactly that. Run again: PASS.

- [ ] **Step 7: Make `partTask` read the frame**

Async: it calls `scanFrameOf(up)`, poses the journal's graph when there is a pose, and passes `{ ...info, bounds }` and `posed`. With no pose or no bounds it behaves as today. Await it at its four callers. After the alignment is locked, set `task = await partTask()` (and `split.base`) before the study, whether or not the study later gives an account. The journal's `analysis.created` is not changed. `rebuild` calls it after the scan or project is loaded, as it does now.

- [ ] **Step 8: Run** `npm test && npm run typecheck`. Expected: all pass.

- [ ] **Step 9: Commit** `Eitri: the feature graph and the scan's box are given in the aligned frame`

---

### Task 2: A rebuild and a crashed tab restart from the aligned project

**Files:**
- Modify: `orchestrator/src/run.ts` (align step, `onPageLost`, `rebuild`, the last `finally`), `orchestrator/src/upstream-adapter/index.ts` (`rebuildTask`)
- Test: `orchestrator/test/restart.test.ts`, `orchestrator/test/adapter.test.ts`

**Interfaces:**
- Produces: `restartFrom(last: { n: number; project: string } | null, aligned: { project: string; since: number } | null): { kind: 'checkpoint'; n: number; project: string } | { kind: 'aligned'; project: string } | { kind: 'scan' }`, exported from `run.ts`; `rebuildTask` gains a last parameter `aligned = false`; in `execute`, `let aligned: { project: string; since: number } | null` and `saveAligned(): Promise<void>`.

- [ ] **Step 1: Write the failing tests**

```ts
test('a lost tab restarts from the newest project that holds the alignment', () => {
  const p = { project: '/a.scanruler', since: 1 }
  assert.deepEqual(restartFrom({ n: 1, project: '/1' }, p), { kind: 'aligned', project: '/a.scanruler' }, 'snapshot 1 predates the alignment')
  assert.deepEqual(restartFrom({ n: 2, project: '/2' }, p), { kind: 'checkpoint', n: 2, project: '/2' })
  assert.deepEqual(restartFrom(null, p), { kind: 'aligned', project: '/a.scanruler' })
  assert.deepEqual(restartFrom({ n: 1, project: '/1' }, null), { kind: 'checkpoint', n: 1, project: '/1' })
  assert.deepEqual(restartFrom(null, null), { kind: 'scan' })
})
```

In `adapter.test.ts`: `rebuildTask(…, true)` matches `/as it was aligned, with no model/` and does not match `/alignment the first build made is gone/`; without the flag it still says the latter.

- [ ] **Step 2: Run both files.** Expected: FAIL.

- [ ] **Step 3: Implement**

- `saveAligned` saves to `jobs/<id>/aligned/<started>` + `PROJECT_EXT` with `saveProject`, and sets `since` to the newest snapshot's number (0 when none). It is called when `sq` is set, after `lockDatums()`. A save that fails leaves `aligned` null and writes one `progress.reported` line; the run goes on.
- `onPageLost` uses `restartFrom(live.lastProject, aligned)`. Its message names `the aligned scan` for the new case.
- `rebuild` loads the aligned project when there is one, else opens the scan; sets `aligned.since` to the newest snapshot's number, so that a crash during the rebuild does not bring the first model back; and passes `aligned !== null` to `rebuildTask`.
- The last `finally` deletes `jobs/<id>/aligned` (a project is tens of MB and nothing reads it after the run).

- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: all pass.

- [ ] **Step 5: Commit** `Eitri: a part built again, or a tab that crashed, restarts from the aligned scan`

---

### Task 3: Where to cut, and the sheet's text

**Files:**
- Create: `orchestrator/src/core/sheet.ts`
- Test: `orchestrator/test/sheet.test.ts`

**Interfaces:**
- Consumes: `FeatureGraph`, already posed (Task 1).
- Produces:

```ts
export type Along = 'x' | 'y' | 'z' | 'L' | 'M'
export interface Directions { primary: 'x' | 'y' | 'z'; dirs: { along: Along; dir: number[]; area: number }[] }
/** facing: the way the face looks along the direction, +1 or -1. */
export interface Level { at: number; facing: 1 | -1 }
export interface Cut { name: string; along: Along; offset: number; why: 'axis' | 'material' | 'gap' }
export interface Outline { cut: Cut; plane: { normal: number[] }; u: number[]; v: number[]; chains: { closed: boolean; pieces: Piece[] }[] }
export type Piece = { kind: string; a?: number[]; b?: number[]; center?: number[]; radius?: number }   // 2D, sketch coordinates
export interface SheetLevel { along: Along; from: '+' | '-'; at: number; sigma: number; area: number; box: { min: number[]; max: number[] } }
export interface Wall { deg: number; sigma: number; facing: number[]; at: number[]; area: number }
export const SHEET_MAX = 40_000
export function directionsOf(g: FeatureGraph): Directions
export function chooseCuts(g: FeatureGraph, d: Directions, mapped: Partial<Record<Along, Level[]>>, tolerance: number): Cut[]
export function sheetText(s: { outlines: Outline[]; levels: SheetLevel[]; draft: { pull: number[]; walls: Wall[] } | null; failed: string[] }, max?: number): string
```

- [ ] **Step 1: Write the failing tests for `directionsOf`**, on hand-made graphs (a helper `face(id, normal, offset, area)`):
  - a box with its largest faces square to z: `primary` is `z`, `dirs` are z, x, y, no lean;
  - the box's side faces and a hole turned 18° about x, holding 40 % of the area: `L` is the hole's axis `(0, −0.309, 0.951)` up to sign, and the faces square to both x and L give `M`;
  - the same with the leaning faces at 8 % of the area: no `L`;
  - leaning faces and no hole: `L` is the normal of the largest parallel family;
  - no plane at all (a ball): `primary` is `z`, three world axes, areas 0, no throw.

- [ ] **Step 2: Write the failing tests for `chooseCuts`**, T = 0.3:
  - `plate-hole` (posed by nothing): a cut `material` at `Z4`, the middle of the 8 mm, and one `axis` cut through (30, 20), `X30` or `Y20`;
  - a tray (floor 3 mm, walls to 20): the cut in the floor's thickness comes before the one in the open gap above it;
  - two faces 0.5 mm apart (under 2 T): no cut between them;
  - twelve levels along z: 5 cuts there, and never more than 14 in all on a graph rich in every direction; the `axis` cuts are all still there;
  - a level given only by `mapped` makes a cut, and one that repeats a plane within 2 T does not make a second;
  - a lone cylinder and no plane: one `axis` cut that contains its axis (Review Focus 4);
  - names are unique, one decimal, no trailing `.0`: `Z2.5`, `X-16`, `L11`.

- [ ] **Step 3: Write the failing tests for `sheetText`**:
  - a closed chain of a line and an arc reads `Z2.5`, its plane, `closed`, `line (0.00, 0.00) (10.00, 0.00)` and `arc c (5.00, 5.00) r 5.00 …`, two decimals;
  - `failed` sections are named as not read;
  - over `max`, whole outlines go, last first; the text is at most `max` long, each left-out section is still named with `open, not listed here`, and no kept outline is cut short;
  - with no outlines, levels or walls it returns `''`.

- [ ] **Step 4: Run** `node --test test/sheet.test.ts`. Expected: FAIL, no such module.

- [ ] **Step 5: Implement.** Rules the tests do not settle:
  - Flat area is the sum over `g.planes`. A face is square to a direction when `|n·d| > 0.999`. The primary is the world axis with the most area square to it, z on a tie.
  - `L`: the axis (of `g.axes` and lone cylinders) with the most cylinder area among those over 2° off every world axis; else the normal of the largest family. The 10 % test is on the flat area off the axes for `L`, and on the family's own area for `M`. `M` is made exactly square to `L`.
  - Levels: faces under 0.5 % of the flat area are ignored. Those of one facing within 2 T are one, the largest kept.
  - `material`: the lower face looks down the direction, the upper one up it. Within `material` and within `gap`, widest first.
  - `axis`: the 3 largest cylinders by area with a radius under a quarter of the part's diagonal. The plane contains the axis (`|d·a| < 0.02`); of the directions that allow it, the one with the fewest cuts so far, in the order of `dirs`.
  - A cut within T of one already chosen in the same direction is dropped. Past 14, the direction with the least area loses its last cut that is not `axis`, one at a time.
  - Order returned: `axis`, then `material`, then `gap`.

- [ ] **Step 6: Run the file, then** `npm run typecheck`. Expected: PASS.

- [ ] **Step 7: Commit** `Eitri: where to cut a scan for its measurement sheet, and the sheet's text`

---

### Task 4: The sheet read off the scan and given to every session

**Files:**
- Modify: `orchestrator/src/upstream-adapter/index.ts`, `orchestrator/src/upstream-adapter/contract.ts`, `orchestrator/src/run.ts`, `orchestrator/src/config.ts`, `shared/src/journal.ts`, `orchestrator/README.md`
- Test: `orchestrator/test/sheet.test.ts`, `orchestrator/test/adapter.test.ts`, `orchestrator/test/contract.test.ts` (runs as is)

**Interfaces:**
- Consumes: everything Task 3 produces; `saveAligned` (Task 2); `partTask` (Task 1).
- Produces: `readSheet(up: Upstream, g: FeatureGraph, tolerance: number, budgetMs = 60_000): Promise<{ text: string; sections: number; failed: string[] }>`, which never throws; `agentTask`'s `extra.sheet?: string | null`; `studyTask(base, datums?, sheet = false)`; journal event `'sheet.created': { sheet: string; ms: number }`; `Config.agent.sheet?: boolean`; `latestSheet(events: JournalEvent[]): string | null` exported from `run.ts`.

- [ ] **Step 1: Write the failing tests for `readSheet`** with a fake `Upstream` (as `fakeUpstream` in `regions.test.ts`), on the `plate-hole` graph:
  - it calls `section_cut` with `{ across: 'XY', offset: 4, name: 'Z4' }`, then `reverse_section_fit` with `{ section: 'Z4', brief: true, candidates: false }`; x is `YZ`, y is `XZ`;
  - world points become sketch coordinates: an answer whose `sketch` is `{ add: [...] }` and one whose `sketch` is `{ origin, basisU, basisV }` both give `u = p·basisU`, `v = p·basisV` (the plane's basis in the first case);
  - a leaning graph first makes `element_construct` `{ kind: 'plane', method: 'plane-coords', params: { nx, ny, nz, px: 0, py: 0, pz: 0 }, name: 'Sheet L' }` and cuts `across: 'Sheet L'`; when that call fails, no `L` cut is tried;
  - one refused `reverse_section_fit`: that section is in `failed`, the others are read;
  - every call refused: `text` is `''`, no throw (Review Focus 5);
  - `budgetMs` 0: it stops, no throw; a call that never answers is given up on when the budget ends.

- [ ] **Step 2: Write the failing tests for the prompts and `latestSheet`**:
  - `agentTask(…, { …, sheet: 'SHEET-TEXT' })` holds the text and `take outline numbers from it`; without one, no mention of a sheet;
  - `studyTask(base, 'D', true)` matches `/cut only what the sheet lacks/`; without the flag, step 3 is unchanged;
  - `latestSheet`: two runs in one journal, each with `analysis.created`; only the first has `sheet.created` → `null` (Review Focus 3); a sheet after the last `analysis.created` → its text.

- [ ] **Step 3: Run both files.** Expected: FAIL.

- [ ] **Step 4: Implement `readSheet`.** Order: `directionsOf`; `scan_heightmap` `{ levels: true }` from both sides of the primary (`axis`) and of `L` (`plane: 'Sheet L'`, and its opposite through `plane: { origin, normal }`); `chooseCuts`; the cuts; `scan_draft` `{ pull: L or primary, patches: 14 }`. One call at a time, each raced against what is left of the budget. A level seen looking down the direction faces `+1`. `section_cut`'s offset along `Sheet L` follows the plane's own normal: read it off the `element_construct` answer and turn the sign if upstream flipped it.

- [ ] **Step 5: Wire it in.**
  - `journal.ts`: the event, with a comment saying what it holds.
  - `config.ts`: `sheet`, documented like `study` (false: to compare). `checkConfig` refuses anything but a boolean or nothing.
  - `run.ts`, after `lockDatums()`, when `sq`, `cfg.agent.sheet !== false`, and the run is neither stopped nor out of credit or budget: read the graph posed, call `readSheet` with `criteria().tolerance`, append `sheet.created` when the text is not empty, and one `progress.reported` (stage `study`) with the count of sections and what could not be read, or that there is no sheet. `stage.started` `study` moves up before it. `saveAligned()` runs after it, so the project holds the sections.
  - `partTask` passes `latestSheet(events)`; the study gets `studyTask(task, datums, sheet !== null)`.
  - `contract.ts`: add to `TOOLS_USED` `section_cut: ['across', 'offset', 'name']`, `reverse_section_fit: ['section', 'brief', 'candidates']`, `scan_heightmap: ['axis', 'plane', 'levels']`, `scan_draft: ['pull', 'patches']`, `element_construct: ['kind', 'method', 'params', 'name']`; and to the live half an answer check on `reverse_section_fit` for `plane.basisU`, `chains.0.closed`, `chains.0.pieces.0.kind`, `chains.0.pieces.0.world`.
  - `README.md`: the sheet in the pipeline paragraph, `agent.sheet` in the settings list.

- [ ] **Step 6: Run** `npm test && npm run typecheck`. Expected: all pass, `contract.test.ts` included (it needs Chrome and the upstream build; if it reports skipped, say so).

- [ ] **Step 7: Try it on the Nacra scan, no AI.** In the session's scratchpad, not the repository: a script that starts the app with `startUpstream`, loads `outbox/20261210T231452-Nacra_Rear_Port/*.scanruler`, poses the job's graph, runs `readSheet` at T 0.3 and prints the text, its length and the time. Check, and report each:
  - `L` is within 1° of (0, −0.307, 0.952), and `M` within 1° of (0, 0.952, 0.307);
  - one section runs in the flange's thickness (Z 0 to 4.55) and one through a rib along `M`;
  - the large hole reads R 8.2 to 8.3 centred within 0.2 mm of the origin;
  - under 60 s and 40,000 characters.

  A miss here is a fault in the rules of Task 3: add the case to `sheet.test.ts`, fix it there, and try again.

- [ ] **Step 8: Commit** `Eitri: the scan is measured into a sheet before the agent starts`

---

### Task 5: The two measures of the gain

**Files:**
- Modify: `orchestrator/src/metrics.ts`, `orchestrator/src/run.ts` (the `runMetrics` call), `orchestrator/src/regress.ts` (`compareRegress`), `orchestrator/src/upstream-adapter/index.ts`, `orchestrator/README.md`
- Test: `orchestrator/test/metrics.test.ts`, `orchestrator/test/regress.test.ts`, `orchestrator/test/adapter.test.ts`

**Interfaces:**
- Produces: `RunMetrics.roughModelMs?: number | null`, `RunMetrics.readsBeforeRough?: number | null` (optional: older lines lack them); `runMetrics`'s `o` gains `minWithinPct?: number`; `measuringCalls(tool: string, args: Record<string, unknown>): number` in the adapter; `export const ROUGH_BELOW_LIMIT_PCT = 10` in `metrics.ts`.

- [ ] **Step 1: Write the failing tests**
  - `measuringCalls`: 1 for `reverse_section_fit`, `section_cut`, `section_render`, `scan_draft`, `scan_heightmap`, `element_fit`; 0 for `reverse_feature_add`, `reverse_body_review`, `checkpoint`, `view_render`, `scan_open`; for a `scanruler_batch` of two fits and one `reverse_feature_add`, 2.
  - `runMetrics`, fresh run on a limit of 80, real ISO times: snapshots at 5 min (28.9 %), 11 min (71 %) and 15 min (85 %) give `roughModelMs` 660000; reads counted are the agent's before 11 min only, not the orchestrator's; no snapshot at 70 % gives `null` for both; a `correction` run gives `null` for both; the times in the existing test (`'t'`) give `null`, not `NaN`.
  - `compareRegress`: the table has the columns `rough model` and `reads`, `12.0 min → 8.0 min` and `75 → 20`, and `-` for a saved run without them.

- [ ] **Step 2: Run the three files.** Expected: FAIL.

- [ ] **Step 3: Implement**, with `minWithinPct: criteria().minWithinPct` from `run.ts`. Time is counted from the run's `job.started`. README: one line on both measures beside the metrics paragraph.

- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: all pass.

- [ ] **Step 5: Commit** `Eitri: each run says when its model first got close, and how many readings that took`

---

### Task 6: The bench, on the person's word

No code. **Ask first**: six real runs, about $50 (API equivalent).

- [ ] **Step 1:** In `orchestrator/config.local.json` (the person's own file: note what it held), set `agent.sheet` to `false`. For each of `Mesh_Project_20261128213703`, `Support_camera`, `Mesh_Project_20260921111303`: `npm run regress -- --agent claude --only <name>`.
- [ ] **Step 2:** Set it to `true` and run the same three with `--compare <its saved json>`.
- [ ] **Step 3:** Put `config.local.json` back as it was.
- [ ] **Step 4:** Judge against the spec: median `rough model` down 30 % or more and median total time not up; no part down more than 2 points within; the median within not down. Run again any part near a line. Report all three parts, the bad ones too, and say if the fit did not gain.
- [ ] **Step 5:** If it fails, set `agent.sheet` to false by default and say why in `docs-pilot/DECISIONS.md`; Tasks 1 and 2 stay either way. If it passes, write the numbers there. Commit.

## Order

1, 2, 5, 3, 4, 6. The measures land before the sheet, as the spec asks, and need nothing from it.
