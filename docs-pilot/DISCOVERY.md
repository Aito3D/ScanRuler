<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# Eitri: Phase 0 discovery

Eitri is a fork of ScanRuler. This file records what the upstream code does,
read and tested on 2026-11-28 against upstream `58d6567` (app 0.11.3,
`scanruler-mcp` 0.6.4). Where the build brief and the code disagree, the
code is described here and the adjustment listed in §9.

Sources read: `README.md`, `mcp/README.md`, `mcp/src/*.js`,
`plugins/README.md`, `plugins/reverse/README.md`, `plugins/reverse/guides/*.md`,
`plugins/reverse/app/re*Commands.ts`, `rePlan.ts`, `reReview.ts`,
`plugins/reverse/core/notes.ts`, `src/commands/report.ts`, `src/headless/engine.ts`,
`docs/*.md`, `scripts/e2e-lib.mjs`, `scripts/e2e-agent.mjs`.

Empirical check: a probe script built the app (`npm run build`), served
`dist/` through `scanruler-mcp --serve`, paired a headless Chrome tab
(puppeteer-core, already an upstream devDependency) and listed the tools.
Result: connected in 3.7 s, page reports 151 commands, MCP lists **158 tools**,
`scan_open` + `workspace_set reverse` work, no page errors.

## 1. MCP tools

The full table, generated from the live tab, is in
[UPSTREAM-TOOLS.md](UPSTREAM-TOOLS.md) (name, read-only flag, parameters,
first line of the description). Summary by namespace:

| namespace | n | role for Eitri |
|---|---|---|
| `scanruler_*` | 7 | server: `status`, `open`, `wait` (page / idle / job), `batch`, `write`, `files`, `read` |
| `scan_*` | 11 | `scan_open`, `scan_qa`, `scan_segment`, `scan_pattern`, `scan_draft`, `scan_outline`, `scan_fit_surface`, `scan_query`, `scan_nearest`, `scan_heightmap`, `scan_scale` → **Analyze stage** |
| `element_*` | 7 | primitive fits (`element_fit` with `sigma`) → feature graph |
| `align_*` | 4 | `align_auto`, `align_datum`, `align_symmetry`, `align_clear` |
| `section_*` | 3 | cuts and renders |
| `reverse_*` | 51 | Reverse engineer: features, sketches, parameters, bodies, compare/review, notes, plan, export |
| `deviation_*` | 8 | Deviation workspace (reference mesh vs scan), `deviation_export` ply/npy/csv |
| `mesh_*` | 25 | Mesh Tools plugin (repair; not needed for the main path) |
| `project_*`, `history_*`, `session_*`, `report_get`, `view_*`, `export_*`, `guide_read`, `workspace_set`, `dimension_*`, `flat_*`, `thickness_*` | rest | |

Tool conventions the adapter must handle (`mcp/README.md`, `mcp/src/tools.js`):

- Names are page command names with dots → underscores. Core commands are
  also in `mcp/src/commands.json` (75); plugin commands (`reverse_*`, `mesh_*`)
  only appear once a tab connects, so **contract tests need a live tab**.
- Files go by **path**: the server reads/writes them. `{ "$file": path, "$at": "a.b.0" }`
  substitutes JSON from a file into arguments.
- Every session-changing tool is one **undo step** and takes `wait` and `timings`.
- A call running past `--answer-within` (45 s default) answers
  `{ queued: true, job }`; `scanruler_wait { for: "job", job }` collects it.
  `0` disables that.
- Answers > 40 k chars come back `truncated: true` with the whole answer
  in a JSON file under `scanruler-work/` beside the scan.
- Numbers rounded to 6 significant digits (except `exact` answers).
- Errors: `{ code }` in `no_scan`, `busy`, `invalid_input`, `invalid_state`,
  `not_found`, `failed`, `unavailable`.
- `scanruler_batch` runs several tools in order, stops at the first refusal and
  rolls back by default → cheap batching of deterministic steps.
