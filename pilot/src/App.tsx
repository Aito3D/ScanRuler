// SPDX-License-Identifier: AGPL-3.0-only
// The pilot window: a pure observer of one job's journal. Scrubbing the
// timeline or orbiting the view changes only this window.
import { useEffect, useMemo, useState } from 'react'
import type { Failed, JournalEvent, Metrics, NoteAnchor, NotePriority } from '../../shared/src/journal.ts'
import { jobState, type JobState } from '../../shared/src/jobState.ts'
import { t } from './locale.ts'
import { useJobs, useJournal, type JobSummary } from './useJournal.ts'
import { Viewer, type Marker, type Shown, type ViewSnapshot } from './Viewer.tsx'

type Snap = JournalEvent<'snapshot.created'>

const time = (ts: string) => new Date(ts).toLocaleTimeString('fr-FR')
const fmt = (v: number | undefined, digits = 3) => (v === undefined ? '—' : v.toFixed(digits))
/** 75 000 ms → "1:15", 3 725 000 → "1:02:05". */
export const clock = (ms: number) => {
  const t = Math.max(0, Math.floor(ms / 1000))
  const [h, m, sec] = [Math.floor(t / 3600), Math.floor((t % 3600) / 60), t % 60]
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}` : `${m}:${String(sec).padStart(2, '0')}`
}

/** The time now, once a second, while `on`. */
function useNow(on: boolean): number {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    if (!on) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [on])
  return now
}

/** How long the run has taken: ticking while it runs, its final time once it ended. */
function Elapsed({ state }: { state: JobState }) {
  const running = state.status === 'running' || state.status === 'paused'
  const now = useNow(running)
  if (!state.runStarted) return null
  const end = state.runEnded ? Date.parse(state.runEnded) : now
  const total = clock(end - Date.parse(state.runStarted))
  const stage = running && state.stage && state.stageStarted ? t.stageFor(t.stage[state.stage], clock(now - Date.parse(state.stageStarted))) : null
  return (
    <span className="elapsed" title={t.elapsed}>
      ⏱ {total}
      {stage && <small> · {stage}</small>}
    </span>
  )
}

const jobFromHash = () => new URLSearchParams(location.hash.slice(1)).get('job')

/** A request to the job, through the pilot server's inbox. Returns an error to show, or null. */
async function post(jobId: string | null, what: 'notes' | 'control' | 'queue', body: unknown): Promise<string | null> {
  try {
    const r = await fetch(what === 'queue' ? '/api/queue' : `/api/jobs/${encodeURIComponent(jobId!)}/${what}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    return r.ok ? null : ((await r.json().catch(() => null))?.error ?? String(r.status))
  } catch (e) {
    return e instanceof Error ? e.message : String(e)
  }
}

type Draft = { text: string; priority: NotePriority; anchorKind: NoteAnchor['kind']; feature: string; point: [number, number, number] | null; normal?: [number, number, number]; radius: number }
const EMPTY_DRAFT: Draft = { text: '', priority: 'correction', anchorKind: 'region', feature: '', point: null, radius: 3 }

