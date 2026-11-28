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
