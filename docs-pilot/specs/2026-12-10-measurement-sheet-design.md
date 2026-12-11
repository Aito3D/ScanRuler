<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# Measurement sheet: the scan measured before the agent builds

Status: approved 2026-12-10, reviewed against the code. Lines marked *(call)* were
settled after that review, not by the person.

## Why

The person wants Eitri **faster and more precise**. Both lose to the same thing:
the agent measures the scan one question at a time.

On the job `20261210T231452-Nacra_Rear_Port` (the only full journal on disk):

- From the start of the study to the first solid with every main feature: about
  15 min, 75 calls that measured, 8 that changed the model. About 9.5 min of it
  was the wait before a measuring call.
- `reverse_section_fit` ran 43 times up to that point, on about a dozen
  sections. R1 and W11 were each fitted at least five times, partly because a
  fresh conversation (every 150 k tokens of growth) reads them again.
- **The feature graph is in the wrong frame.** Analyze reads it before the
  alignment. The alignment turned the part 131.8° and moved it 280 mm, and the
  study and the build still got the old coordinates, with "use it instead of
  re-measuring what it already says". The graph puts the R 8.2 hole at
  (−38.7, 50.2, 233.6); in the aligned frame it is at the origin. The bounding
  box in the task has the same fault.

Of 67 fresh runs longer than 5 min, 24 ended under their share-within limit, 20
of them by more than 5 points. The worst features are mostly pockets, ribs and
clips. That suggests wrong or missing shapes rather than sizes slightly off; it
is not proven.

## Goals

1. Every number Eitri gives the agent is in the frame the agent works in.
2. The readings the agent nearly always takes are taken once, without AI, right
   after the alignment, and given to every session after it.
3. The gain is measured on the bench before it is kept.

Non-goals: fitting the model's numbers at the end (a later project); changing
the agent's effort or removing the study; the pilot window; reading edge rounds
beyond the arcs the sections show; correction passes and the recovery of a dead
process.

Anti-goals: a job that fails or stalls because a reading did; a sheet so long
the agent reads past it; a faster run with a worse fit.

## Approaches considered

- **Measure up front (picked by the person).** The only one likely to help both
  speed and precision. Most work of the three.
- **Fit the numbers at the end.** Helps only where the shape is already right.
  An earlier one-feature-at-a-time version kept 0 of 42 tries. Later.
- **Tune the agent** (effort, no study). Almost no code, could lose precision.
  Makes more sense once the agent's work has changed.

## Design

### Part A: the graph and the box follow the alignment