export function App() {
  const jobs = useJobs()
  const [picked, setPicked] = useState<string | null>(jobFromHash)
  const jobId = picked ?? jobs?.find((j) => j.status === 'running')?.jobId ?? jobs?.[0]?.jobId ?? null
  useEffect(() => {
    if (jobId) history.replaceState(null, '', `#job=${encodeURIComponent(jobId)}`)
  }, [jobId])
  const { events, connected } = useJournal(jobId)
  const [tab, setTab] = useState<'job' | 'queue'>('job')
  const state = useMemo(() => jobState(events), [events])
  const snaps = useMemo(() => events.filter((e): e is Snap => e.type === 'snapshot.created'), [events])

  // The timeline follows the head until the person scrubs back.
  const [chosen, setChosen] = useState<number | null>(null)
  useEffect(() => setChosen(null), [jobId])
  const live = chosen === null
  const snap = live ? snaps.at(-1) : snaps.find((s) => s.data.n === chosen)
  const [shown, setShown] = useState<Shown>({ scan: true, model: true, deviation: true })
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT)
  const [picking, setPicking] = useState(false)
  useEffect(() => {
    setDraft(EMPTY_DRAFT)
    setPicking(false)
  }, [jobId])
  const markers = useMemo<Marker[]>(() => {
    const pins: Marker[] = state.notes.flatMap((n) => (n.anchor.kind === 'region' ? [{ id: n.noteId, point: n.anchor.point, radius: n.anchor.radius, status: n.status }] : []))
    return draft.anchorKind === 'region' && draft.point ? [...pins, { id: 'draft', point: draft.point, radius: draft.radius, status: 'draft' }] : pins
  }, [state.notes, draft])
  const latestFeatures = useMemo(() => {
    const f = snaps.at(-1)?.data.features
    return Array.isArray(f) ? (f as { name?: string }[]).map((x) => x.name).filter((x): x is string => Boolean(x)) : []
  }, [snaps])

  const view: ViewSnapshot | null = useMemo(
    () => (snap ? { n: snap.data.n, hasModel: Boolean(snap.data.model), scanPose: snap.data.scanPose ?? null, tolerance: snap.data.metrics?.tolerance ?? 0.1 } : null),
    [snap],
  )

  if (jobs && !jobs.length) return <div className="empty">{t.noJobs}</div>
  return (
    <div className="app">
      <header className="top">
        <div className="brand">
          <strong>{t.appName}</strong> <span>{t.subtitle}</span>
        </div>
        <label className="job-pick">
          {t.job}
          <select value={jobId ?? ''} onChange={(e) => setPicked(e.target.value)}>
            {jobs?.map((j) => (
              <option key={j.jobId} value={j.jobId}>
                {j.jobId} — {t.status[j.status as keyof typeof t.status] ?? j.status}
              </option>
            ))}
          </select>
        </label>
        <nav className="tabs">
          <button className={tab === 'job' ? 'active' : ''} onClick={() => setTab('job')}>
            {t.tabs.job}
          </button>
          <button className={tab === 'queue' ? 'active' : ''} onClick={() => setTab('queue')}>
            {t.tabs.queue(jobs?.filter((j) => j.status === 'queued').length ?? 0)}
          </button>
        </nav>
        <span className={`chip chip-${state.status}`}>{t.status[state.status]}</span>
        <Elapsed state={state} />
        {!connected && jobId && (state.status === 'running' || state.status === 'paused') && <span className="warn">{t.disconnected}</span>}
        {jobId && <ProfilePicker jobId={jobId} state={state} />}
        {jobId && state.lastResult && (
          <a className="button" href={`/api/jobs/${encodeURIComponent(jobId)}/report.md`} target="_blank" rel="noreferrer">
            {t.report}
          </a>
        )}
        {jobId && connected && <Controls jobId={jobId} state={state} />}
      </header>

      {tab === 'queue' && (
        <QueueView
          jobs={jobs ?? []}
          onOpen={(id) => {
            setPicked(id)
            setTab('job')
          }}
        />
      )}
      <main className="main" hidden={tab !== 'job'}>
        <section className="stage-area">
          <div className="toggles">
            {(Object.keys(shown) as (keyof Shown)[]).map((k) => (
              <label key={k}>
                <input type="checkbox" checked={shown[k]} onChange={(e) => setShown({ ...shown, [k]: e.target.checked })} /> {t.show[k]}
              </label>
            ))}
          </div>
          {jobId && (
            <Viewer
              jobId={jobId}
              snapshot={view}
              shown={shown}
              markers={markers}
              onPick={
                picking
                  ? (point, normal) => {
                      setDraft((d) => ({ ...d, anchorKind: 'region', point, normal }))
                      setPicking(false)
                    }
                  : null
              }
            />
          )}
          <Timeline snaps={snaps} current={snap} live={live} onPick={setChosen} />
        </section>
        <aside className="side">
          <div className="side-top">
            <CriteriaCard state={state} />
            <MetricsCard metrics={snap?.data.metrics ?? null} features={snap?.data.features} events={events} />
            {jobId && <NotesPanel jobId={jobId} state={state} draft={draft} setDraft={setDraft} picking={picking} setPicking={setPicking} features={latestFeatures} />}
            <Questions events={events} />
          </div>
          <Feed events={events} />
        </aside>
      </main>
    </div>
  )
}

