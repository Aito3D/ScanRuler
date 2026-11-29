// SPDX-License-Identifier: AGPL-3.0-only
// node --test pilot/src/live.test.ts
import assert from 'node:assert/strict'
import { mock, test } from 'node:test'

/** A socket that only records: the test plays the server. */
class FakeSocket {
  static all: FakeSocket[] = []
  url: string
  onmessage: ((m: { data: unknown }) => void) | null = null
  onclose: (() => void) | null = null
  constructor(url: string) {
    this.url = url
    FakeSocket.all.push(this)
  }
  send(type: string, data: unknown) {
    this.onmessage?.({ data: JSON.stringify({ type, data }) })
  }
}
const g = globalThis as unknown as { WebSocket: unknown; location: unknown }
g.WebSocket = FakeSocket
g.location = { protocol: 'http:', host: 'pilot.test:7420' }
// The module keeps one socket for the page: imported once the fakes are in place.
const { onLive } = await import('./live.ts')

test('one socket for the page, each reader called with its own type, the latest given to newcomers at once', () => {
  const jobs: unknown[] = []
  const queue: unknown[] = []
  const offJobs = onLive('jobs', (d) => jobs.push(d))
  onLive('queue', (d) => queue.push(d))
  assert.equal(FakeSocket.all.length, 1)
  const ws = FakeSocket.all[0]
  assert.equal(ws.url, 'ws://pilot.test:7420/ws?live=1')
  ws.send('jobs', [1])
  ws.send('queue', { paused: null })
  ws.send('jobs', [1, 2])
  assert.deepEqual(jobs, [[1], [1, 2]])
  assert.deepEqual(queue, [{ paused: null }])
  const late: unknown[] = []
  onLive('jobs', (d) => late.push(d))
  assert.deepEqual(late, [[1, 2]], 'the last list, without waiting')
  const none: unknown[] = []
  onLive('billing', (d) => none.push(d))
  assert.deepEqual(none, [], 'nothing sent yet, nothing given')
  // What is not JSON, or has no type, is passed over.
  ws.onmessage!({ data: 'not json' })
  ws.onmessage!({ data: JSON.stringify({ data: 5 }) })
  offJobs()
  ws.send('jobs', [3])
  assert.deepEqual(jobs, [[1], [1, 2]], 'no call after the unsubscribe')
  assert.deepEqual(late, [[1, 2], [3]])
  assert.equal(FakeSocket.all.length, 1)
})

test('a dropped socket reconnects after a pause, over wss on https, and readers carry on', () => {
  mock.timers.enable({ apis: ['setTimeout'] })
  try {
    const seen: unknown[] = []
    onLive('billing', (d) => seen.push(d))
    const first = FakeSocket.all.at(-1)!
    g.location = { protocol: 'https:', host: 'pilot.example' }
    first.onclose!()
    mock.timers.tick(1499)
    assert.equal(FakeSocket.all.at(-1), first, 'not yet')
    mock.timers.tick(1)
    const second = FakeSocket.all.at(-1)!
    assert.notEqual(second, first)
    assert.equal(second.url, 'wss://pilot.example/ws?live=1')
    second.send('billing', { apiKey: true })
    assert.deepEqual(seen, [{ apiKey: true }])
  } finally {
    mock.timers.reset()
  }
})
