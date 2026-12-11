<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# Decisions

Running log of choices and why. Newest last.

## 2026-11-28: Phase 0

- **Headless Chrome, not engine mode.** Engine mode cannot open or read a
  scan (DISCOVERY §5).
- **Server from the clone, `--no-update`.** `npx scanruler-mcp@latest` would run a
  version other than the pinned upstream.
- **Isolated pairing per run**: own port, random `SCANRULER_MCP_TOKEN`, own
  `SCANRULER_MCP_CONFIG_DIR`, so an interactive ScanRuler session on 7317 is
  never touched.
- **Snapshots use read-only calls only**, so the agent's undo history and
  Deviation workspace are never changed by the orchestrator (DISCOVERY §8.1).
- **Tool table generated from a live tab** (`UPSTREAM-TOOLS.md`): plugin tools
  are not in `mcp/src/commands.json`.

Proposed, awaiting approval: see DISCOVERY §9 (package layout, puppeteer-core,
notes in the journal, `claude -p`, resume via `project_load`).

## 2026-11-28: Phase 0 proposals approved

Package layout without root workspaces, puppeteer-core, notes in the journal,
`claude -p`, resume via `project_load`, read-only snapshots, `upstream` remote
and `upstream-main` branch (created from `upstream/main` at `58d6567`).

## 2026-11-28: Phase 1

- **TypeScript without a build step**: Node ≥ 22.18 strips types; `tsc` only
  type-checks. Tests use `node:test`, so no vitest/tsx dependency.
- **Two MCP server copies per job, one tab.** The orchestrator's copy holds the
  port, serves `dist/` and pairs the tab; the agent's copy (from its
  `--mcp-config`) relays through it with the same token. This is upstream's
  documented "several agents" mode, so deterministic calls (open, export)
  never go through the LLM.
- **The agent gets only what scan-to-CAD needs**: `--tools` namespaces in the
  agent's server (94 tools instead of 158), no built-in Claude Code tools,
  `--strict-mcp-config`, a working folder outside the repo. In subscription mode
  `--setting-sources local` keeps the user's plugins and hooks out (`--bare`
  would too, but it ignores the OAuth login); in api_key mode `--bare`.
- **The orchestrator opens the scan and exports**, the agent only models. A
  STEP is exported even when the agent errors, as long as a body exists, so a
  partial model can be reviewed; the job is then `failed`, not `done`.
- **The system prompt points at upstream's own guides** (`model`,
  `scan-to-cad`) instead of repeating them.
- **Mock agent** runs as its own process through the same relay, so the
  end-to-end test covers the exact path the real agent uses.
- **Fixtures**: none supplied; `eitri fixtures` writes a noisy 40×20×12 block and
  a stepped shaft (Ø30×10 + Ø16 to z=25). Scans in `fixtures/` are git-ignored.

## 2026-11-28: Phase 2

- **Proxy over HTTP, not stdio.** The orchestrator is long-running and owns the
  tab, so the agent connects to it (`type: "http"` in `--mcp-config`, 127.0.0.1,
  random bearer token, config file mode 600). Stateless streamable HTTP: one
  short-lived MCP server object per request, all sharing the job's state.
  The relaying copy of `scanruler-mcp` from Phase 1 is gone.
- **One lock for every agent call and the snapshot after it**, so orchestrator
  reads never interleave with the agent's calls on the single tab (Claude can
  issue tool calls in parallel).
- **Upstream's server instructions are passed through** to the agent by the
  proxy, as it would have seen them talking to `scanruler-mcp` directly.
- **Refused for the agent**: `scan_open`, `scan_scale`, `session_reset`,
  `scanruler_open`, `scanruler_write`, `reverse_export_*`, `reverse_import_step`,
  also inside `scanruler_batch`. Namespaces offered: scan, element, align,
  section, reverse, session, history, guide, view, workspace, scanruler.
- **Snapshots**: after each call not marked read-only (a batch counts if any call
  in it is), from read-only calls: `reverse_feature_list` (brief), `reverse_build`,
  `reverse_export_stl` (draft), `reverse_body_compare` (score). The project is saved
  at `checkpoint` and otherwise at most once a minute (it holds the whole scan).
  Per-vertex deviation for the colour map is Phase 3.
- **`job.recovered`** is the crash-restart event; `job.resumed` stays the
  counterpart of `job.paused`, as in the brief.