interface ProfileInfo {
  name: string
  label: string
  tolerance: number
}

function useProfiles(): { profiles: ProfileInfo[]; defaultProfile: string | null } {
  const [p, setP] = useState<{ profiles: ProfileInfo[]; defaultProfile: string | null }>({ profiles: [], defaultProfile: null })
  useEffect(() => {
    fetch('/api/profiles')
      .then((r) => r.json())
      .then(setP)
      .catch(() => {})
  }, [])
  return p
}

/** The tolerance profile the job is judged by; it can change until the job ends. */
function ProfilePicker({ jobId, state }: { jobId: string; state: JobState }) {
  const { profiles, defaultProfile } = useProfiles()
  const [error, setError] = useState<string | null>(null)
  const open = state.status === 'queued' || state.status === 'running' || state.status === 'paused'
  if (!profiles.length) return null
  return (
    <label className="job-pick">
      {t.profile}
      <select
        value={state.profile ?? defaultProfile ?? ''}
        disabled={!open}
        onChange={async (e) => setError(await post(jobId, 'control', { type: 'profile', profile: e.target.value }))}
      >
        {profiles.map((p) => (
          <option key={p.name} value={p.name}>
            {p.label} (±{p.tolerance} mm)
          </option>
        ))}
      </select>
      {error && <span className="warn">{t.sendFailed(error)}</span>}
    </label>
  )
}

function CriteriaCard({ state }: { state: JobState }) {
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
      <h2>{t.criteria}</h2>
      {!v ? (
        <p className="muted">{t.criteriaPending}</p>
      ) : (
        <>
          <p className={v.met ? 'ok' : 'warn'}>
            {v.met ? t.met : t.notMet} · <small className="muted">{t.criteriaPhase[v.phase]}</small>
          </p>
          <table className="criteria">
            <tbody>
              {row('within', t.criterion.within(fmt(v.criteria.tolerance, 2)), `≥ ${v.criteria.minWithinPct} %`, v.metrics.withinPct === undefined ? '—' : `${v.metrics.withinPct.toFixed(1)} %`)}
              {row('deviation', t.criterion.deviation, `≤ ${v.criteria.maxDeviation}`, fmt(v.metrics.p99))}
              {row('volume', t.criterion.volume, `≤ ${v.criteria.maxVolumeErrorPct} %`, v.metrics.volumeErrorPct === undefined ? '—' : `${v.metrics.volumeErrorPct.toFixed(2)} %`)}
            </tbody>
          </table>
        </>
      )}
    </div>
  )
}

function Controls({ jobId, state }: { jobId: string; state: JobState }) {
  const [confirming, setConfirming] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const live = state.status === 'running' || state.status === 'paused'
  useEffect(() => setConfirming(false), [jobId, state.status])
  if (!live || state.stopRequested) return null
  const act = async (type: 'pause' | 'resume' | 'stop') => {
    setError(await post(jobId, 'control', { type }))
    setConfirming(false)
  }
  return (
    <div className="controls">
      {state.status === 'running' ? <button onClick={() => act('pause')}>{t.controls.pause}</button> : <button onClick={() => act('resume')}>{t.controls.resume}</button>}
      {confirming ? (
        <>
          <button className="danger" onClick={() => act('stop')}>
            {t.controls.confirmStop}
          </button>
          <button onClick={() => setConfirming(false)}>{t.controls.cancel}</button>
        </>
      ) : (
        <button onClick={() => setConfirming(true)}>{t.controls.stop}</button>
      )}
      {error && <span className="warn">{t.sendFailed(error)}</span>}
    </div>
  )
}

