// SPDX-License-Identifier: AGPL-3.0-only
// What every window shows whichever job it follows (the job list, the queue,
// the billing), sent by the server when it changes over one socket for the
// page, opened by the first reader and kept, reconnecting when it drops.

type Reader = (data: unknown) => void
const readers = new Map<string, Set<Reader>>()
const last = new Map<string, unknown>()
let ws: WebSocket | null = null

function open() {
  if (ws) return
  ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws?live=1`)
  ws.onmessage = (m) => {
    let msg: { type?: string; data?: unknown }
    try {
      msg = JSON.parse(String(m.data))
    } catch {
      return
    }
    if (typeof msg.type !== 'string') return
    last.set(msg.type, msg.data)
    readers.get(msg.type)?.forEach((f) => f(msg.data))
  }
  ws.onclose = () => {
    ws = null
    setTimeout(open, 1500)
  }
}

/** Calls `f` with the latest `type` the server sent, now if there is one, and at each change; returns the unsubscribe. */
export function onLive<T>(type: 'jobs' | 'queue' | 'billing', f: (data: T) => void): () => void {
  const set = readers.get(type) ?? new Set()
  readers.set(type, set)
  set.add(f as Reader)
  if (last.has(type)) f(last.get(type) as T)
  open()
  return () => void set.delete(f as Reader)
}
