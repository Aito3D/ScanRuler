// SPDX-License-Identifier: AGPL-3.0-only
// The side column's cards: the brief, the verdict, the criteria, the hotspots, the features, usage and questions.

import { useMemo, useState } from 'react'
import type { Failed, JournalEvent, Metrics } from '../../shared/src/journal.ts'
import type { JobState } from '../../shared/src/jobState.ts'
import { Icon } from './icons.tsx'
import { t } from './locale.ts'
import { useQueueInfo, useServerInfo } from './server.ts'
import { fmt, money, sendToJob, tokens, useNow, type Snap, type Usage } from './util.ts'
import type { ViewStats } from './Viewer.tsx'
import { Dictate } from './Dictate.tsx'

/** What the person said about the part when sending it; it can change until the job runs. */
export function BriefCard({ jobId, state }: { jobId: string; state: JobState }) {
  const { serving } = useQueueInfo()
  const [editing, setEditing] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const live = state.status === 'running' || state.status === 'paused'
  const canEdit = serving && !live
  const save = async () => {
    const text = editing ?? ''
    setEditing(null)
    const err = await sendToJob(jobId, 'control', { type: 'brief', text }, 'job.brief_set', (rid) => ({ text, rid }))
    setError(err)
    if (err) setEditing(text)
  }
  return (
    <div className="brief-pane">
      <div className="card-head">
        <small className="muted">{t.brief.about}</small>
        {canEdit && editing === null && (
          <button className="link" onClick={() => setEditing(state.brief ?? '')}>
            {state.brief ? t.brief.edit : t.brief.add}
          </button>
        )}
      </div>
      {editing !== null ? (
        <div className="note-form">
          <span className="dictate-field">
            <textarea value={editing} onChange={(e) => setEditing(e.target.value)} rows={4} maxLength={4000} placeholder={t.brief.placeholder} autoFocus />
            <Dictate value={editing} onText={setEditing} />
          </span>
          <div className="anchor-row">
            <button className="primary" onClick={save}>
              {t.brief.save}
            </button>
            <button onClick={() => setEditing(null)}>{t.controls.cancel}</button>
          </div>
          {state.status !== 'queued' && <small className="muted">{t.brief.nextRun}</small>}
        </div>
      ) : state.brief ? (
        <p className="brief-text">{state.brief}</p>
      ) : (
        <p className="muted small">{t.brief.none}</p>
      )}
      {live && <small className="muted">{t.brief.running}</small>}
      {error && <span className="warn">{t.sendFailed(error)}</span>}
    </div>
  )
}

