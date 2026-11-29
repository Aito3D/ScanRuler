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
- `snapshots/<n>/`: after each call that may change the model, `model.stl`
  (draft tessellation) and, at checkpoints and at most once a minute,
  `project.scanruler`; the feature list and metrics are in the journal event;
- `agent-*.jsonl`: the agent's raw stream-json transcript.

If the process dies, `eitri recover <jobId>` reloads the last saved project
in a fresh headless app and starts a new agent that carries on from there.

The agent's only MCP server is Eitri's proxy (HTTP on 127.0.0.1, bearer token):
it forwards the upstream modelling tools, refuses the ones that open scans or
write files, and adds `report_progress`, `log_open_question`, `checkpoint`
and `finish_job`.

Options: `--agent claude|mock` (mock models the bounding box, no LLM),
`--auth subscription|api_key` (api_key reads `ANTHROPIC_API_KEY` from
`orchestrator/.env`), `--model`, `--max-turns` (150), `--timeout-min` (60).

## Queue

```bash
npm --prefix orchestrator run eitri -- serve
```

watches `inbox/`: each scan dropped there (STL, PLY, OBJ, 3MF; taken once its
size has stopped changing) moves to `inbox/taken/` and becomes a job. Jobs run
one at a time, in queue order; results go to `outbox/<jobId>/`. The pilot
window stays up at <http://127.0.0.1:7420/>; its *File d'attente* tab lists every
job (position, status, fit, passes, tokens) and moves, cancels or re-queues
them. A job the process was running when it died is recovered first on the next
start. Ctrl-C lets the running job finish; a second Ctrl-C quits at once.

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
- timeline: scrub to any snapshot, "Suivre en direct" goes back to the head;
- measures, feature list, usage, open questions and the activity feed;
- controls: Pause (the agent's next tool call waits), Reprendre, Arrêter (a clean
  halt at the next tool call; what was built is exported, status `needs_review`);
- notes: anchored on a point of the scan (with a radius), on a feature or on the
  whole part, with a priority: *info* (handed over at the agent's next
  checkpoint), *correction* (once the current change is done), *stop* (a clean
  halt). Each shows its status (en attente, lue, appliquée, refusée) and the
  agent's reply. The agent cannot finish while a note is open.

The window's requests go to `jobs/<jobId>/inbox.jsonl`; the job's process
journals them (`note.created`, `job.paused`, …), once each. Writes are accepted
only as JSON from the window's own origin and host.

The pilot server only reads the journal and the snapshot files, tailing the
journal; the scan mesh and the deviation maps are computed in a worker thread
and cached in the job folder (`scan-mesh.bin`, `snapshots/<n>/deviation.bin`).
`npm --prefix pilot run dev` serves the window with hot reload, proxied to a
running pilot server (`EITRI_PILOT` to point elsewhere).

## Tests

```bash
npm --prefix orchestrator test        # unit tests + end to end with the mock agent
npm --prefix orchestrator run typecheck
```

The end-to-end test is skipped when Chrome or the upstream build is missing.
