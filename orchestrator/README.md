<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# Eitri orchestrator

Turns a 3D scan into a STEP file: it opens the upstream app (Eitri is a fork of
ScanRuler) in headless Chrome, lets an agent model the scan through the app's
MCP tools, then exports the STEP and the project.

## Setup

Node 22.18 or newer (TypeScript runs directly, no build step) and Chrome.

```bash
npm ci && npm --prefix mcp ci && npm run build   # the upstream app, once per upstream update
npm --prefix orchestrator ci
npm --prefix pilot ci && npm --prefix pilot run build   # the pilot window
```

## Use

```bash
npm --prefix orchestrator run eitri -- fixtures                  # synthetic scans in fixtures/synthetic/
npm --prefix orchestrator run eitri -- run fixtures/synthetic/block-40x20x12.stl
npm --prefix orchestrator run eitri -- recover <jobId>
```

Deliverables go to `outbox/<jobId>/`: `<scan>.step` and `<scan>.scanruler`.
The job itself lives in `jobs/<jobId>/`:

- `journal.jsonl`: every event, one per line (schema in `shared/src/journal.ts`):
  stages, each tool call and its result, snapshots, progress lines, open
  questions, usage per turn, the agent's hand-over;
- `snapshots/<n>/`: after a call that may change the model (at most every
  2 minutes, taken once the agent has its answer), `model.stl` (draft
  tessellation); at checkpoints also `model.step`; `project.scanruler` at
  checkpoints and, between them, at most once a minute;
  the feature list and metrics are in the journal event;
- `agent-*.jsonl`: the agent's raw stream-json transcript.

Once a job is `done` (criteria met, accepted or approved), its `validations/` files and its snapshot projects
are deleted, but each run's first project, the last and the result's: any snapshot can still be taken as the
result, its project replayed from the run's first. `eitri prune` does the same for jobs that ended before this.

If the process dies, `eitri recover <jobId>` reloads the last saved project
in a fresh headless app and starts a new agent that carries on from there.

The agent's only MCP server is Eitri's proxy (HTTP on 127.0.0.1, bearer token):
it forwards the upstream modelling tools, refuses the ones that open scans or
write files, and adds `report_progress`, `log_open_question`, `checkpoint`
and `finish_job`.

Options: `--agent claude|mock` (mock models the bounding box, no LLM),
`--auth subscription|api_key` (api_key reads `ANTHROPIC_API_KEY` from
`orchestrator/.env`), `--model`, `--max-turns` (150), `--timeout-min` (60).

## Pipeline and guardrails

Each fresh run goes: **ingest** (open the scan) → **analyze** (no LLM: upstream's
segmentation read into a feature graph — planes, holes and bosses with their
coaxial groups, opposite-face depths, mirror planes with the faces they pair,
repeats; the readings are cached in `jobs/.cache/analyze/` by scan content and
app build, so a restart or another job on the same scan skips them) → **plan** (one LLM call, no tools:
the graph, the tolerance profile and any notes become an ordered feature plan)
→ **align** (an agent session sets the datums, then they are locked) → **study**
(with `agent.sheet` on, no LLM first: the aligned scan is cut, fitted and read for levels and draft into a
*measurement sheet*, `sheet.created` in the journal, under a minute, its sections left
open in the app; then an agent session looks at the scan and writes down how the part
is made; every session after it is given the account, and the sheet if there is one)
→ **build** (the agent, given the plan and the graph, one feature group at a
time; every checkpoint is validated) → **validate** (exit criteria) →
**correct** (while criteria fail, an agent pass on what is structurally wrong,
up to `maxCorrectionIterations`; a pass that gains under a point within and a
tenth of a deviation is followed, once in a run from the scan, by a build from
the scan again told what the first model missed, the better of the two kept, and
then ends the corrections) → **export** (STEP, `.scanruler`, `report.md`
and `report.json`; the STEP read back must be valid and hold exactly one solid).

A job is `done` only when its exit criteria are met; otherwise, or when a budget
ran out or the person stopped it, `needs_review` with the reason. A job the
person accepts is `done` too, but keeps its verdict: `job.finished` records
`criteriaMet`, and the report and the window say *accepted, criteria not met*.

`orchestrator/config.json` holds the defaults; put your own in
`orchestrator/config.local.json` (git-ignored, merged key by key):

- `profiles`: tolerance profiles (`usine` ±0.1 mm, `impression` ±0.2,
  `fonderie` ±0.3, `libre` ±0.5), each with its exit criteria: share of the scan
  within tolerance, deviation at the 99th percentile, volume error. Pick one per
  job with `--profile` or in the pilot window (until the job ends).
- `budgets`: correction passes, agent turns, minutes, tokens (cache reads counted
  at a tenth).
