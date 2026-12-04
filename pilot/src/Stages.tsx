// SPDX-License-Identifier: AGPL-3.0-only
// The run's stages in order: done ones with their time, the current one live,
// the ones not reached greyed, the ones the run went past without entering
// marked skipped.
import { useMemo, useState } from 'react'
import type { JournalEvent, Stage } from '../../shared/src/journal.ts'
import type { JobState } from '../../shared/src/jobState.ts'
import { t } from './locale.ts'
import { Modal } from './Modal.tsx'
import { useNow } from './util.ts'

export const STAGES: Stage[] = ['ingest', 'analyze', 'plan', 'align', 'study', 'build', 'validate', 'correct', 'export']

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

/** What the alignment step wrote of the datums it set, with how square the frame sits on the scan. */
function datumsOf(events: JournalEvent[]): string | null {
  const info = events.filter((e): e is JournalEvent<'stage.finished'> => e.type === 'stage.finished' && e.data.stage === 'align').at(-1)?.data.info
  if (typeof info?.datums !== 'string') return null
  return typeof info.axisPct === 'number' ? `${info.datums}\n\n${t.plan.axisPct(info.axisPct)}` : info.datums
}

/** The current run's plan as a person reads it: the study an agent wrote of the part on the scan, when there is one,
 *  and the groups of features the plan lists. Null before the plan is made. */
export function planOf(events: JournalEvent[]): { study: string | null; datums: string | null; by: string; groups: { name: string; features: string[] }[] } | null {
  let from = 0
  events.forEach((e, i) => (e.type === 'job.started' || e.type === 'job.recovered') && (from = i))
  const plans = events.slice(from).filter((e): e is JournalEvent<'plan.created'> => e.type === 'plan.created')
  const last = plans.at(-1)
  if (!last) return null
  return {
    study: last.data.study ?? null,
    datums: datumsOf(events.slice(from)),
    by: last.data.by,
    groups: (last.data.plan?.groups ?? []).map((g) => ({ name: g.name, features: g.features.map((f) => `${f.kind}: ${f.purpose}`) })),
  }
}

/** `now` is for tests; left out, the bar keeps its own clock, so the tick redraws it alone. */
export function StageBar({ events, state, now, clock }: { events: JournalEvent[]; state: JobState; now?: number; clock: (ms: number) => string }) {
  const live = state.status === 'running' || state.status === 'paused'
  const ticking = useNow(live && now === undefined)
  const at = now ?? ticking
  const rows = useMemo(() => stageRows(events, live, at), [events, live, at])
  const plan = useMemo(() => planOf(events), [events])
  const [open, setOpen] = useState(false)
  // Drawn before any stage too: a queued job shows the stages to come, and the page grid keeps its rows.
  return (
    <>
    <ol className="stagebar" aria-label={t.stagesTitle}>
      {rows.map((r) => {
        // A stage passed over is only its dot, named in the hint: the bar's room goes to the stages that ran.
        const folded = r.status === 'skipped' && !(r.stage === 'plan' && plan)
        return (
        <li key={r.stage} className={`stg stg-${r.status}${state.status === 'paused' && r.status === 'active' ? ' stg-paused' : ''}`} title={folded ? `${t.stage[r.stage]} · ${t.stageStatus.skipped}` : t.stageStatus[r.status]}>
          <span className="stg-dot" aria-hidden="true" />
          {folded ? (
            <span className="sr-only">{t.stage[r.stage]}</span>
          ) : r.stage === 'plan' && plan ? (
            <button className="stg-name stg-open" onClick={() => setOpen(true)} title={t.plan.open}>
              {t.stage[r.stage]}
            </button>
          ) : (
            <span className="stg-name">{t.stage[r.stage]}</span>
          )}
          {r.ms > 0 && <span className="stg-time">{clock(r.ms)}</span>}
          {r.status === 'skipped' && !folded && <span className="stg-time">{t.stageStatus.skipped}</span>}
        </li>
        )
      })}
    </ol>
      {open && plan && (
        <Modal labelledBy="plan-title" onClose={() => setOpen(false)} wide>
          <h2 id="plan-title">{plan.study ? t.plan.study : t.plan.title}</h2>
          <p className="muted small">{plan.study ? t.plan.studyHint : t.plan.blindHint}</p>
          {plan.datums && (
            <>
              <h3>{t.plan.datums}</h3>
              <pre className="plan-text">{plan.datums}</pre>
            </>
          )}
          {plan.study && <pre className="plan-text">{plan.study}</pre>}
          {plan.groups.length > 0 && (
            <>
              {plan.study && <h3>{t.plan.title}</h3>}
              <ol className="plan-groups small">
                {plan.groups.map((g, i) => (
                  <li key={i}>
                    <b>{g.name}</b>
                    <ul>{g.features.map((f, k) => <li key={k}>{f}</li>)}</ul>
                  </li>
                ))}
              </ol>
            </>
          )}
          <div className="modal-actions">
            <button onClick={() => setOpen(false)}>{t.plan.close}</button>
          </div>
        </Modal>
      )}
    </>
  )
}
