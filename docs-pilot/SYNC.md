<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# Pulling upstream

Eitri is a fork of ScanRuler. Upstream is pulled, never pushed to. Eitri's
code lives in its own folders (`orchestrator/`, `pilot/`, `shared/`,
`fixtures/`, `inbox/`, `outbox/`, `jobs/`, `docs-pilot/`), but the fork also
carries deliberate edits in upstream files (`mcp/`, `src/`, `plugins/`,
`tests/`, `scripts/`, `public/_headers`, `docs/development.md`, among others),
each in its own commit. A merge can therefore conflict in those files; what
can break besides is upstream's behaviour, which `sync:check` checks.

Branches: `upstream-main` mirrors `upstream/main` exactly; the work branch
(`main`) merges from it, never rebases.

```bash
git fetch upstream
git switch upstream-main && git merge --ff-only upstream/main
git switch main && git merge upstream-main
npm --prefix orchestrator run sync:check        # builds upstream, then checks
npm --prefix orchestrator run eitri -- sync-pin  # once it is green
git add orchestrator/upstream.lock.json && git commit -m "Pin upstream <version>"
```

If the merge stops on conflicts, they are in the upstream files the fork
edits. Resolve each by keeping upstream's change and re-applying the fork's
edit on top (`git log upstream-main..main -- <file>` shows what the fork
changed and why), `git add` the files, `git commit` to finish the merge, then
run `sync:check` and the suites in CLAUDE.md ("Verify before handing work
back") before pinning.

`sync:check` prints, in order:

1. **upstream**: the pinned commit, the one the checkout holds, how many
   upstream commits came in since the pin and how many are not merged yet, and
   which upstream files Eitri leans on changed (`mcp/`, `plugins/reverse/app/`,
   `src/commands/`);
2. **build**: `npm ci`, `npm --prefix mcp ci`, `npm run build`;
3. **adapter contract** (`orchestrator/src/upstream-adapter/contract.ts`), on a
   live headless tab: every tool Eitri or its agent uses exists with the
   parameters it passes, the tools refused to the agent still exist under their
   names, the guides the prompt names exist, and the answers carry the fields
   Eitri reads;
4. **regression set** with the mock agent (no tokens): every fixture through
   the whole pipeline, checked against `fixtures/expectations.json` and the
   synthetic parts' known geometry, with a metrics table;
5. **test suite**;
6. **what broke**, one line each, or "all green".

Options: `--no-build`, `--offline` (no fetch), `--agent claude` (the regression
set with the real agent: costs tokens, measures modelling quality).

When the contract breaks, the fix belongs in `orchestrator/src/upstream-adapter/`
only: no other module knows upstream's names.

The pin is `orchestrator/upstream.lock.json` (commit, app and MCP versions). A
job run on another upstream version than the pin says so in its journal.

## Your own fixtures

Drop scans in `fixtures/` (git-ignored). Each is run by `eitri regress` and
expected to end `done` unless `fixtures/expectations.json` says otherwise:

```json
{
  "bracket": { "status": "done", "planes": 9, "holes": 4, "minWithinPct": 92, "profile": "impression" }
}
```

Keys: `status` (with the real agent), `mockStatus`, `mockEnv`, `planes`,
`cylinders`, `holes` (counts in the feature graph), `minWithinPct`, `profile`.

## Metrics

Every run appends a line to `jobs/metrics.jsonl`: status, criteria met or not
and which failed, share within tolerance, agent turns and sessions, tokens
(input, output, cache read, cache creation), cost where the CLI reports one,
duration, corrections tried and kept, upstream version against the pin.
`eitri regress` tables the runs it made and saves them in `outbox/regress/`.
