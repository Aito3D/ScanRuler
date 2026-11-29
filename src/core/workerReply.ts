// SPDX-License-Identifier: AGPL-3.0-only
// Its own module so a worker's bundle takes nothing of the page's side.

/** A worker's answer to the page — called inside the worker. The buffers in
 *  `transfer` are handed over rather than copied. */
export function reply(msg: unknown, transfer: Transferable[] = []): void {
  ;(self as unknown as Worker).postMessage(msg, transfer)
}