/** The headline: how much of the scan the shown snapshot fits, against the target, and which way it is going. */
export function VerdictCard({ snaps, index, state }: { snaps: Snap[]; index: number; state: JobState }) {
  const s = snaps[index]
  const m: Metrics | null = s?.data.metrics ?? null
  const target = state.lastValidation?.criteria.minWithinPct ?? null
  const quick = m?.withinPct
  // Only the live end of the timeline marks what is new: scrubbing back through old snapshots stays still.
  const latest = index === snaps.length - 1
  // The job over, the figure that decided it is the final validation's: the headline, the snapshot's quick compare beside it.
  // Not when a snapshot was set as the result by hand: that validation was of another model.
  const v = state.lastValidation
  const final = latest && s && state.status !== 'running' && state.status !== 'paused' && state.chosenSnapshot === null && v?.phase === 'final' && v.metrics.withinPct !== undefined ? v : null
  const pct = final ? final.metrics.withinPct : quick
  // The nearest earlier snapshot with a reading.
  const prev = snaps
    .slice(0, Math.max(0, index))
    .reverse()
    .find((x) => x.data.metrics?.withinPct !== undefined)?.data.metrics?.withinPct
  const delta = !final && quick !== undefined && prev !== undefined ? quick - prev : null
  const best = final ? -1 : Math.max(...snaps.map((x) => x.data.metrics?.withinPct ?? -1))
  const tone = pct === undefined ? '' : target === null ? 'neutral' : pct >= target ? 'good' : pct >= target - 10 ? 'near' : 'far'
  const crossed = latest && tone === 'good' && prev !== undefined && target !== null && prev < target
  return (
    <div className={`card verdict verdict-${tone}`}>
      <div className="card-head">
        <h2>{t.verdict.title}</h2>
        {s && <small className="muted">{final ? t.verdict.sourceFinal : t.verdict.source(s.data.n)}</small>}
      </div>
      <div className="verdict-main">
        <b className={`verdict-pct${crossed ? ' crossed' : ''}`}>{pct === undefined ? '—' : `${pct.toFixed(1)}%`}</b>
        <div className="verdict-side">
          <span>{t.within(fmt(final ? final.criteria.tolerance : m?.tolerance, 2))}</span>
          {final && quick !== undefined && <span title={t.criteriaVsSnapshot}>{t.verdict.quick(s.data.n, quick.toFixed(1))}</span>}
          {delta !== null && Math.abs(delta) >= 0.05 && (
            <span key={s?.data.n} className={`${delta > 0 ? 'up' : 'down'}${latest ? ' arrived' : ''}`} title={t.verdict.deltaHint}>
              {delta > 0 ? '▲' : '▼'} {t.verdict.delta(Math.abs(delta).toFixed(1))}
            </span>
          )}
        </div>
      </div>
      <div className="gauge" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct ?? 0} aria-label={t.verdict.title}>
        <div className="gauge-fill" style={{ ['--fill' as string]: `${Math.max(0, Math.min(100, pct ?? 0))}%` }} />
        {target !== null && <div className="gauge-target" style={{ left: `${target}%` }} title={t.verdict.target(target)} />}
        {best > 0 && best !== pct && <div className="gauge-best" style={{ left: `${best}%` }} title={t.verdict.best(best.toFixed(1))} />}
      </div>
      <div className="verdict-foot">
        {target !== null && <span>{t.verdict.target(target)}</span>}
        {best > 0 && <span>{t.verdict.best(best.toFixed(1))}</span>}
      </div>
      <div className="metrics">
        <div>
          <b>{fmt(m?.rms)}</b>
          <small>{t.rms}</small>
        </div>
        <div>
          <b>{fmt(m?.p95)}</b>
          <small>{t.p95}</small>
        </div>
        <div>
          <b>{m?.bodies ?? '—'}</b>
          <small>{t.bodies}</small>
        </div>
      </div>
    </div>
  )
}

export function CriteriaCard({ state }: { state: JobState }) {
  const v = state.lastValidation
  const row = (criterion: Failed['criterion'], label: string, want: string, got: string) => {
    const bad = v?.failed.some((f) => f.criterion === criterion)
    return (
      <tr key={criterion} className={bad ? 'bad' : 'good'}>
        <td>{label}</td>
        <td>{want}</td>
        <td>{got}</td>
        <td>{bad ? '✗' : '✓'}</td>
      </tr>
    )
  }
  return (
    <div className="card">
      <div className="card-head">
        <h2>{t.criteria}</h2>
        {v && <span className={`chip ${v.met ? 'chip-done' : 'chip-warn'}`}>{v.met ? t.met : t.notMet}</span>}
      </div>
      {!v ? (
        <p className="muted">{t.criteriaPending}</p>
      ) : (
        <>
          <p className="muted small">{t.criteriaSource(t.criteriaPhase[v.phase], v.iteration)}</p>
          <table className="criteria">
            <tbody>
              {row('within', t.criterion.within(fmt(v.criteria.tolerance, 2)), `≥ ${v.criteria.minWithinPct}%`, v.metrics.withinPct === undefined ? '—' : `${v.metrics.withinPct.toFixed(1)}%`)}
              {row('deviation', t.criterion.deviation, `≤ ${v.criteria.maxDeviation}`, fmt(v.metrics.p99))}
              {row('place', t.criterion.place, `≤ ${v.criteria.maxDeviation}`, fmt(v.metrics.worstPlace))}
              {row('volume', t.criterion.volume, `≤ ${v.criteria.maxVolumeErrorPct}%`, v.metrics.volumeErrorPct === undefined ? '—' : `${v.metrics.volumeErrorPct.toFixed(2)}%`)}
              {v.metrics.stepOk !== undefined && row('step', t.criterion.step, '✓', v.metrics.stepOk ? '✓' : '✗')}
              {v.metrics.stepParts !== undefined && row('parts', t.criterion.parts, '1', String(v.metrics.stepParts))}
            </tbody>
          </table>
          {(v.metrics.explained?.length ?? 0) > 0 && (
            <div className="explained" title={t.explainedHint}>
              <p className="muted small">{t.explained}</p>
              <ul className="small">
                {v.metrics.explained!.map((p, i) => (
                  <li key={i}>
                    {p.maxDepth === undefined ? '' : `${fmt(p.maxDepth)} · `}
                    {p.why}
                  </li>
                ))}
              </ul>
            </div>
          )}
          <p className="muted small">{t.criteriaVsSnapshot}</p>
        </>
      )}
    </div>
  )
}

