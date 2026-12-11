<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# CLAUDE.md

Working notes for Claude Code in this repository. Longer references:
[CONTRIBUTING.md](CONTRIBUTING.md), [docs/development.md](docs/development.md),
[plugins/README.md](plugins/README.md), [orchestrator/README.md](orchestrator/README.md),
[docs-pilot/](docs-pilot/) (SYNC.md, DECISIONS.md, UPSTREAM-TOOLS.md).
AGENTS.md carries the same rules for other agents; keep the two in step.

## Two projects in one repo

**ScanRuler (upstream)**: a browser app (React 19, Vite 6, TypeScript, Three.js)
for measuring 3D scans against CAD. Static deploy on Cloudflare
(`wrangler.jsonc`, output `dist/`). Heavy work in module Web Workers, some in
WebAssembly (`manifold-3d`, `occt-wasm`).

**Eitri (this fork)**: turns a scan into a parametric STEP by driving the
upstream app headless with an agent, and shows the job live in a web window.

| Path | What | Owner |
|---|---|---|
| `src/core/` | numerical code (fitting, deviation, units, STEP writing), no DOM | upstream |
| `src/app/`, `src/state/`, `src/viewer/`, `src/ui/` | React app, stores, Three.js viewer | upstream |
| `src/commands/` | agent command API (what the MCP server calls) | upstream |
| `src/plugins/` | plugin extension points (`api.ts`, `registry.ts`) | upstream |
| `plugins/reverse/`, `plugins/mesh-tools/` | Reverse engineer and Mesh Tools workspaces | upstream |
| `mcp/` | separate Node package: the MCP server that drives a running app | upstream |
| `tests/`, `scripts/` | vitest suite, `e2e-*.mjs` headless-Chrome checks, repo checks | upstream |
| `orchestrator/` | Eitri pipeline, queue, MCP proxy, pilot server (Node, TS run directly) | Eitri |
| `pilot/` | Eitri pilot window (React 19 + Three.js, Vite), served on 127.0.0.1:7420 | Eitri |
| `shared/src/` | journal schema and job state shared by orchestrator and pilot | Eitri |
| `fixtures/`, `inbox/`, `outbox/`, `jobs/` | scans, queue drop folder, deliverables, job folders (local data) | Eitri |
| `.github/workflows/eitri.yml` | Eitri's CI gate, kept apart so `ci.yml` stays as upstream has it | Eitri |

The fork also carries deliberate edits in upstream files (`mcp/`, `src/`,
`plugins/`, `tests/`, `scripts/`, `public/_headers`, `docs/development.md`), so
an upstream merge can conflict there.

Remotes: `origin` is the Aito3D fork, `upstream` is CNCKitchen/ScanRuler.
`upstream-main` mirrors `upstream/main`; the work branch `main` merges from it,
never rebases (procedure in docs-pilot/SYNC.md).

**Fork rule:** Eitri code lives only in its own folders. Upstream names are known
only to `orchestrator/src/upstream-adapter/`; when the contract breaks, fix it
there. Changes to upstream files (e.g. `plugins/reverse/`, `mcp/`) are
deliberate and go in their own commits.

## Setup

Node 22.18+ (orchestrator runs `.ts` directly) and Chrome for e2e.

```bash
npm ci && npm --prefix mcp ci && npm run build      # upstream app
npm --prefix orchestrator ci
npm --prefix pilot ci && npm --prefix pilot run build
```

## Commands

```bash
npm run dev                                   # upstream app, Vite dev server
npm --prefix orchestrator run eitri -- serve  # queue on inbox/ + pilot window on :7420
npm --prefix orchestrator run eitri -- run fixtures/synthetic/block-40x20x12.stl
npm --prefix orchestrator run eitri -- run <scan> --agent mock   # no LLM, no tokens
npm --prefix orchestrator run eitri -- recover <jobId>
npm --prefix pilot run dev                    # pilot with hot reload, proxied to a running pilot server
npm --prefix orchestrator run sync:check      # after merging upstream
npm --prefix orchestrator run regress         # fixtures with the mock agent
npm --prefix orchestrator run eitri -- bench-add <jobId>   # a real job into the fixtures (quality bench)
npm --prefix orchestrator run bench -- --label v1          # benchmark of a major version: real agent, ~1 h, only when the person asks (orchestrator/README.md)
```

The pilot server on 7420 serves the **built** `pilot/dist`: after editing
`pilot/src`, run `npm --prefix pilot run build` before checking in the browser.

## Verify before handing work back