After the alignment is locked, the graph is moved into the aligned frame with
the pose `scanPoseOf` gives (p' = R p + t).

- A pure function in `orchestrator/src/core/feature-graph.ts` takes the graph
  and the pose and returns the graph posed. **Ids stay the same** (P1, C1 …):
  the plan's `basis` names them.
- Points and directions are transformed. Values that hang on the origin are
  computed again: plane `offset`, cylinder `from`/`to`, and the same for axes,
  mirror planes, extrusions, cones, spheres, tori and freeforms. Sizes, areas,
  sigmas and depths do not change.
- Boxes become the axis-aligned box of the turned corners. It is looser than
  the true one; a line in the graph's `notes` says so.
- The scan's bounding box is read again from `session_state`, not turned.
- The plan stays as made, before the alignment. The task says that its sizes
  and order hold and its positions are in the frame before the alignment.
- This is a bug fix: no setting switches it off. If no pose can be read, the
  graph is given as today, and the task says it is in the frame before the
  alignment.

The journal keeps the original `analysis.created` graph (the pilot's regions
and `axisShare` read it). The posed one is made when a task is written.

### Part B: the sheet

A new step, run by the orchestrator without AI, after the alignment is locked
and before the study. It belongs to the `study` stage, so the pilot's stage bar
does not change. Fresh claude runs only, where the alignment runs today.

**Directions to cut along**

- The three world axes. The first is the primary datum's, Z by Eitri's
  alignment or, where the datums say otherwise, the axis square to the largest
  flat area in the posed graph.
- Up to two leaning directions *(call)*. The first, when at least 10 % of the flat
  area is more than 2° off the world axes: the shared axis of the holes and
  bosses when it is itself off them, else the normal of the largest family of
  parallel faces left off. The second: the largest such family square to the
  first, when it holds 10 % too. (Nacra: 43.7 % is off. The walls, holes and rim
  follow one direction 17.9° from Z; the two ribs, whose mid-planes took 12 of
  the 43 fits, stand square to the second.)

**Where to cut**

- Along each direction, the levels are the faces square to it, plus
  `scan_heightmap` levels for the primary and first leaning directions. A
  section goes midway between two successive levels, where the outline is clean.
  Gaps under 2 T are skipped.
- Gaps between two faces that look away from each other come first *(call)*:
  they hold material, so the cut shows the profile of a plate, rib or wall. Then
  the others, widest first.
- Across the part, a section goes through the axis of each of the largest holes
  and bosses, up to three. They count in the limits below and go before the gaps.
- At most 5 along the primary direction, 4 along each leaning one, 2 along each
  other world axis, and 14 in all; past 14, the directions with the least flat
  area lose theirs first.

**What is read**

| Reading | From | In the sheet |
|---|---|---|
| Outlines | `section_cut`, then `reverse_section_fit` | per section: name, plane, sketch basis, each chain's lines and arcs (ends, centre, radius) in the sketch's own 2D coordinates |
| Levels | `scan_heightmap` with `levels` | height, sigma, area, box |
| Draft | `scan_draft` along the leaning direction, else the primary | the 14 largest walls: angle, sigma, facing, place |

Holes, axes and opposite-face depths are already in the posed graph and are not
said twice.

The sections stay open in the app under fixed names (`Z7`, `X-16`, `L11` and
`M0` for the leaning directions), so the agent can sketch on them without cutting
them again. `section_cut` takes no free direction, so each leaning direction needs
a plane made with `element_construct`. Those planes stay too, named `Sheet L` and
`Sheet M` *(call)*: the sections hang on them, and the agent leaves such planes in
the project today.

**Size** *(call)*. At most 40,000 characters, two decimals. An outline is given whole
or not at all: without its short arcs it does not close and its rounds are lost.
Over the limit, whole outlines are left out, last chosen first; the sheet still
names those sections and says they are open to be read.

**Where it goes.** A new journal event, `sheet.created { sheet, ms }`. The study
task, the build task and every renewed conversation include it, through
`agentTask` as the study is today. Nothing in the pilot reads it.

**A rebuild, or a tab that crashes** *(call)*. Today a rebuild reopens the bare scan
while the alignment stays locked, so its agent has neither the frame its study was
written in nor the right to set one; a tab lost before the first checkpoint ends the
same way. A project is therefore saved once the sheet is made (or once the alignment
is locked, when there is no sheet), and both paths load it in place of the scan. The
rebuild's task no longer says that the alignment is gone.

**What the prompts say.** The study is told that the sheet's sections are open
and fitted, to check them by eye, and to cut only what the sheet lacks. The
build is told to take outline numbers from the sheet. The study's limit of 40
calls stays for now.

**When a reading fails.** It is left out and the rest goes on. The whole step
stops after 60 s with what it has. With nothing read, there is no sheet and the
run goes as it does today. `progress.reported` says which happened.

**Setting.** `agent.sheet` (default false since the bench of 2026-12-11, see DECISIONS.md), beside
`agent.study`.

### Part C: measuring the gain

`jobs/metrics.jsonl` and the `regress --compare` table get, per fresh run:

- `roughModelMs` *(call)*: from `job.started` to the first validation whose share
  within is at most 10 points under the profile's limit (70 % on a cast part). The
  first solid itself says little (on one bench run it stood at 28.9 %). Snapshots come
  more often but their share is upstream's quick compare, on another scale (Nacra: 55 %
  where the validation read 84.5 %), so the measure is as fine as the agent's checkpoints;
- `readsBeforeRough`: measuring calls up to then, batched ones counted one by one.

The bench then runs three parts, `Mesh_Project_20261128213703`,
`Support_camera` and `Mesh_Project_20260921111303`, once with `agent.sheet` false and once
with it true, Part A in both. Their references cost $6 to $10 each, so
about $50 in all (API equivalent). `embout_chaise` is left out: its reference (65.3 %)
never reaches the rough model. **It runs only when the person says so.**

Keep the sheet if, over the three parts:

- the median time to the rough model falls by 30 % or more, and the median total time
  does not rise;
- no part loses more than 2 points within tolerance (the bench's own margin);
- the median share within does not fall.

One run per part is noisy. A result near these lines is run again before
deciding, and a gain in speed without one in precision is reported as just that.

## Constraints

- Eitri's folders only. Upstream tool names stay in
  `orchestrator/src/upstream-adapter/`, and new tools or fields go in its
  `contract.ts`. No upstream file changes, no new dependency.
- The geometry (posing the graph, choosing directions and cuts, trimming) is
  pure and tested without the app. Posing is tested by a round trip and on a
  known turn; cut choice on a synthetic graph.
- The mock agent's end-to-end run must still pass; it skips the alignment, so
  it makes no sheet.
- Built on the branch `measurement-sheet`, on top of the regions and navigation
  work committed there first.

## Order of work

A, with the project saved after the alignment, then the two metrics of C, then B, then
the bench. A is worth having even if
the sheet is dropped.

## Left to the builder

Module and function names, the exact text of the prompts, the sheet's line
format, batching of the calls, and how repeated cuts at nearly the same offset
are merged.
