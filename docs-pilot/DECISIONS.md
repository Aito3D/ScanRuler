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