function NotesPanel({
  jobId,
  state,
  draft,
  setDraft,
  picking,
  setPicking,
  features,
}: {
  jobId: string
  state: JobState
  draft: Draft
  setDraft: (d: Draft) => void
  picking: boolean
  setPicking: (on: boolean) => void
  features: string[]
}) {
  const [error, setError] = useState<string | null>(null)
  const [sending, setSending] = useState(false)
  const anchor: NoteAnchor | null =
    draft.anchorKind === 'part'
      ? { kind: 'part' }
      : draft.anchorKind === 'feature'
        ? draft.feature
          ? { kind: 'feature', feature: draft.feature }
          : null
        : draft.point
          ? { kind: 'region', point: draft.point, radius: draft.radius, ...(draft.normal ? { normal: draft.normal } : {}) }
          : null
  const send = async () => {
    if (!anchor || !draft.text.trim()) return
    setSending(true)
    const err = await post(jobId, 'notes', { text: draft.text, priority: draft.priority, anchor })
    setSending(false)
    setError(err)
    if (!err) setDraft({ ...EMPTY_DRAFT, priority: draft.priority, radius: draft.radius })
  }
  return (
    <div className="card">
      <h2>{t.notes}</h2>
      <div className="note-form">
        <textarea value={draft.text} placeholder={t.noteText} rows={3} maxLength={4000} onChange={(e) => setDraft({ ...draft, text: e.target.value })} />
        <select value={draft.priority} onChange={(e) => setDraft({ ...draft, priority: e.target.value as NotePriority })}>
          {(Object.keys(t.priority) as NotePriority[]).map((p) => (
            <option key={p} value={p}>
              {t.priority[p]}
            </option>
          ))}
        </select>
        <div className="anchor-row">
          <span>{t.anchor}</span>
          <select value={draft.anchorKind} onChange={(e) => setDraft({ ...draft, anchorKind: e.target.value as NoteAnchor['kind'] })}>
            <option value="region">{t.anchorRegion}</option>
            <option value="feature">{t.anchorFeature}</option>
            <option value="part">{t.anchorPart}</option>
          </select>
        </div>
        {draft.anchorKind === 'region' && (
          <div className="anchor-row">
            <button className={picking ? 'active' : ''} onClick={() => setPicking(!picking)}>
              {picking ? t.picking : t.pickOnScan}
            </button>
            <span className="muted">{draft.point ? t.picked(draft.point) : ''}</span>
            <label>
              {t.radius}{' '}
              <input type="number" min={0.5} max={100} step={0.5} value={draft.radius} onChange={(e) => setDraft({ ...draft, radius: Math.max(0.5, Number(e.target.value) || 3) })} />
            </label>
          </div>
        )}
        {draft.anchorKind === 'feature' && (
          <select value={draft.feature} onChange={(e) => setDraft({ ...draft, feature: e.target.value })}>
            <option value="">—</option>
            {features.map((f) => (
              <option key={f} value={f}>
                {f}
              </option>
            ))}
          </select>
        )}
        <button className="primary" disabled={!anchor || !draft.text.trim() || sending} onClick={send}>
          {t.send}
        </button>
        {error && <span className="warn">{t.sendFailed(error)}</span>}
      </div>
      {state.status === 'queued' && <p className="muted">{t.notesBefore}</p>}
      {(state.status === 'done' || state.status === 'needs_review' || state.status === 'failed') && <p className="muted">{t.notesAfter}</p>}
      {state.notes.length === 0 ? (
        <p className="muted">{t.noNotes}</p>
      ) : (
        <ul className="notes">
          {[...state.notes].reverse().map((n) => (
            <li key={n.noteId}>
              <div>
                <span className={`chip chip-note-${n.status}`}>{t.noteStatus[n.status]}</span> <small>{t.priorityShort[n.priority]}</small>{' '}
                <small className="muted">{n.anchor.kind === 'feature' ? n.anchor.feature : n.anchor.kind === 'region' ? t.picked(n.anchor.point) : t.anchorPart}</small>
              </div>
              <div>{n.text}</div>
              {n.reply && (
                <small className="reply">
                  {t.reply} {n.reply}
                </small>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function QueueView({ jobs, onOpen }: { jobs: JobSummary[]; onOpen: (jobId: string) => void }) {
  const [error, setError] = useState<string | null>(null)
  const act = async (body: unknown) => setError(await post(null, 'queue', body))
  // Queued jobs first in run order, then the rest newest first (the server lists newest first).
  const rows = [...jobs.filter((j) => j.position !== null).sort((a, b) => a.position! - b.position!), ...jobs.filter((j) => j.position === null)]
  const queued = rows.filter((j) => j.position !== null).length
  const k = (n: number) => (n >= 1000 ? `${Math.round(n / 1000)} k` : String(n))
  const now = useNow(jobs.some((j) => j.status === 'running' || j.status === 'paused'))
  const [paused, setPaused] = useState<string | null>(null)
  useEffect(() => {
    const load = () =>
      fetch('/api/queue')
        .then((r) => r.json())
        .then((q: { paused: string | null }) => setPaused(q.paused))
        .catch(() => {})
    load()
    const timer = setInterval(load, 3000)
    return () => clearInterval(timer)
  }, [])
  return (
    <section className="queue">
      {paused && (
        <p className="warn">
          {t.queuePaused(t.reasons[paused] ?? paused)} <button onClick={() => act({ action: 'resume' })}>{t.resumeQueue}</button>
        </p>
      )}
      {error && <p className="warn">{t.sendFailed(error.includes('eitri serve') ? t.queue.noQueue : error)}</p>}
      {rows.length === 0 ? (
        <p className="muted">{t.queue.empty}</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>{t.queue.position}</th>
              <th>{t.queue.jobCol}</th>
              <th>{t.queue.statusCol}</th>
              <th>{t.queue.fitCol}</th>
              <th>{t.queue.attemptsCol}</th>
              <th>{t.queue.criteriaCol}</th>
              <th>{t.queue.durationCol}</th>
              <th>{t.queue.usageCol}</th>
              <th>{t.queue.actionsCol}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((j) => {
              const live = j.status === 'running' || j.status === 'paused'
              return (
                <tr key={j.jobId}>
                  <td>{j.position === null ? '' : j.position + 1}</td>
                  <td>
                    <button className="link" onClick={() => onOpen(j.jobId)}>
                      {j.jobId}
                    </button>
                    {j.status === 'queued' && j.mode === 'correction' && <small> · {t.queue.correction}</small>}
                  </td>
                  <td>
                    <span className={`chip chip-${j.status}`}>{t.status[j.status as keyof typeof t.status] ?? j.status}</span>
                    {live && j.stage && <small> {t.stage[j.stage as keyof typeof t.stage]}</small>}
                    {j.endReason && !live && j.status !== 'done' && <small className="muted"> {t.reasons[j.endReason] ?? j.endReason}</small>}
                  </td>
                  <td>{j.withinPct === null ? '—' : `${j.withinPct.toFixed(1)} % ${t.within(fmt(j.tolerance ?? undefined, 2))}`}</td>
                  <td>{j.attempts}</td>
                  <td className={j.criteriaMet === false ? 'warn' : j.criteriaMet ? 'ok' : ''}>{j.criteriaMet === null ? '—' : j.criteriaMet ? `✓ ${t.met}` : `✗ ${t.notMet}`}</td>
                  <td>{j.runStarted ? clock((j.runEnded ? Date.parse(j.runEnded) : now) - Date.parse(j.runStarted)) : '—'}</td>
                  <td>{j.tokens ? `${k(j.tokens)} · ${j.turns} ${t.turns}` : '—'}</td>
                  <td>
                    <div className="row-actions">
                    {j.position !== null && (
                      <>
                        <button disabled={j.position === 0} title={t.queue.up} onClick={() => act({ action: 'move', jobId: j.jobId, to: j.position! - 1 })}>
                          ↑
                        </button>
                        <button disabled={j.position === queued - 1} title={t.queue.down} onClick={() => act({ action: 'move', jobId: j.jobId, to: j.position! + 1 })}>
                          ↓
                        </button>
                      </>
                    )}
                    {(j.status === 'queued' || live) && <button onClick={() => act({ action: 'cancel', jobId: j.jobId })}>{t.queue.cancel}</button>}
                    {!live && j.status !== 'queued' && <button onClick={() => act({ action: 'requeue', jobId: j.jobId })}>{t.queue.requeue}</button>}
                    </div>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      )}
    </section>
  )
}

function Timeline({ snaps, current, live, onPick }: { snaps: Snap[]; current?: Snap; live: boolean; onPick: (n: number | null) => void }) {
  if (!snaps.length) return <div className="timeline muted">{t.noSnapshots}</div>
  const last = snaps.at(-1)!.data.n
  const first = snaps[0].data.n
  return (
    <div className="timeline">
      <span className="tl-title">{t.timeline}</span>
      <input
        type="range"
        min={first}
        max={last}
        step={1}
        value={current?.data.n ?? last}
        onChange={(e) => {
          const n = Number(e.target.value)
          onPick(n === last ? null : n)
        }}
      />
      <span className="tl-label">
        {current && (
          <>
            {t.snapshot(current.data.n, last)} · {t.after(current.data.afterTool)} · {time(current.ts)}
          </>
        )}
      </span>
      {live ? <span className="chip chip-running">{t.live}</span> : <button onClick={() => onPick(null)}>{t.followLive}</button>}
    </div>
  )
}

function MetricsCard({ metrics, features, events }: { metrics: Metrics | null; features: unknown; events: JournalEvent[] }) {
  const usage = useMemo(() => {
    const total = events.filter((e): e is JournalEvent<'usage.recorded'> => e.type === 'usage.recorded' && Boolean(e.data.total)).at(-1)
    const turns = events.filter((e): e is JournalEvent<'usage.recorded'> => e.type === 'usage.recorded' && !e.data.total)
    const u = total
      ? total.data.usage
      : turns.reduce(
          (s, e) => ({
            input_tokens: s.input_tokens + e.data.usage.input_tokens,
            output_tokens: s.output_tokens + e.data.usage.output_tokens,
            cache_read_input_tokens: (s.cache_read_input_tokens ?? 0) + (e.data.usage.cache_read_input_tokens ?? 0),
            cache_creation_input_tokens: (s.cache_creation_input_tokens ?? 0) + (e.data.usage.cache_creation_input_tokens ?? 0),
          }),
          { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
        )
    const cached = (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0)
    return { turns: total?.data.turn ?? turns.length, input: u.input_tokens + cached, cached, output: u.output_tokens, model: total?.data.model ?? turns.at(-1)?.data.model }
  }, [events])
  const list = Array.isArray(features) ? (features as { name?: string; kind?: string; status?: string }[]) : []
  const k = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 100_000 ? 0 : 1)} k` : String(n))
  return (
    <div className="card">
      <h2>{t.metrics}</h2>
      <div className="metrics">
        <div>
          <b>{metrics?.withinPct === undefined ? '—' : `${metrics.withinPct.toFixed(1)} %`}</b>
          <small>{t.within(fmt(metrics?.tolerance, 2))}</small>
        </div>
        <div>
          <b>{fmt(metrics?.rms)}</b>
          <small>{t.rms}</small>
        </div>
        <div>
          <b>{fmt(metrics?.p95)}</b>
          <small>{t.p95}</small>
        </div>
        <div>
          <b>{metrics?.bodies ?? '—'}</b>
          <small>{t.bodies}</small>
        </div>
      </div>
      {list.length > 0 && (
        <>
          <h3>{t.features}</h3>
          <ol className="features">
            {list.map((f, i) => (
              <li key={i} className={f.status && f.status !== 'ok' ? 'bad' : ''}>
                {f.name} <small>{f.kind}</small>
              </li>
            ))}
          </ol>
        </>
      )}
      <h3>{t.usage}</h3>
      <p className="usage">
        {usage.turns} {t.turns} · {t.tokensIn} {k(usage.input)} ({t.cached} {k(usage.cached)}) · {t.tokensOut} {k(usage.output)}
        {usage.model && <small> · {usage.model}</small>}
      </p>
    </div>
  )
}

function Questions({ events }: { events: JournalEvent[] }) {
  const open = events.filter((e): e is JournalEvent<'question.opened'> => e.type === 'question.opened')
  if (!open.length) return null
  return (
    <div className="card">
      <h2>{t.questions}</h2>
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

/** The agent writes Markdown; the feed shows it as plain text. */
const plain = (md: string) => md.replace(/\*\*(.+?)\*\*/g, '$1').replace(/`([^`]+)`/g, '$1').replace(/^#+\s*/gm, '')

/** One line per event worth a person's attention, newest first. */
function feedLine(e: JournalEvent): { cls: string; text: string } | null {
  switch (e.type) {
    case 'job.created':
      return { cls: 'sys', text: t.feed.created }
    case 'job.recovered':
      return { cls: 'sys', text: t.feed.recovered(e.data.fromSnapshot) }
    case 'job.paused':
      return { cls: 'sys', text: t.feed.paused }
    case 'job.resumed':
      return { cls: 'sys', text: t.feed.resumed }
    case 'stage.started':
      return { cls: 'stage', text: t.feed.stageStarted(t.stage[e.data.stage]) }
    case 'stage.finished':
      return e.data.ok ? null : { cls: 'err', text: t.feed.stageFailed(t.stage[e.data.stage]) }
    case 'agent.message':
      return { cls: 'agent', text: plain(e.data.text) }
    case 'progress.reported':
      return { cls: 'progress', text: e.data.message }
    case 'tool.called':
      return { cls: 'tool', text: e.data.tool }
    case 'tool.result':
      return e.data.ok ? null : { cls: 'err', text: `${t.feed.toolError(e.data.tool)} — ${e.data.text.slice(0, 240)}` }
    case 'snapshot.created': {
      const m = e.data.metrics
      return { cls: 'snap', text: `${t.feed.snapshot(e.data.n)}${m?.withinPct !== undefined ? ` · ${m.withinPct.toFixed(1)} % ${t.within(fmt(m.tolerance, 2))}` : ''}` }
    }
    case 'agent.finished':
      return { cls: 'sys', text: t.feed.handedOver }
    case 'agent.ended':
      // A clean end's summary is the agent's last message, already in the feed.
      return e.data.ok ? { cls: 'sys', text: t.feed.agentEnded(e.data.turns) } : { cls: 'err', text: `${t.feed.agentEnded(e.data.turns)} — ${plain(e.data.summary).slice(0, 400)}` }
    case 'job.finished':
      return { cls: 'sys', text: t.feed.finished(t.status[e.data.status]) }
    case 'job.failed':
      return { cls: 'err', text: `${t.feed.failed} — ${t.reasons[e.data.error] ?? e.data.error}` }
    case 'analysis.created':
      return { cls: 'stage', text: t.feed.analysis(e.data.graph.planes.length, e.data.graph.cylinders.length) }
    case 'plan.created':
      return { cls: 'progress', text: t.feed.plan(e.data.plan.archetype, e.data.plan.groups.length) }
    case 'validation.result':
      return { cls: e.data.met ? 'snap' : 'err', text: t.feed.validation(e.data.met, t.criteriaPhase[e.data.phase]) }
    case 'correction.tried':
      return { cls: e.data.kept ? 'snap' : 'tool', text: t.feed.correction(e.data.feature, e.data.kept) }
    case 'budget.exceeded':
      return { cls: 'err', text: t.feed.budget(t.budgetWhat[e.data.what] ?? e.data.what, e.data.used, e.data.limit) }
    case 'job.profile_set':
      return { cls: 'sys', text: t.feed.profile(e.data.profile) }
    default:
      return null
  }
}

function Feed({ events }: { events: JournalEvent[] }) {
  const lines = useMemo(
    () =>
      events
        .map((e) => ({ e, line: feedLine(e) }))
        .filter((x) => x.line)
        .reverse()
        .slice(0, 400),
    [events],
  )
  return (
    <div className="card feed-card">
      <h2>{t.activity}</h2>
      <ol className="feed">
        {lines.map(({ e, line }) => (
          <li key={e.seq} className={`feed-${line!.cls}`}>
            <time>{time(e.ts)}</time>
            <span>{line!.text}</span>
          </li>
        ))}
      </ol>
    </div>
  )
}
