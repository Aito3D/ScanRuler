// SPDX-License-Identifier: AGPL-3.0-only
// The heavy mesh work (the scan as an indexed mesh, a deviation map), run in a
// worker thread so the event loop serving the agent's proxy never waits on it,
// each result written once to a file. Concurrent asks for one file share the run.
import { existsSync } from 'node:fs'
import { Worker } from 'node:worker_threads'
import type { Pose } from './mesh.ts'

export type MeshTask = { kind: 'scan'; scanPath: string } | { kind: 'deviation'; scanMeshPath: string; modelPath: string; pose: Pose | null }

const pending = new Map<string, Promise<string>>()

export function made(outPath: string, task: MeshTask): Promise<string> {
  if (existsSync(outPath)) return Promise.resolve(outPath)
  let run = pending.get(outPath)
  if (!run) {
    run = new Promise<string>((done, fail) => {
      const w = new Worker(new URL('./deviation-worker.ts', import.meta.url), { workerData: { ...task, outPath } })
      w.once('error', fail)
      w.once('exit', (code) => (code === 0 ? done(outPath) : fail(new Error(`mesh worker exited ${code}`))))
    }).finally(() => pending.delete(outPath))
    pending.set(outPath, run)
  }
  return run
}

/** Every run still going, for a clean shutdown. */
export const runningMeshTasks = () => [...pending.values()]
