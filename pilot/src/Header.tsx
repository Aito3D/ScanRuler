// SPDX-License-Identifier: AGPL-3.0-only
// The header's job controls: run time and usage, the job's agent and profile, pause/stop and the review.

import { useEffect, useMemo, useRef, useState } from 'react'
import type { AuthMode, JournalEvent, NoteAnchor, NotePriority } from '../../shared/src/journal.ts'
import type { JobState } from '../../shared/src/jobState.ts'
import { t } from './locale.ts'
import { useBilling, useServerInfo } from './server.ts'
import { clock, modelLabel, money, sendToJob, tokens, usageOf, type UsageEvent } from './util.ts'

/** How long the run has taken: ticking while it runs, its final time once it ended. */
export function Elapsed({ state, now }: { state: JobState; now: number }) {
  if (!state.runStarted) return null
  const end = state.runEnded ? Date.parse(state.runEnded) : now
  return (
    <span className="elapsed" title={t.elapsed}>
      ⏱ {clock(end - Date.parse(state.runStarted))}
    </span>
  )
}

/** Next to the run time: the tokens used and the agent's turns. */
export function RunUsage({ events }: { events: JournalEvent[] }) {
  const { pricing } = useServerInfo()
  const u = useMemo(() => usageOf(events, pricing), [events, pricing])
  if (!u.turns && !u.input) return null
  return (
    <span className="run-usage" title={t.agent.usageHint}>
      {tokens(u.input + u.output)} {t.tokensTotal} · {u.turns} {t.turns}
      {u.cost && <> · {u.estimated ? '≈ ' : ''}{money(u.cost)}</>}
    </span>
  )
}

/** This job's AI model and who pays for it, changeable at any time: a running agent
 *  switches at its next tool result and carries the same conversation on. */
export function AgentPicker({ jobId, state, events }: { jobId: string; state: JobState; events: JournalEvent[] }) {
  const { agent } = useServerInfo()
  const billing = useBilling()
  const [open, setOpen] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const away = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false)
    window.addEventListener('mousedown', away)
    return () => window.removeEventListener('mousedown', away)
  }, [open])
  // The CLI labels its own error lines "<synthetic>": not a model.
  const used = useMemo(() => events.filter((e): e is UsageEvent => e.type === 'usage.recorded' && Boolean(e.data.model) && !e.data.model!.startsWith('<')).at(-1)?.data.model ?? null, [events])
  const live = state.status === 'running' || state.status === 'paused'
  const wantModel = state.agentModel ?? agent.defaultModel
  const wantAuth = state.agentAuth ?? agent.defaultAuth
  const nowModel = live ? (state.runModel ?? used ?? agent.defaultModel) : wantModel
  const nowAuth = live ? (state.runAuth ?? wantAuth) : wantAuth
  const switching = live && (wantModel !== nowModel || wantAuth !== nowAuth)
  const set = async (model: string | null, auth: AuthMode | null) => setError(await sendToJob(jobId, 'control', { type: 'agent', model, auth }, 'job.agent_set', (rid) => ({ model, auth, rid })))
  const left = billing?.credits?.leftUsd
  return (
    <div className="billing-chip" ref={box}>
      <button className={`chip-btn auth-${nowAuth}${switching ? ' switching' : ''}`} onClick={() => setOpen(!open)} aria-expanded={open} title={t.agent.chipHint}>
        {t.agent.thisJob} · {modelLabel(nowModel, agent)} · {t.agent.billing[nowAuth]}
        {switching && <b>→ {modelLabel(wantModel, agent)} · {t.agent.billing[wantAuth]}</b>}
      </button>
      {open && (
        <div className="billing-pop" role="dialog" aria-label={t.agent.title}>
          <h4>{t.agent.model}</h4>
          <select value={state.agentModel ?? ''} onChange={(e) => set(e.target.value || null, state.agentAuth)} aria-label={t.agent.model}>
            <option value="">{modelLabel(null, agent)}</option>
            {agent.models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </select>
          <h4>{t.agent.billingLabel}</h4>
          <div className="seg small">
            {(['subscription', 'api_key'] as const).map((a) => (
              <button key={a} className={wantAuth === a ? 'on' : ''} aria-pressed={wantAuth === a} disabled={a === 'api_key' && !agent.apiKey} onClick={() => set(state.agentModel, a)}>
                {t.agent.billing[a]}
              </button>
            ))}
          </div>
          <p className="muted small">
            {t.agent.billingExplain[wantAuth]}
            {wantAuth === 'api_key' && left !== undefined && ` ${t.billing.left(money({ amount: Math.max(0, left), currency: 'USD' }))}`}
          </p>
          {!agent.apiKey && <p className="muted small">{t.billing.noKey}</p>}
          <p className={switching ? 'warn small' : 'muted small'}>{switching ? t.agent.switching : live ? t.agent.liveNote : state.status === 'queued' ? t.agent.queuedNote : t.agent.nextRunNote}</p>
          {error && <p className="warn small">{t.sendFailed(error)}</p>}
        </div>
      )}
    </div>
  )
}

