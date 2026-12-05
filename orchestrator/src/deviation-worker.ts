// SPDX-License-Identifier: AGPL-3.0-only
// Worker thread for the pilot window's heavy work, off the main event loop that
// serves the agent's proxy: the scan as an indexed mesh, one snapshot's
// deviation map, or which region each scan vertex belongs to. Each is written to a file, atomically.
import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { parentPort, workerData } from 'node:worker_threads'
import { decodeMesh, encodeMesh, loadScanMesh, signedDeviation, type Pose } from './mesh.ts'
import { membership } from './core/regions.ts'
import type { ScanRegion } from '../../shared/src/journal.ts'

type Task = { kind: 'scan'; scanPath: string; outPath: string } | { kind: 'deviation'; scanMeshPath: string; modelPath: string; pose: Pose | null; outPath: string }
  | { kind: 'regions'; scanMeshPath: string; regionsPath: string; band: number; outPath: string }
const task = workerData as Task
let bytes: Buffer
if (task.kind === 'scan') {
  bytes = encodeMesh(loadScanMesh(task.scanPath))
} else if (task.kind === 'regions') {
  const mesh = decodeMesh(readFileSync(task.scanMeshPath))
  const ids = membership(mesh.positions, mesh.index, JSON.parse(readFileSync(task.regionsPath, 'utf8')) as ScanRegion[], task.band)
  bytes = Buffer.from(ids.buffer, ids.byteOffset, ids.byteLength)
} else {
  const d = signedDeviation(decodeMesh(readFileSync(task.scanMeshPath)).positions, task.pose, readFileSync(task.modelPath))
  bytes = Buffer.from(d.buffer, d.byteOffset, d.byteLength)
}
writeFileSync(`${task.outPath}.part`, bytes)
renameSync(`${task.outPath}.part`, task.outPath)
parentPort?.postMessage('done')
