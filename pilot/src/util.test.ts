// SPDX-License-Identifier: AGPL-3.0-only
// node --test pilot/src/util.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { t } from './locale.ts'
import { clock, featureChange, fmt, modelLabel, money, post, sendToJob, snapAtOrAfter, store, tokens, typing, usageOf } from './util.ts'

test('an event is placed at the first snapshot at or after it, else the last', () => {
  const snaps = [{ seq: 3 }, { seq: 7 }, { seq: 12 }]
  assert.deepEqual([0, 3, 4, 7, 8, 12, 99].map((s) => snapAtOrAfter(snaps, s)), [0, 0, 1, 1, 2, 2, 2])
  assert.equal(snapAtOrAfter([], 5), 0)
})

test('a snapshot names the features it added and lost', () => {
  assert.deepEqual(featureChange([{ name: 'Base' }, { name: 'Hole' }], [{ name: 'Base' }, { name: 'Fillet' }, {}]), { added: ['Fillet'], removed: ['Hole'] })
  assert.deepEqual(featureChange(null, 'junk'), { added: [], removed: [] })
})

test('the run clock reads m:ss under an hour, h:mm:ss over, never negative', () => {
  assert.deepEqual([0, 999, 59_999, 75_000, 3_599_999, 3_600_000, 3_725_000, 36_000_000 + 61_000, -5000].map(clock), ['0:00', '0:00', '0:59', '1:15', '59:59', '1:00:00', '1:02:05', '10:01:01', '0:00'])
})

test('numbers, token counts and money as the window shows them', () => {
  assert.deepEqual([fmt(undefined), fmt(1.23456), fmt(2, 1), fmt(0, 0)], ['—', '1.235', '2.0', '0'])
  assert.deepEqual([0, 999, 1000, 12_345, 99_949, 100_000, 456_789, 1_000_000, 2_340_000].map(tokens), ['0', '999', '1.0 k', '12.3 k', '99.9 k', '100 k', '457 k', '1.0 M', '2.3 M'])
  // Rounding never carries a figure into a fourth digit of the smaller unit.
  assert.deepEqual([99_950, 99_999, 999_499, 999_500, 999_999].map(tokens), ['100 k', '100 k', '999 k', '1.0 M', '1.0 M'])
  assert.deepEqual([845.3333, 999.4, 999.6].map(tokens), ['845', '999', '1.0 k'], 'a rate per minute, rounded')
  assert.equal(money({ amount: 1.5, currency: 'USD' }), '$1.50')
  assert.equal(money({ amount: 1234.567, currency: 'EUR' }), '€1,234.57')
})

test('a model goes by its label in the config, a dated id by its family’s, else by its id', () => {
  const agent = { models: [{ id: 'claude-opus-4-5', label: 'Opus 4.5' }, { id: 'sonnet', label: 'Sonnet' }], defaultModel: 'sonnet', defaultAuth: 'subscription', apiKey: false, onCreditExhausted: 'pause_queue' } as const
  const a = { ...agent, models: [...agent.models] }
  assert.equal(modelLabel('sonnet', a), 'Sonnet')
  assert.equal(modelLabel('claude-opus-4-5-20251101', a), 'Opus 4.5')
  assert.equal(modelLabel('haiku', a), 'haiku')
  const both = { ...agent, models: [{ id: 'claude-opus-4', label: 'Opus 4' }, ...agent.models] }
  assert.equal(modelLabel('claude-opus-4-5', both), 'Opus 4.5', 'the longest matching id wins over the first')
  assert.equal(modelLabel('claude-opus-4-5-20251101', both), 'Opus 4.5')
  assert.equal(modelLabel('claude-opus-4-20250514', both), 'Opus 4')
  assert.equal(modelLabel(null, a), `${t.agent.defaultModel} (Sonnet)`)
  assert.equal(modelLabel(undefined, { ...a, defaultModel: null }), t.agent.defaultModel)
  assert.equal(modelLabel('', { ...a, defaultModel: 'x-1' }), `${t.agent.defaultModel} (x-1)`)
})

test('typing: a modifier key or a key in a form field is not a shortcut', () => {
  const g = globalThis as { HTMLElement?: unknown }
  const had = 'HTMLElement' in g
  const saved = g.HTMLElement
  class El {
    tagName: string
    constructor(tagName: string) {
      this.tagName = tagName
    }
  }
  g.HTMLElement = El
  try {
    const key = (o: object) => typing({ metaKey: false, ctrlKey: false, altKey: false, target: null, ...o } as unknown as KeyboardEvent)
    assert.deepEqual([key({ metaKey: true }), key({ ctrlKey: true }), key({ altKey: true })], [true, true, true])
    assert.deepEqual(['INPUT', 'TEXTAREA', 'SELECT'].map((n) => key({ target: new El(n) })), [true, true, true])
    assert.deepEqual([key({ target: new El('DIV') }), key({ target: new El('BUTTON') }), key({}), key({ target: { tagName: 'INPUT' } })], [false, false, false, false])
    // While a modal dialog is open, no key is a shortcut.
    const d = globalThis as { document?: unknown }
    d.document = { querySelector: (q: string) => (q === '[aria-modal="true"]' ? {} : null) }
    try {
      assert.equal(key({}), true)
    } finally {
      delete d.document
    }
  } finally {
    if (had) g.HTMLElement = saved
    else delete g.HTMLElement
  }
})