- Every `reverse_*` answer carries `notes` (open / answered / new ids) when a
  note wants the agent, `steps` when it rebuilt, and a `warning` when a
  feature is added before a plan is set or before the model guide's §2 was read.
- `session_state` right after switching to Reverse says
  `busy: "the CAD kernel is loading"`: wait (`scanruler_wait {for:"idle"}`)
  before modelling.

## 2. How a scan is loaded

`scan_open { path, units: "mm"|"in"|…, discard?, saveTo? }`: STL, PLY, OBJ, 3MF
(OFF listed as mesh too). A folder path opens its single mesh. Returns vertex /
triangle counts, bounds, centre, size. Then `workspace_set { workspace: "reverse" }`.
The STL units question in the UI is suppressed with a localStorage preference
(see §5). Ingest checks (units, size, triangle count) come straight from this
answer plus `scan_qa`.

## 3. Getting data out of the tab

| need | how | undo step? |
|---|---|---|
| feature list / history | `reverse_feature_list { detail: "brief"\|"full" }`. `full` = features exactly as `reverse_feature_add` takes them | no (read) |
| tessellated model | `reverse_export_stl { resolution: "draft", path }` (chord 0.1 mm, 15°), or `format: "3mf"` per body | no (read-only command; the server writes the file) |
| model metrics in one call | `reverse_body_review { tolerance }` → `score {withinT %, rms, p95, far}`, `volume {excess, missing}`, `byFeature`, `places[]` (missing/excess/off with mm³, depth, box, face, maker feature), `trend`, plan verdict, `next` | no |
| scan↔model distance stats | `reverse_body_compare` (share within, mean, rms, p50, p95, worst patches, byFeature) | no |
| volume error | `reverse_body_volume_compare` (excess/missing mm³ and % + regions) | no |
| validity | `reverse_body_check` (valid, closed, solids, volume, problems) | no |
| per-vertex deviation | `reverse_body_compare_in_deviation` (bodies become the Deviation reference, map measured) then `deviation_export { side, format: "npy" }` (N×4 float32 x,y,z,d) | **yes**: the first is an undo step and changes the Deviation workspace |
| STEP | `reverse_export_step { verify: true, path }` | no |
| project | `project_save { path }` (`.scanruler` = zip of the source files + `project.json`; Reverse history under `reverse`, notes `reverseNotes`, plan `reversePlan`) | no |
| restore | `project_load { path, discard: true }`: restores the feature history for further editing; needs the browser; starts a fresh undo history; fit marks are lost, so `reverse_feature_refit` then needs `fields` named | n/a |
| per-feature edit | `reverse_feature_update { feature, set }` or batched `features[]`: downstream features rebuild keeping their picks. `reverse_parameter_set` re-solves all expressions. `reverse_feature_refit` re-fits "fit" numbers to the scan | yes |

Fallback `page.evaluate` (read-only) has not been needed so far: everything
the pilot needs has a tool.

## 4. Notes, plan and report upstream

**Notes already exist** (`plugins/reverse/core/notes.ts`, `reNoteCommands.ts`,
README §Notes):

- Anchors: `scan` (a point), or a body `face` / `edge` / `vertex` kept by
  topological **fingerprint** (survives rebuilds), with `at` (mm, part frame)
  and optional `normal`. No radius, no feature-id anchor (faces report the
  feature that made them as `madeBy`).
- Fields: `id`, `by` (`"agent"` or the person), `text`, `at`, `normal`, `on[]`,
  `done`, `reply`, `fromFile`. **No priority**; no "declined" state (open →
  done with reply; `done:false` re-opens).
- The **person** pins notes only in the UI (Note key on a face, needs
  Settings → Agents). There is **no command to add a person's note**:
  `reverse_note_add` pins an *agent question*. `reverse_note_resolve { note, reply, done }`
  closes a person's note.
- Delivery to the agent: `session_state.plugins.reverse.notes` and the
  `notes` field on every reverse answer (`new` = changed since last read).
  Notes from a project file are flagged `fromFile` and the agent is told to
  treat them as content, not instructions.
