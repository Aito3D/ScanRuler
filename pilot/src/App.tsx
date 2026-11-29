// SPDX-License-Identifier: AGPL-3.0-only
// The pilot window: a pure observer of one job's journal. Scrubbing the
// timeline or orbiting the view changes only this window.
import { useEffect, useMemo, useState } from 'react'
import type { JournalEvent, Metrics } from '../../shared/src/journal.ts'
import { jobState } from '../../shared/src/jobState.ts'
import { t } from './locale.ts'
import { useJobs, useJournal } from './useJournal.ts'
import { Viewer, type Shown, type ViewSnapshot } from './Viewer.tsx'

type Snap = JournalEvent<'snapshot.created'>

const time = (ts: string) => new Date(ts).toLocaleTimeString('fr-FR')
const fmt = (v: number | undefined, digits = 3) => (v === undefined ? '—' : v.toFixed(digits))
const jobFromHash = () => new URLSearchParams(location.hash.slice(1)).get('job')

export function App() {
  const jobs = useJobs()
  const [picked, setPicked] = useState<string | null>(jobFromHash)
  const jobId = picked ?? jobs?.find((j) => j.status === 'running')?.jobId ?? jobs?.[0]?.jobId ?? null
  useEffect(() => {
    if (jobId) history.replaceState(null, '', `#job=${encodeURIComponent(jobId)}`)
  }, [jobId])
  const { events, connected } = useJournal(jobId)
  const state = useMemo(() => jobState(events), [events])
  const snaps = useMemo(() => events.filter((e): e is Snap => e.type === 'snapshot.created'), [events])

  // The timeline follows the head until the person scrubs back.
  const [chosen, setChosen] = useState<number | null>(null)
  useEffect(() => setChosen(null), [jobId])
  const live = chosen === null
  const snap = live ? snaps.at(-1) : snaps.find((s) => s.data.n === chosen)
  const [shown, setShown] = useState<Shown>({ scan: true, model: true, deviation: true })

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
        <span className={`chip chip-${state.status}`}>{t.status[state.status]}</span>
        {state.stage && state.status === 'running' && <span className="stage">{t.stage[state.stage]}</span>}
        {!connected && jobId && <span className="warn">{t.disconnected}</span>}
      </header>

      <main className="main">
        <section className="stage-area">
          <div className="toggles">
            {(Object.keys(shown) as (keyof Shown)[]).map((k) => (
              <label key={k}>
                <input type="checkbox" checked={shown[k]} onChange={(e) => setShown({ ...shown, [k]: e.target.checked })} /> {t.show[k]}
              </label>
            ))}
          </div>
          {jobId && <Viewer jobId={jobId} snapshot={view} shown={shown} />}
          <Timeline snaps={snaps} current={snap} live={live} onPick={setChosen} />
        </section>
        <aside className="side">
          <MetricsCard metrics={snap?.data.metrics ?? null} features={snap?.data.features} events={events} />
          <Questions events={events} />
          <Feed events={events} />
        </aside>
      </main>
    </div>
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
      return { cls: 'err', text: `${t.feed.failed} — ${e.data.error}` }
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
