// SPDX-License-Identifier: AGPL-3.0-only
// node --test pilot/src/Stages.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement as h } from 'react'
import type { JournalEvent } from '../../shared/src/journal.ts'
import { emptyJobState, type JobState } from '../../shared/src/jobState.ts'
import { render, text } from './testRender.ts'
import { clock } from './util.ts'

const { StageBar, planOf, stageProgress, stageRows } = await import('./Stages.tsx')

const T0 = Date.UTC(2026, 0, 1, 10)
let seq = 0
const ev = (s: number, type: string, data: unknown = {}) => ({ seq: seq++, ts: new Date(T0 + s * 1000).toISOString(), type, data }) as JournalEvent
const state = (status: JobState['status']): JobState => ({ ...emptyJobState(), status })
const bar = (events: JournalEvent[], status: JobState['status'], nowS: number) => render(h(StageBar, { events, state: state(status), now: T0 + nowS * 1000, clock }))
const items = (html: string) => [...html.matchAll(/<li class="([^"]+)" title="([^"]+)">([\s\S]*?)<\/li>/g)].map((m) => `${m[1]} | ${m[2]} | ${text(m[3])}`)

const run = [
  ev(0, 'job.started', { mode: 'fresh', attempt: 1 }),
  ev(0, 'stage.started', { stage: 'ingest' }),
  ev(10, 'stage.finished', { stage: 'ingest', ok: true }),
  ev(10, 'stage.started', { stage: 'analyze' }),
  ev(75, 'stage.finished', { stage: 'analyze', ok: true }),
  ev(75, 'stage.started', { stage: 'build' }),
]

test('before any stage the bar shows every stage still to come', () => {
  for (const events of [[], [ev(0, 'job.created')]]) {
    const html = bar(events, 'queued', 0)
    assert.match(html, /^<ol class="stagebar"/)
    assert.doesNotMatch(html, /stg-(done|active|failed|skipped)/)
    assert.equal((html.match(/class="stg stg-todo"/g) ?? []).length, (html.match(/<li /g) ?? []).length)
  }
})

test('a running job: done stages with their time, the current one ticking, one passed over marked skipped', () => {
  const html = bar(run, 'running', 80)
  assert.match(html, /^<ol class="stagebar" aria-label="Stages">/)
  assert.deepEqual(items(html), [
    'stg stg-done | Done | Ingest0:10',
    'stg stg-done | Done | Analyze1:05',
    'stg stg-skipped | Plan · skipped | Plan',
    'stg stg-skipped | Align · skipped | Align',
    'stg stg-skipped | Study · skipped | Study',
    'stg stg-active | Running | Build0:05',
    'stg stg-todo | To come | Validate',
    'stg stg-todo | To come | Correct',
    'stg stg-todo | To come | Export',
  ])
})

test('paused, the current stage shows paused; ended with a stage open, that stage failed', () => {
  assert.match(bar(run, 'paused', 80), /class="stg stg-active stg-paused" title="Running">/)
  const html = bar(run, 'failed', 999)
  // A run that is over stops counting at the stage's start: no time shown for it.
  assert.match(html, /class="stg stg-failed" title="Failed">[^]*?Build<\/span><\/li>/)
})

test('a stage finished not ok is failed; one entered twice adds up', () => {
  const rows = stageRows(
    [
      ev(0, 'stage.started', { stage: 'validate' }),
      ev(30, 'stage.finished', { stage: 'validate', ok: false }),
      ev(30, 'stage.started', { stage: 'correct' }),
      ev(40, 'stage.finished', { stage: 'correct', ok: true }),
      ev(40, 'stage.started', { stage: 'validate' }),
      ev(70, 'stage.finished', { stage: 'validate', ok: false }),
      // A finish without its start counts for nothing.
      ev(70, 'stage.finished', { stage: 'export', ok: true }),
    ],
    false,
    0,
  )
  assert.deepEqual(rows.find((r) => r.stage === 'validate'), { stage: 'validate', status: 'failed', ms: 60_000 })
  assert.equal(rows.find((r) => r.stage === 'export')?.status, 'todo')
  assert.equal(rows.find((r) => r.stage === 'ingest')?.status, 'skipped')
})

test('only the last run counts: a restart forgets the stages before it', () => {
  const html = bar([...run, ev(100, 'job.recovered', { fromSnapshot: 1, project: 'p' }), ev(100, 'stage.started', { stage: 'ingest' })], 'running', 102)
  assert.deepEqual(items(html).slice(0, 2), ['stg stg-active | Running | Ingest0:02', 'stg stg-todo | To come | Analyze'])
})

test('progress counts the stages done or skipped, and half of the one under way', () => {
  const row = (status: 'todo' | 'active' | 'done' | 'skipped') => ({ stage: 'ingest' as const, status, ms: 0 })
  assert.equal(stageProgress([row('done'), row('skipped'), row('active'), row('todo')]), 2.5 / 4)
  assert.equal(stageProgress([row('todo'), row('todo')]), 0)
})

test('the Plan stage opens the plan once there is one: the study of this run, and the plan\'s groups', () => {
  const plan = { archetype: 'moulded', groups: [{ name: 'Base body', features: [{ kind: 'extrude', purpose: 'hub cone', basis: 'C3', values: {} }] }], assumptions: [] }
  const started = ev(0, 'job.started', { mode: 'fresh', attempt: 1 })
  assert.equal(planOf([started]), null)
  assert.doesNotMatch(bar([started], 'running', 1), /stg-open/, 'no plan yet: the stage is a name')
  const blind = ev(5, 'plan.created', { plan, by: 'claude-fable-5-2', ms: 1 })
  const studied = ev(9, 'plan.created', { plan, by: 'study', ms: 2, study: 'PART: a latch handle' })
  assert.deepEqual(planOf([started, blind]), { study: null, datums: null, by: 'claude-fable-5-2', groups: [{ name: 'Base body', features: ['extrude: hub cone'] }] })
  assert.equal(planOf([started, blind, studied])?.study, 'PART: a latch handle')
  const aligned = ev(7, 'stage.finished', { stage: 'align', ok: true, info: { datums: 'PRIMARY: hub foot', axisPct: 71.5 } })
  assert.equal(planOf([started, blind, aligned])?.datums, 'PRIMARY: hub foot\n\n71.5 % of the scan’s flat area lies within 2° of an axis of this frame.')
  // A part started again has not been studied yet: the earlier run's study is not shown as this one's.
  assert.equal(planOf([started, blind, studied, ev(20, 'job.started', { mode: 'fresh', attempt: 2 })]), null)
  assert.match(bar([started, blind, studied], 'running', 10), /<button class="stg-name stg-open" title="Read the plan and the study of the part">Plan<\/button>/)
})