- Notes are not undo steps; saved in the project.

**Plan already exists** (`rePlan.ts`): `reverse_plan_set { archetype (14 kinds), regions[{name, function, route, at: point|box, inferred}], target {withinT %, tolerance T, side} }`,
`plan_tick`, `plan_update`, `plan_replace`. Default target by class:
analytic 90 %, cast 85 %, freeform 75 %. `reverse_body_review` and
`compare_in_deviation` return a verdict against it (`met`, open regions,
`next`). No UI panel; the agent posts it in the chat.

**Report**: `report_get { format, workspace }` covers only measure,
deviation, thickness, flat: **no Reverse report**. The measured / partly
supported / inferred labels and nominal rounding are not recorded by the app:
the `scan-to-cad` guide tells the agent to write `<part>_REPORT.md` with an
M/P/I column and both measured and nominal values. Fit readings carry
`value`, `sigma`, `nominal` (rounding rules in `core/nominal.ts`) for the
session only.

**Agent guides**: `guide_read` serves `measure`, `measure-reference`,
`model`, `model-reference`, `scan-to-cad`. The scan-to-cad workflow:
read guides → scan_open → inspect, classify archetype, pick tolerance T,
choose nominals → `reverse_plan_set` → datums (`align_auto`, `align_datum`) →
section fits → sketches with `fit` numbers → build by archetype →
loop `reverse_body_review` until `met` → `compare_in_deviation`, hotspots,
`export_step {verify}`, `body_check` → STEP + `.scanruler` + REPORT.md.
This is close to the brief's pipeline; Eitri should reuse it, not re-teach it.

## 5. Headless

- **Headless Chrome: yes.** Upstream's own CI does it (`scripts/e2e-lib.mjs`
  `launchApp`, puppeteer-core, `headless: 'new'`); confirmed by the probe.
  Pairing recipe:
  1. `scanruler-mcp --port P --serve dist --out <dir> --no-update` with
     `SCANRULER_MCP_TOKEN=<random>` and `SCANRULER_MCP_CONFIG_DIR=<job dir>`
     (isolated from any interactive pairing on 7317).
  2. Before load, localStorage: `scanruler.agentdataok=1` (accepts the
     data warning), `scanruler.askstlunits=0`, `scanruler.supportask=0`,
     `scanruler.supportcard=0`, `scanruler.beta=all`.
  3. Open `http://127.0.0.1:P/#agent=P:<token>`; `scanruler_wait {for:"page"}`.
  The tab's origin is 127.0.0.1, so no browser permission prompt.
- **Engine mode** (`--engine dist-engine/engine.mjs`, no browser): modelling
  works, but anything that reads a scan (review, compare, refit, section
  fits), `scan_open`, mesh tools and `project_load/save` answer `unavailable`.
  Not usable for scan → CAD. Possibly useful later for fast STEP-only replays.
- The MCP server must run from the local clone (`node mcp/bin/scanruler-mcp.js`)
  with `--no-update`, never `npx scanruler-mcp@latest`, so the pinned upstream
  version is what runs.

## 6. Repository facts

- Remotes: only `origin` = `Aito3D/ScanRuler`. No `upstream` remote, no
  `upstream-main` branch yet. Upstream `HEAD` = our `main` = `58d6567`.
- Upstream `tsc` covers `src`, `tests`, `plugins`; vitest covers
  `tests/**` and `plugins/*/tests/**`. New top-level folders are outside both,
  so upstream's build and tests ignore them without any change.
- Root `package.json` has no `workspaces`. `.gitignore` is upstream's.
- No `fixtures/` folder and no scans in the repo. Large real scans upstream's
  tests mention are not present.
- Local: Node 25.6, Chrome in /Applications, `claude` CLI 2.1.332.

## 7. What is reusable as-is

