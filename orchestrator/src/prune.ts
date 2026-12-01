// SPDX-License-Identifier: AGPL-3.0-only
// Room given back once a job's result is accepted: a snapshot's project holds the whole scan (~50 MB), and a
// validation's model and deviation map are read once. 35 real jobs held 28 GB, 15 of it snapshot projects.
import { rmSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { jobState, type Journal } from './journal.ts'
import { keptSnapshots } from '../../shared/src/jobState.ts'

/** Deletes the job's validation files and its snapshot projects, but the result's, the last, and the first of each
 *  run: any snapshot can still be taken as the result, its project replayed from that first one (rebuild.ts). */
export function pruneJob(journal: Journal, jobDir: string): number {
  rmSync(join(jobDir, 'validations'), { recursive: true, force: true })
  const events = journal.events()
  const s = jobState(events)
  const project = new Map(keptSnapshots(events).map((e) => [e.seq, e.data.project]))
  const keep = new Set([s.lastResult?.project, s.lastProject?.project])
  const own = resolve(jobDir, 'snapshots') + sep
  let first = true
  let dropped = 0
  for (const e of events) {
    // A replay never crosses a run's start or an app reloaded after a crash: each keeps its own first project.
    if (e.type === 'job.started' || e.type === 'job.recovered') first = true
    const path = e.type === 'snapshot.created' ? project.get(e.seq) : null
    if (!path) continue
    if (first || keep.has(path) || !resolve(path).startsWith(own)) first = false
    else {
      rmSync(path, { force: true })
      // Journalled: the window and rebuild.ts read which projects are still there.
      journal.append('snapshot.project_dropped', { n: (e as { data: { n: number } }).data.n })
      dropped++
    }
  }
  return dropped
}