Upstream, as CI runs it (`.github/workflows/ci.yml`):

```bash
node scripts/check-plugin-boundary.mjs   # nothing outside plugins/ imports from it
node scripts/check-units.mjs             # on-screen lengths go through display units
npm test                                 # vitest, ~470 files, ~2 min
npm --prefix mcp test
npm run build                            # tsc --noEmit + vite build
npm run e2e:ci                           # needs Chrome and a build
```

Eitri (`node --test`, not vitest):

```bash
(cd pilot && npm test && npx tsc --noEmit -p .)      # tests beside the source, src/**/*.test.ts
(cd orchestrator && npm test && npm run typecheck)   # test/**/*.test.ts, ~50 s
```

- Run a single file while iterating: `npx vitest run tests/<x>.test.ts`,
  `node --test pilot/src/<x>.test.ts`, `node --test orchestrator/test/<x>.test.ts`.
- Acceptance tests needing large real scans (`ballbar.stl`, `side bracket left.stl`
  / `block-marius.stl`, …) are not in the repo and report as skipped. Expected;
  never loosen a tolerance to make a test pass.
- `orchestrator/test/e2e-mock.test.ts` fails while any file outside the Eitri
  folders is uncommitted (it checks `git status`). Commit, then rerun.
- `node scripts/e2e-<name>.mjs` against `npm run dev` runs one browser check;
  docs/development.md says which need no scan.

## Writing tests

- Upstream: `tests/<module>.test.ts`, vitest, import from `../src/...`. Many
  module names already have a test file: check before creating one.
- Pilot: `pilot/src/<module>.test.ts`, `node:test` + `node:assert/strict`,
  imports with the `.ts` extension. Three.js maths (raycasting a BoxGeometry,
  cameras) works in Node without WebGL.
- Pilot `.tsx` components: import `./testRender.ts` first (it registers a
  TypeScript loader hook), then `await import('./X.tsx')`; `render()` is
  `renderToStaticMarkup`, so only the first render is tested (no clicks,
  effects or open dialogs). Tests match markup: update them with the component.
- Orchestrator: start servers on port 0 in-process, hit them with `fetch`, close
  in `after()`; fixtures in `orchestrator/test/data`. No external network.
- Synthetic geometry built in the test beats real scans. Assert numbers and edge
  cases, not "doesn't throw".

## Rules the checks enforce

- **Plugin boundary.** Plugins talk to the app only through `src/plugins/api.ts`.
  Nothing outside `plugins/` (`src/`, `tests/`, `scripts/`) imports from it, not
  even dynamically; only `src/plugins/registry.ts` and `src/core/workerPlugins.ts`
  name it, by glob. Need the app to call a plugin: add an extension point.
- **Display units.** User-visible lengths go through `src/core/units.ts` (mm or
  inches). No `mm` in upstream UI text; a deliberate one carries a `units-ok`
  comment. The agent command API always answers in millimetres.
- **Licenses.** Permissive dependencies only (CONTRIBUTING.md section 2). Never
  GPL/LGPL/AGPL code we do not own, nor algorithms transcribed from it. Ask
  before adding any dependency, in any package.

## Style

- New files start with `// SPDX-License-Identifier: AGPL-3.0-only` (`#` in YAML,
  `<!-- -->` in Markdown/HTML, none in JSON).
- Numerical code in `src/core/` or a plugin's `core/`: no DOM, no Three.js scene
  objects in fitting or deviation maths.
- Comments say why, not what. Match the surrounding code.
- User-visible upstream changes (Reverse engineer and Mesh Tools included) get an
  entry under `## Unreleased` in `CHANGELOG.md`. Thank people by plain name, no `@`.
- Version only in root `package.json`; when it changes:
  `UPDATE_MCP_COMMANDS=1 npx vitest run tests/mcpCommands.test.ts`.
- Pilot UI strings live in `pilot/src/locale.ts` (English); orchestrator
  report wording in `orchestrator/src/locale-fr.ts` (French).
- Commit subjects: `<Area>: what changed, in plain words` with areas such as
  `Pilot`, `Eitri`, `Reverse engineer`, `Tests`.

## Gotchas

- Jobs: `jobs/<jobId>/journal.jsonl` is the source of truth (schema in
  `shared/src/journal.ts`); the pilot only reads it and writes requests to
  `jobs/<jobId>/inbox.jsonl`.
- `--agent claude` runs (regress, real jobs) cost tokens; use `--agent mock`
  unless modelling quality is what is being checked.
- `graphify-out/` is a local knowledge graph, git-ignored.