- **Recovery** reloads the newest snapshot that saved a project (`project_load`),
  gives a new agent the feature list of that checkpoint, the progress lines and
  the logged questions, and kills the Chrome and server the dead run left
  (their pids are in `jobs/<id>/runtime.json`; only processes still named
  chrome/node are killed). Work after the last saved project is redone.
- **Status**: `done` needs the agent to end cleanly *and* call `finish_job`; a STEP
  without that is `needs_review`. Exit criteria come in Phase 6.
- **`shared/` is imported by relative path** (types only, no package): no
  install step, no symlink, and Node strips its types like the orchestrator's.
- `outbox/` now holds only deliverables; `run.json` is gone (the journal has it all).

## 2026-11-28: Phase 3

- **The pilot server tails the journal file** instead of hooking into the job's
  process: it is a pure reader, works the same for a live job, a finished one
  or one another process runs, and `eitri pilot` can serve it alone.
- **WebSocket (`ws`, the version upstream's `mcp/` uses)** for the live journal:
  the whole journal on connect, then new events. Files and lists over HTTP.
  Same 127.0.0.1-only binding; read-only for now (nothing it receives is acted on).
- **Deviation is computed by Eitri**, scan vertex → nearest model triangle
  (`three-mesh-bvh`), signed by that face's normal, NaN beyond 5 mm. Upstream's
  per-vertex route would be an undo step in the agent's session (DISCOVERY §8.1).
  Known limit: near sharp edges the sign can flip (`shortcut:` comment in
  `orchestrator/src/mesh.ts`).
- **Heavy work in a worker thread, cached on disk**: `eitri run` serves the
  window from the same process as the agent's proxy, so its event loop must
  never wait on a mesh.
- **The scan is served as one indexed mesh** (`scan-mesh.bin`) made by the
  server, so the browser parses no scan format and the deviation array lines up
  with its vertices by construction. STL, PLY and OBJ for now; 3MF needs a DOM
  parser in Node.
- **Snapshots record the scan's applied alignment** (`scanPose`), so after an
  `align_*` call the scan is drawn and measured in the model's frame.
- **The model is drawn as its edges over the scan**, as a solid only with the
  scan hidden: a solid on the scan's own surface z-fights with it.
- **`jobState` moved to `shared/`** so the window and the orchestrator read a
  journal the same way.
- **UI strings in `pilot/src/locale.ts`** (French); the agent's Markdown is shown
  as plain text in the feed.
- On shutdown the pilot server flushes every journal tail before closing, so a
  window sees the job's last events (found in the live check: it missed them).

## 2026-11-29: Phase 4

- **Requests go through a per-job inbox file** (`jobs/<id>/inbox.jsonl`) that only
  the job's process turns into journal events. The journal keeps one writer, the
  pilot server stays a separate reader, and a request carries an id so a
  recovered job never applies it twice.
- **Notes live in Eitri's journal, not upstream's notes** (approved in Phase 0):
  upstream has no command to add a person's note, no priority and no
  "declined". Region anchors are stored in scan-file coordinates; at delivery the
  proxy moves the point into the part frame and asks `reverse_body_probe` for the
  nearest face and the feature that made it, so the agent reads "face 6, a
  cylinder made by Hole". `note.read` records exactly what was handed over.
- **When a note reaches the agent**: *correction* appended to the result of the
  next call that changed the model (the current feature is done) or of a
  checkpoint; *info* at a checkpoint; *stop* with the refusal that ends the run;
  any open note on `read_notes` and on `finish_job`, which is refused until
  every note is resolved. The note text is wrapped as information from the
  person, never instructions to Eitri; the system prompt says the same.
- **Pause holds the agent's next tool call** inside the proxy's lock (the agent is
  never interrupted mid-call); the client's MCP tool timeout is raised to 24 h so
  a long pause does not fail the call, and the wall-clock limit stops counting.
- **Stop**: the next call is refused with "end now", the agent gets 3 s to end its
  turn, then it is ended. The model is exported; status `needs_review`, reason
  "stopped by the person".
- **Pilot writes are guarded**: Host must be this machine (DNS rebinding), writes
  must be `application/json` (a cross-site form or no-cors fetch cannot send that
  without a preflight we never answer) from the window's own Origin, bodies
  ≤ 64 KB, every field validated. The WebSocket checks Host and Origin too.
- **Notes before a job starts and after it ends are refused (409) for now**: they
  need the queue to re-run a job, which is Phase 5.
- New synthetic fixture: `plate-hole` (60 × 40 × 8, Ø10 through hole at 30, 20).
- The tolerance profile control from the brief's §3.8 moves to Phase 6, with the
  exit criteria it sets.

## 2026-11-29: Phase 5

- **`eitri serve` runs jobs in its own process**, one at a time, with the pilot
  server beside it; `eitri run` stays for a single job without a queue.
- **`job.created` now means queued**; `job.started` (mode `fresh` or
  `correction`, attempt number) starts a run, `job.recovered` a recovery,
  `job.queued` puts an ended job back. One journal per job across all its runs,
  so the history of a part (first run, notes, correction passes) stays together.
- **The order lives in `jobs/queue.json`**, the rest in the journals. The queue
  writes only to journals of jobs that are not running; a running job is
  stopped through its inbox, like the window's Arrêter.
- **Cancel** keeps to the brief's statuses: a queued job becomes `failed` with
  reason "cancelled by the person"; a running one is stopped (`needs_review`).
- **Hot folder**: polled every second; a file is taken once its size has held
  for 2 s (a scan still being copied is left alone), moved to `inbox/taken/`
  so a restart never takes it twice, and the job is named after the dropped
  file. Units are assumed to be millimetres.
- **Notes before the start** wait in the job's inbox and are handed over with
  the agent's first tool result (any priority). **Notes after the end**
  re-queue the job as a correction pass: the last exported `.scanruler` is
  loaded (feature history intact), the agent is told to edit, not rebuild, and
  the outbox files are replaced by the corrected ones (every earlier state stays
  in the snapshots). A plain re-queue runs from the scan.
- The window's queue actions go to the queue object in-process (`/api/queue`,
  same JSON/origin guards); without `eitri serve` they answer 503.
