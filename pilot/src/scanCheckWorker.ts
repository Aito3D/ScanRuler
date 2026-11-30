// SPDX-License-Identifier: AGPL-3.0-only
// Checks a scan picked to be sent, off the main thread: a scan of millions of triangles takes seconds.
import { checkScan, type ScanCheck } from './scanCheck.ts'

export type CheckReply = { id: number; check: ScanCheck | null } | { id: number; error: string }

self.onmessage = async (e: MessageEvent<{ id: number; file: File }>) => {
  const { id, file } = e.data
  try {
    ;(self as unknown as Worker).postMessage({ id, check: checkScan(file.name, await file.arrayBuffer()) } satisfies CheckReply)
  } catch (err) {
    ;(self as unknown as Worker).postMessage({ id, error: err instanceof Error ? err.message : String(err) } satisfies CheckReply)
  }
}