/** The tolerance profile the job is judged by; it can change until the job ends. */
export function ProfilePicker({ jobId, state }: { jobId: string; state: JobState }) {
  const { profiles, defaultProfile } = useServerInfo()
  const [error, setError] = useState<string | null>(null)
  const open = state.status === 'queued' || state.status === 'running' || state.status === 'paused'
  if (!profiles.length) return null
  return (
    <label className="job-pick">
      {t.profile}
      <select
        value={state.profile ?? defaultProfile ?? ''}
        disabled={!open}
        onChange={async (e) => {
          const profile = e.target.value
          setError(await sendToJob(jobId, 'control', { type: 'profile', profile }, 'job.profile_set', (rid) => ({ profile, rid })))
        }}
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

export function Controls({ jobId, state }: { jobId: string; state: JobState }) {
  const [confirming, setConfirming] = useState<'stop' | 'accept' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const live = state.status === 'running' || state.status === 'paused'
  useEffect(() => setConfirming(null), [state.status])
  if (!live || state.accepted) return null
  const act = async (type: 'pause' | 'resume' | 'stop' | 'accept') => {
    setConfirming(null)
    const shown = type === 'pause' ? 'job.paused' : type === 'resume' ? 'job.resumed' : 'job.stop_requested'
    setError(await sendToJob(jobId, 'control', { type }, shown, (rid) => ({ rid, ...(type === 'accept' ? { accepted: true } : {}) })))
  }
  return (
    <div className="controls">
      {confirming === 'accept' ? (
        <>
          <button className="good" onClick={() => act('accept')} title={t.controls.acceptHint}>
            {t.controls.confirmAccept}
          </button>
          <button onClick={() => setConfirming(null)}>{t.controls.cancel}</button>
        </>
      ) : confirming === 'stop' ? (
        <>
          <button className="danger" onClick={() => act('stop')}>
            {t.controls.confirmStop}
          </button>
          <button onClick={() => setConfirming(null)}>{t.controls.cancel}</button>
        </>
      ) : (
        <>
          <button className="good" onClick={() => setConfirming('accept')} title={t.controls.acceptHint}>
            {t.controls.accept}
          </button>
          {!state.stopRequested && (state.status === 'running' ? <button onClick={() => act('pause')}>{t.controls.pause}</button> : <button onClick={() => act('resume')}>{t.controls.resume}</button>)}
          {!state.stopRequested && <button onClick={() => setConfirming('stop')}>{t.controls.stop}</button>}
        </>
      )}
      {error && <span className="warn">{t.sendFailed(error)}</span>}
    </div>
  )
}

/** A result that needs review: good marks it done; bad sends it back for a correction pass with a note saying why. */
export function Review({ jobId }: { jobId: string }) {
  const [why, setWhy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const good = async () => setError(await sendToJob(jobId, 'control', { type: 'approve' }, 'job.approved', (rid) => ({ rid })))
  const bad = async () => {
    const text = why?.trim() || t.review.badDefault
    const priority: NotePriority = 'correction'
    const anchor: NoteAnchor = { kind: 'part' }
    setWhy(null)
    setError(await sendToJob(jobId, 'notes', { text, priority, anchor }, 'note.created', (noteId) => ({ noteId, text, priority, anchor })))
  }
  return (
    <div className="controls">
      {why === null ? (
        <>
          <button className="good" onClick={good} title={t.review.goodHint}>
            {t.review.good}
          </button>
          <button className="danger" onClick={() => setWhy('')} title={t.review.badHint}>
            {t.review.bad}
          </button>
        </>
      ) : (
        <>
          <input
            autoFocus
            value={why}
            maxLength={4000}
            placeholder={t.review.why}
            aria-label={t.review.why}
            onChange={(e) => setWhy(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') bad()
              if (e.key === 'Escape') setWhy(null)
            }}
          />
          <button className="danger" onClick={bad}>
            {t.review.sendBack}
          </button>
          <button onClick={() => setWhy(null)}>{t.controls.cancel}</button>
        </>
      )}
      {error && <span className="warn">{t.sendFailed(error)}</span>}
    </div>
  )
}