- Known reasons are translated in the window; other end reasons (errors) are
  shown as the journal has them.

## 2026-11-29: Phase 6

- **The feature graph comes from upstream's `scan_segment`** (read-only): planes
  with their fit sigma, and `curvedRuns`, which already names each round surface
  as a cylinder (radius, axis, sigma) but not where its axis is. Eitri locates
  the axis from the strips (each strip's point moved R along its normal lands on
  it: towards the axis for a hole, away for a boss), merges runs of one surface,
  claims the strips segmentation took for flat, snaps each cylinder's ends to
  the faces square to its axis (segmentation stops ~1 mm short of every edge),
  then derives axes, opposite-face depths, mirror candidates and repeats. Pure
  geometry in `orchestrator/src/core/feature-graph.ts`; tested on answers
  recorded from the real app on the synthetic fixtures. No `element_fit`: it
  would add elements and undo steps to the session before the agent starts.
  "Form error" per primitive is not in upstream's answer; the graph gives sigma.
- **Planning is one `claude -p` call with no tools and no MCP server**, so it
  carries neither the 50 k tokens of tool schemas nor the guides. Its JSON is
  checked; if it fails, the build agent plans for itself (as upstream's guides
  teach) and the journal says so. The build agent gets the plan, the compact
  graph and the exit criteria in its task.
- **Exit criteria**: share within tolerance and volume error from
  `reverse_body_review` at the job's tolerance (volume error = excess + missing,
  % of the model's volume, as upstream reports it); "maximum deviation" is the
  99th percentile of Eitri's own |scan − model| distances (fine tessellation):
  a true maximum would be set by one stray scan point. A reading that could not
  be taken fails its criterion. Checkpoints are validated too, and the agent sees
  the result.
- **Numeric correction without the LLM**: `reverse_feature_refit` on the worst
  features by upstream's per-feature score (extent of an extrude, radius of a
  fillet, distance of a chamfer, angle of a draft), each wrapped in
  `history_checkpoint` / `history_restore`, kept only when the share within
  tolerance rises by 0.5 point without more volume error. Then, only if criteria
  still fail, one agent pass given the failed criteria and upstream's places
  (structural errors). Both count against `maxCorrectionIterations`.
- **Budgets at the tool-call boundary**: past turns, tokens or minutes, every
  upstream call is refused with "hand over now" while `finish_job`,
  `resolve_note` and the like still work; after 5 refused calls the agent is
  ended. The CLI's own `--max-turns` and the wall-clock kill stay as backstops.
  Paused time does not count.
