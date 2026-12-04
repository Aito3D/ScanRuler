// SPDX-License-Identifier: AGPL-3.0-only
// The heavy mesh work (the scan as an indexed mesh, a deviation map, the region of each vertex), run in a
// worker thread so the event loop serving the agent's proxy never waits on it,
// each result written once to a file. Concurrent asks for one file share the run.
import { existsSync, statSync } from 'node:fs'
import { Worker } from 'node:worker_threads'
import type { Pose } from './mesh.ts'

export type MeshTask = { kind: 'scan'; scanPath: string } | { kind: 'deviation'; scanMeshPath: string; modelPath: string; pose: Pose | null }
  | { kind: 'regions'; scanMeshPath: string; regionsPath: string; band: number }

const pending = new Map<string, Promise<string>>()
/** Why a file could not be made, with its inputs as they were: asked again (the window scrubbing), it fails at once
 *  instead of spawning another worker to fail the same way, until an input changes (a missing file appears). */
const failed = new Map<string, { inputs: string; error: Error }>()
const inputsOf = (task: MeshTask) =>
  JSON.stringify([task, ...(task.kind === 'scan' ? [task.scanPath] : [task.scanMeshPath, task.kind === 'regions' ? task.regionsPath : task.modelPath]).map((p) => {
    const st = statSync(p, { throwIfNoEntry: false })
    return st ? `${st.size}:${st.mtimeMs}` : null
  })])

/** Runs at most `n` tasks at once, the rest in turn as they were asked. */
export function limiter(n: number) {
  let active = 0
  const waiting: (() => void)[] = []
  return async <T>(task: () => Promise<T>): Promise<T> => {
    while (active >= n) await new Promise<void>((go) => waiting.push(go))
    active++
    try {
      return await task()
    } finally {
      active--
      waiting.shift()?.()
    }
  }
}

// Each worker holds a scan and a model in memory and takes a core: scrubbing a long job asks for many maps at once.
const inTurn = limiter(2)

export function made(outPath: string, task: MeshTask): Promise<string> {
  if (existsSync(outPath)) return Promise.resolve(outPath)
  const inputs = inputsOf(task)
  const was = failed.get(outPath)
  if (was?.inputs === inputs) return Promise.reject(was.error)
  let run = pending.get(outPath)
  if (!run) {
    run = inTurn(
      () =>
        new Promise<string>((done, fail) => {
          const w = new Worker(new URL('./deviation-worker.ts', import.meta.url), { workerData: { ...task, outPath } })
          w.once('error', fail)
          w.once('exit', (code) => (code === 0 ? done(outPath) : fail(new Error(`mesh worker exited ${code}`))))
        }),
    )
      .catch((e: Error) => {
        failed.set(outPath, { inputs, error: e })
        throw e
      })
      .finally(() => pending.delete(outPath))
    pending.set(outPath, run)
  }
  return run
}

/** Every run still going, for a clean shutdown. */
export const runningMeshTasks = () => [...pending.values()]