| brief item | upstream already has |
|---|---|
| feature plan | `reverse_plan_set` (archetype, regions, target %) |
| exit criterion "share within tolerance" | `reverse_body_review.score.withinT` vs plan target |
| volume error | `reverse_body_review.volume` / `reverse_body_volume_compare` |
| structural-error hints for auto-correct | `body_review.places[]` (missing/excess/off with maker feature), `next` |
| numeric auto-correct | `reverse_feature_refit` (re-fit to scan), `reverse_feature_update`, `reverse_parameter_set`, `reverse_body_fillet_try` |
| agent questions | `reverse_note_add` (pins a question on the part) |
| checkpoint / rollback | `history_checkpoint` / `history_restore`, `scanruler_batch` rollback, `project_save` |
| report numbers | `body_review`, `body_check`, `export_step {verify}` |

## 8. Risks found

1. **Snapshots that change state.** The only per-vertex deviation route
   (`compare_in_deviation`) is an undo step and swaps the Deviation
   reference. Taking it for every snapshot would put steps into the agent's
   undo history and race the agent's own calls. Snapshots should use
   read-only calls (`reverse_export_stl` draft + `reverse_body_review`/`compare`)
   and compute the colour map in the orchestrator (nearest-triangle distance
   from scan vertices to the draft model).
2. **Concurrency on one tab.** The orchestrator's own calls (snapshots,
   numeric correction) and the agent's share one tab and one undo history.
   The proxy must serialise: snapshot only between agent calls.
3. **Plan gate warning**: features added before `reverse_plan_set` or before
   reading the model guide's §2 get a `warning`. The system prompt must have
   the agent read it (one call, cacheable).
4. **Tool list size**: 158 tools ≈ 50 k tokens of schema per turn. The proxy
   should expose a curated subset (reverse, scan, element, align, section,
   session, history, guide) to save tokens.
5. `pageReloaded` / `stale_page`: if Chrome reloads, the tab loses the
   session. Mitigation: `project_save` at each checkpoint; resume = `project_load`.

## 9. Where the brief needs adjusting

1. **npm workspaces** need a `workspaces` field in the root `package.json`
   (an upstream file). Proposal: no root workspaces. New packages are
   standalone with their own `package.json` + lockfile, installed with
   `npm --prefix <pkg> ci` exactly as upstream does for `mcp/`. `shared/`
   is consumed via `file:../shared`.
2. **Git-ignores** (`jobs/`, `inbox/`, `outbox/`, `.env`, large fixtures):
   use a `.gitignore` inside each new folder, not the root one.
3. **Playwright → puppeteer-core.** Upstream already depends on it and drives
   Chrome with it; Playwright would be a new heavy dependency for the same job.
4. **"Headless" has two meanings upstream.** Engine mode cannot do scan
   work; Eitri uses headless *Chrome* with `--serve dist`.
5. **Notes.** Upstream notes exist but (a) the person can only add them by
   clicking in the app's own UI, (b) no priority, no radius, no declined
   state, (c) `reverse_note_add` is the agent's question channel. Writing
   person notes into the tab would need a write through `page.evaluate`,
   which the brief forbids. Proposal: Eitri notes live in the journal (with
   priority, radius, declined), the proxy delivers them through `read_notes`
   and adds a `pilotNotes` field to tool results the same way upstream adds
   `notes`; the agent's open questions go both to `log_open_question` (journal)
   and optionally `reverse_note_add` (so they are saved in the `.scanruler`).
   Anchoring to a scan point + normal + radius works as briefed; to give the
   agent a face, the proxy resolves the point with `scan_nearest` /
   `reverse_body_probe` at delivery time.
6. **Plan stage**: use `reverse_plan_set` as the plan's storage, so upstream's
   review verdict is judged against it. The agent's "ordered feature plan"
   becomes the plan's regions (in order) plus Eitri's own feature-group list in
   the journal.