/** The worst places of the shown snapshot: fly to one, or leave a note on it. */
export function HotspotsCard({ stats, onGo, onNote }: { stats: ViewStats | null; onGo: (p: [number, number, number]) => void; onNote: (p: [number, number, number]) => void }) {
  if (!stats) return null
  return (
    <div className="card">
      <div className="card-head">
        <h2>{t.hotspots.title}</h2>
        {stats.hist.total > 0 && <small className="muted">{t.hotspots.out((100 - (100 * stats.hist.within) / stats.hist.total).toFixed(1))}</small>}
      </div>
      {stats.hotspots.length === 0 ? (
        <p className="muted">{t.hotspots.none}</p>
      ) : (
        <ol className="hotspots">
          {stats.hotspots.map((h, i) => (
            <li key={i}>
              <button className="hot-go" onClick={() => onGo(h.point)} title={t.hotspots.go}>
                <span className={`hot-d ${h.d > 0 ? 'pos' : 'neg'}`}>
                  {h.d > 0 ? '+' : '−'}
                  {Math.abs(h.d).toFixed(3)}
                </span>
                <small>{h.d > 0 ? t.hotspots.excess : t.hotspots.missing} · {t.hotspots.points(h.count)}</small>
              </button>
              <button className="icon-btn" onClick={() => onGo(h.point)} title={t.hotspots.go} aria-label={t.hotspots.go}>
                <Icon name="target" />
              </button>
              <button className="icon-btn" onClick={() => onNote(h.point)} title={t.hotspots.note} aria-label={t.hotspots.note}>
                <Icon name="pin" />
              </button>
            </li>
          ))}
        </ol>
      )}
    </div>
  )
}

/** The model's features as the shown snapshot lists them, with what the automatic correction did to each. */
export function FeaturesCard({ features, events, fit, target }: { features: unknown; events: JournalEvent[]; fit: { name: string; withinPct: number }[] | null; target: number | null }) {
  const list = Array.isArray(features) ? (features as { name?: string; kind?: string; status?: string; visible?: boolean }[]) : []
  const corrected = useMemo(() => {
    const m = new Map<string, boolean>()
    for (const e of events) if (e.type === 'correction.tried') m.set(e.data.feature, e.data.kept)
    return m
  }, [events])
  const [all, setAll] = useState(false)
  const [byFit, setByFit] = useState(false)
  const fitOf = useMemo(() => new Map((fit ?? []).map((f) => [f.name, f.withinPct])), [fit])
  if (!list.length) return null
  // Sketches are steps towards a solid feature: shown on request.
  const kept = all ? list : list.filter((f) => f.kind !== 'sketch')
  const shown = byFit ? [...kept].sort((a, b) => (fitOf.get(a.name ?? '') ?? 101) - (fitOf.get(b.name ?? '') ?? 101)) : kept
  const bad = list.filter((f) => f.status && f.status !== 'ok').length
  return (
    <div className="card">
      <div className="card-head">
        <h2>
          {t.features} <small className="muted">{list.length}</small>
        </h2>
        {bad > 0 && <span className="chip chip-failed">{t.featureErrors(bad)}</span>}
        {fitOf.size > 0 && (
          <button className="link" onClick={() => setByFit(!byFit)} title={t.fitPerFeature}>
            {byFit ? t.sortByOrder : t.sortByFit}
          </button>
        )}
        <button className="link" onClick={() => setAll(!all)}>
          {all ? t.featuresSolids : t.featuresAll}
        </button>
      </div>
      <ol className="features">
        {shown.map((f, i) => {
          const fix = f.name ? corrected.get(f.name) : undefined
          const pct = f.name ? fitOf.get(f.name) : undefined
          const tone = pct === undefined ? '' : target === null || pct >= target ? 'good' : pct >= target - 15 ? 'near' : 'far'
          return (
            <li key={i} className={f.status && f.status !== 'ok' ? 'bad' : ''}>
              <span className={`dot ${f.status && f.status !== 'ok' ? 'dot-bad' : 'dot-ok'}`} title={f.status ?? ''} />
              <span className="f-name">{f.name}</span>
              <small className="f-kind">{t.kind[f.kind ?? ''] ?? f.kind}</small>
              {fix !== undefined && <span className={`tag ${fix ? 'tag-ok' : 'tag-muted'}`}>{fix ? t.fixKept : t.fixUndone}</span>}
              {pct !== undefined && (
                <span className={`fit fit-${tone}`} title={t.fitPerFeature}>
                  <span className="fit-bar">
                    <span style={{ width: `${pct}%` }} />
                  </span>
                  {pct.toFixed(0)}%
                </span>
              )}
            </li>
          )
        })}
      </ol>
    </div>
  )
}

