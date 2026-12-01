// SPDX-License-Identifier: AGPL-3.0-only
// A snapshot taken between two saved projects has a STEP but no project, so it could not be the job's result.
// Its project is made again: the nearest earlier project still on disk, and the agent's changes after it replayed.
import { existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import type { JournalEvent } from './journal.ts'
import { keptSnapshots } from '../../shared/src/jobState.ts'
import { agentMayCall, changesModel, replayOnProject, startUpstream, toolsByName, type Upstream } from './upstream-adapter/index.ts'

type Call = { tool: string; args: Record<string, unknown> }

/** What to replay to reach snapshot `n`: the latest earlier snapshot whose project is there, and the agent's
 *  changing calls after it. A correction pass carries the model on (it opens the result its run ended with, the
 *  model as it stood then), or starts from the snapshot taken as the result. A fresh run starts from the scan
 *  and an app reloaded mid-run from elsewhere: no replay crosses those (thrown). The outbox project is never
 *  loaded: a later run writes over it. */
export function replayPlan(events: JournalEvent[], n: number, has: (path: string) => boolean, changes: (tool: string, args: Record<string, unknown>) => boolean): { fromN: number; from: string; calls: Call[] } {
  const target = keptSnapshots(events).find((s) => s.data.n === n)
  if (!target) throw new Error(`no snapshot ${n}`)
  let base: { n: number; project: string } | null = null
  let broken: string | null = null
  let calls: Call[] = []
  /** Where the next correction pass starts: the run's end (the chain goes on), or a chosen snapshot. */
  let resultFrom: 'end' | number | null = null
  const from = (snap: JournalEvent<'snapshot.created'> | undefined, why: string) => {
    base = snap?.data.project && has(snap.data.project) ? { n: snap.data.n, project: snap.data.project } : null
    broken = base ? null : why
    calls = []
  }
  const snaps = events.filter((e): e is JournalEvent<'snapshot.created'> => e.type === 'snapshot.created')
  for (const e of events) {
    if (e.seq >= target.seq) break
    if (e.type === 'snapshot.created') {
      const s = e as JournalEvent<'snapshot.created'>
      if (s.data.project && has(s.data.project)) from(s, '')
    } else if (e.type === 'job.finished') resultFrom = 'end'
    else if (e.type === 'job.result_chosen') resultFrom = (e as JournalEvent<'job.result_chosen'>).data.n
    else if (e.type === 'job.started') {
      const mode = (e as JournalEvent<'job.started'>).data.mode
      if (mode !== 'correction' || resultFrom === null) from(undefined, 'a fresh run began from the scan')
      else if (resultFrom !== 'end') {
        const k = resultFrom
        from([...snaps].reverse().find((x) => x.seq < e.seq && x.data.n === k), `snapshot ${k}, the chosen result, has no project`)
      }
    } else if (e.type === 'job.recovered') {
      const k = (e as JournalEvent<'job.recovered'>).data.fromSnapshot
      from([...snaps].reverse().find((x) => x.seq < e.seq && x.data.n === k), 'a run was recovered from the scan')
    } else if (e.type === 'tool.result' && (e as JournalEvent<'tool.result'>).data.text.includes('Eitri restarted the app')) from(undefined, 'the app was reloaded mid-run')
    else if (e.type === 'tool.called') {
      const c = (e as JournalEvent<'tool.called'>).data
      const args = (c.args ?? {}) as Record<string, unknown>
      if (c.by === 'agent' && agentMayCall(c.tool) && changes(c.tool, args)) calls.push({ tool: c.tool, args })
    }
  }
  const b = base as { n: number; project: string } | null
  if (!b) throw new Error(`snapshot ${n}: no project to start from${broken ? ` (${broken} after the last one)` : ''}`)
  return { fromN: b.n, from: b.project, calls }
}

/** Only what the snapshot names of each feature: the replay must give the same list. */
const outline = (features: unknown) => JSON.stringify(Array.isArray(features) ? features.map((f: { name?: unknown; status?: unknown }) => [f?.name, f?.status]) : features)

/** Makes snapshot `n`'s project in its folder, headless; returns its path. */
export async function rebuildSnapshotProject(events: JournalEvent[], n: number, start: (o: { outDir: string }) => Promise<Upstream> = startUpstream): Promise<string> {
  const target = keptSnapshots(events).find((s) => s.data.n === n)
  if (!target) throw new Error(`no snapshot ${n}`)
  // The snapshot's folder as the app's output: it writes only there (and where it opened a project from).
  const up = await start({ outDir: target.data.dir })
  try {
    const byName = await toolsByName(up)
    const plan = replayPlan(events, n, existsSync, (tool, args) => changesModel(tool, args, byName))
    const to = join(target.data.dir, 'project.scanruler')
    const features = await replayOnProject(up, plan.from, plan.calls, to)
    if (outline(features) !== outline(target.data.features)) {
      rmSync(to, { force: true })
      throw new Error(`snapshot ${n}: replaying ${plan.calls.length} change(s) on snapshot ${plan.fromN}'s project did not give the same features`)
    }
    return to
  } finally {
    await up.close()
  }
}