- `auth`: `mode` (`subscription` | `api_key`), `queueMode` (the queue's own, or
  null), `onCreditExhausted` (`pause_queue` | `fallback_subscription`).
- `agent.model`, `agent.planModel`: models, or null for the CLI's default.
- `agent.sheet`: false by default; true to give the agent the measurement sheet. On three real parts it
  saved no time to the first close model (`docs-pilot/DECISIONS.md`, 2026-12-11).
- `agent.effort`: the claude CLI's `--effort` for the modelling agent (`low` … `max`), or null for its default.
  Compare levels with `regress -- --agent claude --compare` before keeping one.

What ends the work early, from what real jobs showed: a model more than 5 points under the profile's share within
gets no correction pass (it is built once more from the scan, or left for review); after 6 checkpoints without gain
in one session the agent may only hand over; a place deeper than the maximum deviation fails the part only from
(2 × maximum deviation)³ mm³ of material, smaller ones are listed in the report to check.

The report lists every feature as measured, partly supported or inferred (the
agent's hand-over; a feature it did not label is flagged), the roundings to
nominal values with their reasons, assumptions and open questions, notes and
their outcome, automatic corrections, validations, budgets and usage.

## Queue

```bash
npm --prefix orchestrator run eitri -- serve
```

watches `inbox/`: each scan dropped there (STL, PLY, OBJ; taken once its
size has stopped changing) moves to `inbox/taken/` and becomes a job. Jobs run
one at a time, in queue order; results go to `outbox/<jobId>/`. The pilot
window stays up at <http://127.0.0.1:7420/>; its *Queue* tab lists every
job (position, status, fit, passes, tokens, AI model and billing) and moves,
cancels or re-queues them. The window's *Scan* button (or a file dropped
anywhere on it) adds a scan: it is written to `inbox/taken/` and queued like a
dropped file, with the profile, AI model and billing chosen, optionally at the
head of the queue (`POST /api/scans`, raw bytes as `application/octet-stream`).
A *brief* can go with it (what the part is, what is broken, what to do): the
planner and every agent session get it, and it can be changed until the job
runs (`job.brief_set`); a running job takes notes instead. A job the process was running when it died is recovered first on the next
start. Ctrl-C lets the running job finish; a second Ctrl-C quits at once.

### AI model and billing

`agent.models` in `config.json` lists the models the window offers (by the id
`claude --model` takes). Each job runs on its own choice, else `--model`, else
`agent.model`; and on its own billing, else `auth.queueMode`, else `auth.mode`:
*subscription* uses this machine's Claude Code login (the plan's quota, no API
credits), *api_key* the key in `orchestrator/.env` (its API credits). A job's
model and billing can be changed in the window at any time, its run included:
the run ends the agent's process right after a tool result (already saved in
its conversation) and carries the same conversation on with `claude --resume`
on the new model or billing, so the agent loses nothing. `job.started`
records what a run started on, `agent.switched` each change, and each
process's usage total is billed to what it ran on. The window's header chip is
this job's; the default for jobs added later is in the Queue tab. The cost shown is the one the
claude CLI reports (an API equivalent, not billed, on the subscription); for
runs without it, `pricing` (per million tokens, by model id) gives an estimate:

```json
"pricing": { "currency": "USD", "models": { "claude-sonnet-5-5": { "input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0 } } }
```

Notes work at any time:

- on a queued job, they wait and reach the agent with its first tool result;
- on a running job, as in the pilot window section below;
- on a finished job, they re-queue it for a *correction pass*: the last exported
  project is reloaded with its feature history and a new agent applies the
  notes by editing the existing features.

## Pilot window

`eitri run` serves it at <http://127.0.0.1:7420/> (another free port if 7420 is
taken; the URL is printed) for as long as the job runs; `eitri pilot` serves it
alone, over the jobs on disk. It follows the job live and changes nothing:

- 3D view with its own camera: the scan, the snapshot's model (its edges over
  the scan, a solid with the scan hidden) and the scan coloured by its signed
  distance to the model (blue inside, red outside, ±3 × tolerance);
- scan and model compared over each other (the scan see-through), either side
  of a draggable curtain, or side by side; a section plane; a snapshot
  compared with an earlier one (green where the model came closer);
- measuring: a distance between two points, an angle at three (key R), a
  probe; on a model read from its STEP, its own faces and edges (key X): a
  hole's or a circle's diameter, an edge's length, and between two of them
  the distance (parallel faces, lines or axes) or the angle; the section as a
  flat profile of the scan's and the model's outlines (key Z);
- stage bar, run time with tokens and turns, AI model and billing;
- timeline: the share within tolerance drawn over it, stages, checkpoints and
  refused calls marked; arrows and ← → step through snapshots, "Follow live"
  goes back to the head;
