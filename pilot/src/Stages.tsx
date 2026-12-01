// SPDX-License-Identifier: AGPL-3.0-only
// The run's stages in order: done ones with their time, the current one live,
// the ones not reached greyed, the ones the run went past without entering
// marked skipped.
import { useMemo } from 'react'
import type { JournalEvent, Stage } from '../../shared/src/journal.ts'
import type { JobState } from '../../shared/src/jobState.ts'
import { t } from './locale.ts'
import { useNow } from './util.ts'

export const STAGES: Stage[] = ['ingest', 'analyze', 'plan', 'build', 'validate', 'correct', 'export']

export type StageStatus = 'todo' | 'active' | 'done' | 'failed' | 'skipped'

export interface StageRow {
  stage: Stage
  status: StageStatus
  /** Time spent in it so far, ms (a stage entered several times adds up). */
  ms: number
}

/** The current run's stages, from its last start. */
export function stageRows(events: JournalEvent[], live: boolean, now: number): StageRow[] {
  let from = 0
  events.forEach((e, i) => (e.type === 'job.started' || e.type === 'job.recovered') && (from = i))
  const seen = new Map<Stage, { ms: number; open: number | null; ok: boolean | null }>()
  for (const e of events.slice(from)) {
    if (e.type === 'stage.started') {
      const r = seen.get(e.data.stage) ?? { ms: 0, open: null, ok: null }
      r.open = Date.parse(e.ts)
      seen.set(e.data.stage, r)
    } else if (e.type === 'stage.finished') {
      const r = seen.get(e.data.stage)
      if (!r) continue
      if (r.open !== null) r.ms += Date.parse(e.ts) - r.open
      r.open = null
      r.ok = e.data.ok
    }
  }
  const last = Math.max(-1, ...STAGES.map((s, i) => (seen.has(s) ? i : -1)))
  return STAGES.map((stage, i) => {
    const r = seen.get(stage)
    if (!r) return { stage, status: i < last ? 'skipped' : 'todo', ms: 0 }
    const open = r.open !== null
    const ms = r.ms + (open && live ? now - r.open! : 0)
    return { stage, ms, status: open ? (live ? 'active' : 'failed') : r.ok === false ? 'failed' : 'done' }
  })
}

/** How far the run is along its stages, 0 to 1: the stages done or skipped, and half of the one under way. */
export const stageProgress = (rows: StageRow[]): number =>
  rows.reduce((a, r) => a + (r.status === 'done' || r.status === 'skipped' ? 1 : r.status === 'active' ? 0.5 : 0), 0) / rows.length

/** `now` is for tests; left out, the bar keeps its own clock, so the tick redraws it alone. */
export function StageBar({ events, state, now, clock }: { events: JournalEvent[]; state: JobState; now?: number; clock: (ms: number) => string }) {
  const live = state.status === 'running' || state.status === 'paused'
  const ticking = useNow(live && now === undefined)
  const at = now ?? ticking
  const rows = useMemo(() => stageRows(events, live, at), [events, live, at])
  // Drawn before any stage too: a queued job shows the stages to come, and the page grid keeps its rows.
  return (
    <ol className="stagebar" aria-label={t.stagesTitle}>
      {rows.map((r) => (
        <li key={r.stage} className={`stg stg-${r.status}${state.status === 'paused' && r.status === 'active' ? ' stg-paused' : ''}`} title={t.stageStatus[r.status]}>
          <span className="stg-dot" aria-hidden="true" />
          <span className="stg-name">{t.stage[r.stage]}</span>
          {r.ms > 0 && <span className="stg-time">{clock(r.ms)}</span>}
          {r.status === 'skipped' && <span className="stg-time">{t.stageStatus.skipped}</span>}
        </li>
      ))}
    </ol>
  )
}
