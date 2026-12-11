<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# A benchmark run at every major version

**Why.** To see whether Eitri gets more efficient from one version to the next,
and which tool or stage moved.

**Approved 2026-12-11.** One run of each scan per version (first set at three, lowered
the same day), about 1 h and $19 API equivalent on the subscription; more with `--runs`,
the middle result then compared. Started only when the person asks.

**Command.** `npm --prefix orchestrator run bench -- --label v1 [--runs 1]`. It runs
`Mesh_Project_20261128213703`, `Support_camera` and `Mesh_Project_20260921111303`, one
job at a time (two at once would slow each other), through `regress`.

**Kept.** `orchestrator/bench/<label>.json`, in git, small and without paths from the
machine: label, commit, app version, date, settings, a fingerprint of each scan and its
brief, and per run: the result (within, p99, volume error, features), total time, time
to the first close model, readings before it, cost, tokens, turns, machine load, time per
stage, and per tool its calls, calls inside groups, total and slowest time, failures and answer
size. The jobs stay whole in
`outbox/bench/`, local, so a person can judge the models by eye, every version in one pilot window.

**Shown.** Per scan, per stage and per tool, the middle value beside the previous
version's. *better* or *worse* is said only when the two versions' runs do not overlap;
otherwise the difference is within their spread. Changed settings, model or scans are
listed first.

**Rules.**
- Saved after every run. The same command again goes on where it stopped, if neither the
  commit nor the settings changed. A run ended by the subscription's limit is not kept.
- A failed run is counted and shown, and left out of the middle values.
- A carried-on job (lost connection) counts whole, from its journal.

**Approaches.** Chosen: read the journals, which already hold every call. Set aside: new
logging in the proxy (the same facts twice); extending `regress --compare` (one run, no
stages or tools, and its saved files hold local paths).

**Limits.** A grouped call is timed as a whole. The journal keeps 16,000 characters of
an answer, so sizes are a floor. Three runs against three can fall apart by chance (one
time in ten for a given line).