/** Runs `f` with fetch answering through `answer`, and returns what was asked. */
async function withFetch<T>(answer: (url: string, init: RequestInit) => Promise<Response>, f: () => Promise<T>): Promise<{ out: T; asked: { url: string; init: RequestInit }[] }> {
  const saved = globalThis.fetch
  const asked: { url: string; init: RequestInit }[] = []
  globalThis.fetch = ((url: string, init: RequestInit) => (asked.push({ url, init }), answer(url, init))) as typeof fetch
  try {
    return { out: await f(), asked }
  } finally {
    globalThis.fetch = saved
  }
}

test('post goes to the job’s inbox (or the queue) and answers the error to show, or null', async () => {
  const ok = await withFetch(async () => new Response('{}'), () => post('job 1/a', 'notes', { text: 'hi' }))
  assert.equal(ok.out, null)
  assert.equal(ok.asked[0].url, '/api/jobs/job%201%2Fa/notes')
  assert.equal(ok.asked[0].init.method, 'POST')
  assert.deepEqual(JSON.parse(String(ok.asked[0].init.body)), { text: 'hi' })
  const queue = await withFetch(async () => new Response('{}'), () => post(null, 'queue', { action: 'move' }))
  assert.equal(queue.asked[0].url, '/api/queue')
  assert.equal((await withFetch(async () => new Response(JSON.stringify({ error: 'job is done' }), { status: 409 }), () => post('j', 'control', {}))).out, 'job is done')
  assert.equal((await withFetch(async () => new Response('<html>', { status: 502 }), () => post('j', 'control', {}))).out, '502')
  assert.equal((await withFetch(async () => new Response('{}', { status: 500 }), () => post('j', 'control', {}))).out, '500')
  assert.equal((await withFetch(() => Promise.reject(new Error('offline')), () => post('j', 'control', {}))).out, 'offline')
})

test('sendToJob sends the rid it shows the event under', async () => {
  let shown = ''
  const r = await withFetch(async () => new Response('{}'), () => sendToJob('j', 'notes', { text: 'x' }, 'note.created', (rid) => ((shown = rid), { noteId: rid, text: 'x', priority: 'info', anchor: null } as never)))
  assert.equal(r.out, null)
  assert.match(shown, /^w[0-9a-z]+$/)
  assert.deepEqual(JSON.parse(String(r.asked[0].init.body)), { text: 'x', rid: shown })
})

test('stored settings survive blocked storage', () => {
  const desc = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  const fail = () => {
    throw new Error('blocked')
  }
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: fail, setItem: fail } })
  try {
    assert.equal(store.get('k'), null)
    store.set('k', 'v')
    const kept = new Map<string, string>()
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => kept.set(k, v) } })
    store.set('k', 'v')
    assert.equal(store.get('k'), 'v')
  } finally {
    if (desc) Object.defineProperty(globalThis, 'localStorage', desc)
    else delete (globalThis as { localStorage?: unknown }).localStorage
  }
})

test('token use: cache counts as input, turns from totals plus the session still running', () => {
  const ev = (seq: number, data: object) => ({ seq, ts: '', type: 'usage.recorded', data }) as never
  const u = usageOf(
    [
      ev(1, { usage: { input_tokens: 5, output_tokens: 1 }, turn: 1 }),
      ev(2, { usage: { input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 1000, cache_creation_input_tokens: 10 }, turn: 4, total: true, model: 'a' }),
      ev(3, { usage: { input_tokens: 7, output_tokens: 3 }, turn: 1, model: 'a' }),
      ev(4, { usage: { input_tokens: 0, output_tokens: 0 }, turn: 0, model: 'b' }),
      { seq: 5, ts: '', type: 'stage.started', data: { stage: 'build' } } as never,
    ],
    { currency: 'EUR', models: {} },
  )
  assert.deepEqual([u.turns, u.input, u.read, u.output, u.model], [5, 1117, 1000, 53, 'b'])
  assert.equal(u.cost, null, 'unpriced lines: no total')
  assert.deepEqual(usageOf([ev(1, { usage: { input_tokens: 1, output_tokens: 1 }, turn: 1, costUsd: 0.25, total: true })], { currency: 'EUR', models: {} }).cost, { amount: 0.25, currency: 'USD' }, 'the CLI’s figure is in USD')
  const none = usageOf([], { currency: 'USD', models: {} })
  assert.deepEqual([none.turns, none.input, none.cost, none.estimated], [0, 0, null, false])
})