/** `usage` is the run's (usageOf), worked out once for the page; `now` is for tests: left out, the card keeps its own clock while the run goes on. */
export function UsageCard({ usage, state, now }: { usage: Usage; state: JobState; now?: number }) {
  const { agent } = useServerInfo()
  const ticking = useNow((state.status === 'running' || state.status === 'paused') && now === undefined)
  const auth = state.runAuth ?? state.agentAuth ?? agent.defaultAuth
  if (!usage.turns && !usage.input) return null
  const k = tokens
  const minutes = state.runStarted ? ((state.runEnded ? Date.parse(state.runEnded) : (now ?? ticking)) - Date.parse(state.runStarted)) / 60_000 : 0
  const cacheShare = usage.input ? (100 * usage.read) / usage.input : 0
  return (
    <div className="card">
      <div className="card-head">
        <h2>{t.usage}</h2>
        {usage.model && <small className="muted">{usage.model}</small>}
      </div>
      <div className="metrics">
        <div>
          <b>{usage.turns}</b>
          <small>{t.turns}</small>
        </div>
        <div>
          <b>{k(usage.input + usage.output)}</b>
          <small>{t.tokensTotal}</small>
        </div>
        <div>
          <b>{minutes > 0.5 ? k((usage.input + usage.output) / minutes) : '—'}</b>
          <small>{t.tokensPerMin}</small>
        </div>
        <div>
          <b>{cacheShare.toFixed(0)}%</b>
          <small>{t.cacheShare}</small>
        </div>
      </div>
      <p className="usage muted small">
        {t.tokensIn} {k(usage.input)} · {t.tokensOut} {k(usage.output)}
        {usage.cost !== null && (
          <>
            {' · '}
            <b className="cost">
              {t.cost} {usage.estimated ? '≈ ' : ''}{money(usage.cost)}
            </b>
          </>
        )}
      </p>
      <p className={`billing auth-${auth}`}>
        <b>{t.agent.billing[auth]}</b> — {t.agent.billingExplain[auth]}
        {usage.cost && auth === 'subscription' && <> {t.agent.apiEquivalent(money(usage.cost))}</>}
      </p>
      {usage.cost === null && usage.input + usage.output > 0 && <p className="muted small">{t.costUnknown}</p>}
    </div>
  )
}

export function Questions({ events }: { events: JournalEvent[] }) {
  const answered = new Set(events.flatMap((e) => (e.type === 'question.answered' ? [e.data.questionId] : [])))
  const open = events.filter((e): e is JournalEvent<'question.opened'> => e.type === 'question.opened' && !answered.has(e.data.questionId))
  if (!open.length) return null
  return (
    <div className="card questions-card">
      <h2>
        {t.questions} <small className="muted">{open.length}</small>
      </h2>
      <ul className="questions">
        {open.map((q) => (
          <li key={q.data.questionId}>
            {q.data.question}
            <small>
              {t.assumed} {q.data.assumption}
            </small>
          </li>
        ))}
      </ul>
    </div>
  )
}
