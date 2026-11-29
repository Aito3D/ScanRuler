// SPDX-License-Identifier: AGPL-3.0-only
// Worker thread for the pilot window's heavy work, off the main event loop that
// serves the agent's proxy: the scan as an indexed mesh, or one snapshot's
// deviation map. Each is written to a file, atomically.
import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { parentPort, workerData } from 'node:worker_threads'
import { decodeMesh, encodeMesh, loadScanMesh, signedDeviation, type Pose } from './mesh.ts'

type Task = { kind: 'scan'; scanPath: string; outPath: string } | { kind: 'deviation'; scanMeshPath: string; modelPath: string; pose: Pose | null; outPath: string }
const task = workerData as Task
let bytes: Buffer
if (task.kind === 'scan') {
  bytes = encodeMesh(loadScanMesh(task.scanPath))
} else {
  const d = signedDeviation(decodeMesh(readFileSync(task.scanMeshPath)).positions, task.pose, readFileSync(task.modelPath))
  bytes = Buffer.from(d.buffer, d.byteOffset, d.byteLength)
}
writeFileSync(`${task.outPath}.part`, bytes)
renameSync(`${task.outPath}.part`, task.outPath)
parentPort?.postMessage('done')