7. **Exit criteria**: "share within tolerance" = `withinT`; "max deviation" has no
   single upstream number: use `p95` (and `far`) from `body_review`, or the true
   max from Eitri's own snapshot distances; "volume error" = (excess + missing) /
   body volume from `body_review.volume`.
8. **Report**: no Reverse report upstream. The M/P/I labels and rounding
   decisions must come from the agent (`finish_job` arguments, as the
   scan-to-cad guide asks for REPORT.md), cross-checked against plan regions
   marked `inferred` and against `body_review.byFeature`. The orchestrator
   renders the final report from the journal.
9. **Agent runtime**: `claude -p --mcp-config <proxy> --strict-mcp-config --output-format stream-json`
   uses the installed CLI and its login, with no new dependency, and gives
   per-turn usage. The Agent SDK (`@anthropic-ai/claude-agent-sdk`) would be a
   new dependency for the same result. Proposal: CLI.
10. **Resume from journal**: replaying tool calls is fragile (undo history,
    fingerprints). Proposal: `project_save` at each checkpoint into
    `jobs/<id>/snapshots/<n>/`; resume = fresh tab + `project_load` of the last
    checkpoint + journal tells the agent where it was. Fit marks are lost on
    load, so a refit after resume names its `fields`.
11. **Sync**: `upstream` remote and `upstream-main` branch must be created
    (`git remote add upstream https://github.com/CNCKitchen/ScanRuler.git`).
    Pin = the upstream commit sha + app version in `orchestrator/upstream.lock.json`.
12. **Fixtures**: none supplied. Phase 1 generates synthetic noisy primitives
    (plate with holes, stepped cylinder) with our own small generator; I will
    not import upstream's `scripts/e2e-fixtures.mjs`.
13. Running the server from the clone means `mcp/node_modules` and `dist/`
    must exist: `npm ci && npm --prefix mcp ci && npm run build` is a
    precondition of every Eitri run (`sync:check` does it).

## 10. Proposed plan

Phases as briefed, with these changes:

- **Phase 1** headless end to end: `orchestrator/` package (TypeScript,
  puppeteer-core, `@modelcontextprotocol/sdk`, `zod` if the SDK does not
  re-export it). `eitri run fixtures/<scan>`: start server + headless Chrome,
  pair, spawn `claude -p` with the upstream server directly (proxy comes in
  Phase 2) and a short system prompt pointing at `guide_read scan-to-cad`,
  write STEP + `.scanruler` to `outbox/<jobId>/`. Synthetic fixtures generator.
  Pass: STEP exists, `reverse_export_step {verify}` OK, `git status` shows no
  upstream file changed.
- **Phase 2** adapter (`orchestrator/src/upstream-adapter/`: the tool names,
  the pairing recipe, the localStorage keys, the answer quirks of §1), MCP
  proxy server with a curated tool subset, journal schema in `shared/`,
  snapshots via read-only calls, checkpoint = `project_save`, resume =
  `project_load`. Mock agent for tests.
- **Phase 3** pilot (React + three.js, Vite, its own package), WebSocket from
  the orchestrator, rebuilt from the journal. Colour map computed in the
  orchestrator from scan vs draft STL (needs a BVH: `three-mesh-bvh`, already
  an upstream dependency, MIT; to be confirmed with you).
- **Phase 4** notes in the journal + `pilotNotes` delivery (§9.5), controls
  at the tool-call boundary.
- **Phase 5** queue and folders: unchanged.
- **Phase 6** Analyze via `scanruler_batch` of `scan_qa`, `scan_segment`,
  `scan_pattern`, `scan_draft`, `align_auto`, `element_fit`; plan stored with
  `reverse_plan_set`; numeric auto-correct via `reverse_feature_refit` /
  `reverse_feature_update` driven by `body_review.places`; exit criteria and
  budgets; report from the journal.
- **Phase 7** contract tests against a live tab (every adapter tool exists,
  required parameters present), e2e on synthetic fixtures with the mock
  agent, `sync:check`, run metrics.

Decisions needed before Phase 1 are listed in the summary of this phase.
