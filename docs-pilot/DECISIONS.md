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
