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

## Pilot window

`eitri run` serves it at <http://127.0.0.1:7420/> (another free port if 7420 is
taken; the URL is printed) for as long as the job runs; `eitri pilot` serves it
alone, over the jobs on disk. It follows the job live and changes nothing:

- 3D view with its own camera: the scan, the snapshot's model (its edges over
  the scan, a solid with the scan hidden) and the scan coloured by its signed
  distance to the model (blue inside, red outside, ±3 × tolerance);
- timeline: scrub to any snapshot, "Suivre en direct" goes back to the head;
- measures, feature list, usage, open questions and the activity feed.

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