- fit, exit criteria, hotspots, features (with their fit at the last full
  review), usage and cost, open questions and the activity feed;
- controls: Pause (the agent's next tool call waits), Resume, Stop (a clean
  halt at the next tool call; what was built is exported, status `needs_review`),
  Good part (the same halt, then validation and export without corrections,
  and the job ends approved: `job.stop_requested` with `accepted`, then
  `job.approved`);
- notes: anchored on one or several places of the scan (each with a radius;
  the agent gets each placed on the model as it then stands), on a feature or
  on the whole part, and shown on the scan as labels (layer *Notes*, key N), with a priority: *info* (handed over at the agent's next
  checkpoint), *correction* (once the current change is done), *stop* (a clean
  halt). Each shows its status (pending, read, applied, declined) and the
  agent's reply. The agent cannot finish while a note is open.

The window's requests go to `jobs/<jobId>/inbox.jsonl`; the job's process
journals them (`note.created`, `job.paused`, …), once each. Writes are accepted
only as JSON from the window's own origin and host.

The pilot server only reads the journal and the snapshot files, tailing the
journal; the scan mesh and the deviation maps are computed in a worker thread
and cached in the job folder (`scan-mesh.bin`, `snapshots/<n>/deviation.bin`).
`npm --prefix pilot run dev` serves the window with hot reload, proxied to a
running pilot server (`EITRI_PILOT` to point elsewhere).

## Upstream sync and regression

See [docs-pilot/SYNC.md](../docs-pilot/SYNC.md). In short:
`npm --prefix orchestrator run sync:check` after merging upstream (build,
adapter contract, regression set, tests, what broke), then
`npm --prefix orchestrator run eitri -- sync-pin`. `npm --prefix orchestrator run regress`
runs the fixtures with the mock agent; add `-- --agent claude` for the real one
(it costs tokens). Each run's metrics go to `jobs/metrics.jsonl`.

The quality bench is that same set fed with real jobs.
`npm --prefix orchestrator run eitri -- bench-add <jobId>` copies a job's scan into
`fixtures/` (git-ignored), and writes its profile and its brief to
`fixtures/expectations.json`. The notes the person left on that job are added to the
brief, and its approved result is kept as the reference (share within tolerance, p99,
volume error, feature count; for a snapshot the person took as the result, that
snapshot). With `--agent claude`, a fixture that falls short of its reference by more
than `REFERENCE_MARGIN` (regress.ts: 2 points within, 0.1 mm p99, 1 point volume, 30 %
of the feature count either way) fails. To compare a prompt, a model
or `agent.sessionPerGroup`, run
`npm --prefix orchestrator run regress -- --agent claude [--model m] [--compare outbox/regress/<earlier>.json]`.
The table shows each fixture's share within tolerance, cost, turns and time beside
the earlier run, with how long the model took to come within 10 points of the share the
profile asks for (*rough model*) and how many readings of the scan the agent took before that
(*reads*); both are in `jobs/metrics.jsonl` too.

### Benchmark of a version

`caffeinate -i npm --prefix orchestrator run bench -- --label v1` runs three real scans
once each, one job at a time, on the subscription (about 1 h, $19 API equivalent), and prints the version beside the one benched before
(`--compare orchestrator/bench/<label>.json` for another). It needs the three scans in
`fixtures/`. Each run's result, times, cost, stages and tools are kept in
`orchestrator/bench/<label>.json`, to commit.

The jobs themselves stay in `outbox/bench/`, models included (local, 1 to 1.5 GB a version), to
judge by eye: `npm --prefix orchestrator run eitri -- pilot --root "$PWD/outbox/bench" --pilot-port 7421`
from the repository shows every version in one window, jobs named such as `Support_camera-v1-run1`. That
window has no queue: it shows, and takes no note nor approval. To make room, delete a version's
folders in `outbox/bench/jobs/` and `outbox/bench/outbox/`.

- One run each shows large changes only. `--runs 3` with the same label adds two more to it.
- With several runs, the middle one is compared. *better* and *worse* are said only when no run of one version
  falls among the other's; with three runs each that still happens by chance one time in ten,
  so one line alone proves little.
- Stopped, or out of quota: the same command goes on from the last run saved, as long as the
  commit, the settings and the scans are the same.
- Leave the machine alone meanwhile, `serve` included: *machine load* says how busy it was.
- `--agent mock` tries the command itself without tokens, saved in `outbox/bench-mock/`.

## Tests

```bash
npm --prefix orchestrator test        # unit tests + end to end with the mock agent
npm --prefix orchestrator run typecheck
```

The end-to-end test is skipped when Chrome or the upstream build is missing.
