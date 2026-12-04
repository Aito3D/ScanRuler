<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# Scan regions: typed, shown in the pilot (design)

First of three steps agreed on 2026-12-04. This one: the scan is cut into typed
regions and the pilot shows them. Step 2 (later, its own design): editing the
regions by hand (add, delete, split, merge, change type). Step 3 rides on step
2: an optional "wait for my check of the regions" before the plan.

## Intent

Reverse-engineering tools such as Geomagic Design X first cut the scan into
regions (plane, cylinder, cone, sphere, torus, freeform) and model from them.
Eitri's Analyze stage already does part of it with no LLM: upstream's
`scan_segment` finds planes and joins the strips of a round surface into
`curvedRuns` (a cylinder fitted where one fits), and
`orchestrator/src/core/feature-graph.ts` turns that into the feature graph the
planner, the intake and the agent read. What is missing: cones, spheres and
tori are not named, nothing says what the rest of the scan is, and the person
cannot see any of it. The person wants to see what the agent is given, and
expects typed regions to make the model more faithful.

## Goals

- Every curved run is typed: cylinder (upstream's own verdict), cone, sphere,
  torus, or freeform when none fits, with its dimensions (axis, radius, half-angle, centre, major and
  minor radius) and the fit's sigma.
- The typed regions reach the planner and the agent through the feature graph.
- The pilot can colour the scan by region, and tells a region's type and
  dimensions under the pointer.
- The regions are a file of the job that Eitri owns, so step 2 can edit it.

## Non-goals

- Editing regions (step 2). Pausing the job for a check (step 3).
- Changing upstream's segmentation, or any upstream file.
- Better cutting than upstream's: a surface upstream cuts into the wrong runs
  is typed wrong until step 2 lets the person merge or split it.

## Anti-goals

- A job that fails or stalls because typing failed: with no typed regions the
  job runs as it does today.
- Regions that change the verdict: criteria and validation are untouched.

## Constraints

- Fork rule: upstream tool names only in `orchestrator/src/upstream-adapter/`;
  each tool used is added to `contract.ts`.
- No new dependency.
- Analyze stays without LLM and is cached (`cachedReadings`); bump
  `ANALYZE_CACHE_VERSION`.
- Older journals have no regions: the pilot shows the region colouring only
  when the job has them.

## Approaches

- **A. Extend upstream `scan_segment`** (`src/core/fit/segment.ts`). Cleanest
  result, the growers and fitters are there. A large edit in a file upstream
  changes often: a conflict at most merges. Worth proposing upstream later.
- **B. On Eitri's side, driving upstream's existing tools.** Chosen (by the
  person, 2026-12-04): no upstream file touched, no fitter rewritten, shows
  soon whether regions help. Bounded by upstream's cutting.
- **C. A full segmentation in the orchestrator.** Dropped: duplicates
  upstream's fitters.

## Design (B)

**What a region is.** Each flat region upstream lists that is not a strip of a
run is a plane region; each curved run is one region. Upstream's ids are
kept on each; the graph's merged ids (`P3`, `C1`) are not mapped (not needed
to show or to type).

**Typing, in the adapter's `readScan`.** After `scan_segment { limit: 200 }`:

- a run upstream answers with `cylinder` is a cylinder: upstream's verdict
  stands, Eitri does not fit it again, and `cylinders`, axes, patterns and
  twins in the graph come out as today;
- a run upstream answers with `along` (an extruded profile) is not typed: it
  is a freeform that carries `along` (`readingsFrom` drops it today; keep it),
  so the planner is still told to extrude it;
- any other run: `scan_segment { mark: <the run's region ids> }`, then
  `element_fit_marked { kind, marked: true }` for cone, sphere and torus
  (checked in `mcp/src/commands.json`: it takes these kinds). A fit holds
  when its sigma is within max(3 x the scan's noise, 0.05 mm), the band the
  segmentation itself grows in, and its radius (the torus's major radius) is
  under the part's diagonal: a shallow patch fits a huge sphere within noise.
  Of those that hold, the simplest within a tenth of the lowest sigma is kept
  (sphere, cone, torus); none holds: freeform.

The elements made are taken back, one `history_checkpoint` and
`history_restore` per run (a restore is refused once the history dropped old
steps): Analyze leaves the session as it found it. A fit that throws is
"does not fit", never a failed job.

**Membership per vertex, for the pilot only, made when asked.** Upstream
answers no vertex list for a region (checked: `scan_segment` gives counts,
`scan_query` thins to 20 000). A new mesh task beside `deviation`, made on
the pilot's first request as `deviation.bin` is (`made()`), writes
`regions.bin` from the scan and `regions.json`: one Uint16 per scan vertex
(0: none). A vertex goes to the region whose surface it lies nearest, within
that region's box and band, its normal agreeing with the surface's; a
freeform region has no surface and takes the vertices of its box no other
region took. The rest stays 0, shown grey (rounds between faces, mostly):
nothing groups the leftovers, and nothing in the graph or the plan depends on
this pass. Less exact at the borders than upstream's own growth: accepted
for a display, to be revisited in step 2 if painting needs better.

**Files of the job.** `jobs/<id>/regions.json` (id, type, dimensions, sigma,
area, box, the upstream region ids it came from), written by Analyze from the
cached readings, and `jobs/<id>/regions.bin`, both in the scan's frame as
analysed. The intake's graph comes from the same readings, so it matches. One journal event says they exist; the
journal stays the source of truth for "has regions".

**Feature graph.** `FeatureGraph` gains optional `cones`, `spheres`, `tori`
and `freeforms` (each freeform with `along` when upstream gave it; older
journals lack them all); planes and cylinders stay exactly as they are. The
planner prompt and `agent-guide.md` each get one line saying what they are.

**Pilot.** `GET /api/jobs/<id>/regions.json|regions.bin`, served like
`scan.bin`. In the viewer, "Regions" joins deviation and thickness as a third
scan colouring (`ScanColor`): one colour per type family, shades told apart
within a type, 0 in grey. Under the pointer: the type and its dimensions
(`t.regions.*` in `locale.ts`). The scan's pose applies as for the deviation
map.

```
[ Scan ▾ ]  ( ) Deviation  ( ) Thickness  (•) Regions
   hover →  Cone · half-angle 12.0° · Ø 18.4 → 24.1 · σ 0.03
```

## Tests

- Orchestrator, synthetic: the kind-choosing rule on made-up fit answers (the
  simplest within a tenth; over the band or a radius past the diagonal:
  freeform; a fit that throws: freeform; a run with `cylinder` or `along` is
  not fitted). The membership task on a block with a cone and a sphere built
  in the test (as `fixtures.ts` `revolve` does): each vertex in its region,
  the rounds between at 0.
- Contract: `element_fit_marked`, `history_checkpoint`, `history_restore`.
- Pilot: the colouring is offered only with regions; the hover line per type.
- `regress` with the mock agent stays green.

## Left to the builder

- The colours, and the exact wording of the hover line.
- Whether typing runs inside one `scanruler_batch` per run or call by call.
- The agreement angle for membership (start from upstream's `maxDeg`, 15°).
- What `element_fit_marked` answers per kind (sigma, half-angle, radii): read
  it on a live tab first and put the paths in `contract.ts`.

## Open risk

Whether typed regions make the model more faithful is not known. After this
step, compare a few real jobs (`bench-add` fixtures, `--agent claude`) with
and without the new graph fields before starting step 2.