- **Credit exhaustion** (api_key mode) is read from the CLI's answer; the job goes
  back to the front of the queue and the queue pauses (window: "Reprendre la
  file") or carries on with the subscription, as `auth.onCreditExhausted` says.
- **The report is made from the journal only**, French text in
  `orchestrator/src/locale-fr.ts`.
- **Profiles are named in French** (`usine`, `impression`, `fonderie`, `libre`)
  since they are chosen in the window; criteria per profile are a first guess
  to tune on real parts.
- Bug found by the queue test: validation results are cached by folder, and a
  job's second run reused the first's deviation map. Folders now carry the run.

## 2026-11-29: Phase 7

- **The contract lives in the adapter folder** (`upstream-adapter/contract.ts`):
  tools with the parameters Eitri passes, answer fields it reads, the guides the
  prompt names, and the tools refused to the agent (a renamed blocked tool would
  otherwise quietly become callable). Checked on a live tab, not against
  `mcp/src/commands.json`, which lacks the plugins' tools.
- **`sync:check` is `npm --prefix orchestrator run sync:check`**, not a root
  `npm run sync:check`: the root `package.json` is upstream's and stays untouched.
- **It checks the current checkout** (after merging `upstream-main`), so what is
  tested is what will run. Reverting a bad merge is `git merge --abort` or a reset
  of the work branch; Eitri's files are never in conflict.
- **The regression set runs in a temporary root** (its jobs stay out of `jobs/`),
  with the mock agent by default: it costs nothing and checks the pipeline;
  `--agent claude` checks modelling quality. Expectations per fixture in
  `fixtures/expectations.json`; the synthetic parts have theirs in code.
- **Metrics**: one JSON line per run in `jobs/metrics.jsonl`, from the run's own
  journal events.
- **Pin**: `orchestrator/upstream.lock.json`, written by `eitri sync-pin` from the
  upstream commit the work branch holds (merge-base with `upstream-main`).
- Mistake made while building this: `eitri regress` first inherited `run`'s
  default agent (claude) and ran the real agent on the three fixtures (about
  $3.60 API-equivalent). It now defaults to the mock; the real agent needs
  `--agent claude`. That run, kept as a first real baseline: block, stepped shaft
  and plate all `done` with criteria met, 9–14 turns, 54–70 s, $1.13–1.29 each.

## 2026-12-11: The measurement sheet is off by default

Six real runs (subscription, Opus 5.5, profile `fonderie`), each part once without
and once with the sheet, the aligned feature graph in both:

| Part | Rough model, off → on | Total, off → on | Within, off → on | Cost, off → on |
|---|---|---|---|---|
| `Mesh_Project_20261128213703` | 511 → 471 s | 1239 → 1193 s | 86.6 → 89.6 % | $5.63 → $5.38 |
| `Support_camera` | 623 → 593 s | 3855 → 1152 s | 92.7 → 93.1 % | $8.24 → $7.72 |
| `Mesh_Project_20260921111303` | 439 → 507 s | 806 → 799 s | 97.6 → 98.0 % | $5.47 → $5.14 |
| Median | 511 → 507 s | 1239 → 1152 s | 92.7 → 93.1 % | |

- **The spec asked for 30 % off the median time to the rough model; it fell by 1 %.**
  The other conditions held. `agent.sheet` is now false unless set.
- **The agent measures again anyway**: with the sheet, the study still cut 8 to 13
  sections itself and took 156 to 197 s, against 141 to 204 s without.
- **All three parts came out closer with the sheet** (+0.4 to +2.9 points). One run
  each does not tell that from chance, so it is a reason to run it again, not to keep it.
- **The 3855 s began right after 72 teeth were cut, not with the sheet's absence as far as
  the journal shows**: that run cut them straight into the finished body at 768 s. Edits and
  checks took 0 to 20 s before and mostly 30 to 60 s after, one fillet 242 s. The run with
  the sheet has the same 72 teeth, cut into the ring alone and then joined to the body, and
  stayed at 13 s or less a call. A likely cause, from one run each; other work on the
  machine was not recorded. Not tested apart.
- The feature graph in the aligned frame, the restart from the aligned scan and the
  metrics stay. Jobs and models: `outbox/bench/` (local).
- **One branch, `main`**: the `upstream-main` mirror is gone, `sync:check` and the merge use the
  remote's `upstream/main` (SYNC.md).
