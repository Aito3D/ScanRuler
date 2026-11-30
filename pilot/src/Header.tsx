// SPDX-License-Identifier: AGPL-3.0-only
// The header's job controls: run time and usage, the job's agent and profile, pause/stop and the review.

import { useEffect, useMemo, useRef, useState } from 'react'
import type { AuthMode, JournalEvent } from '../../shared/src/journal.ts'
import type { JobState } from '../../shared/src/jobState.ts'
import { t } from './locale.ts'
import { useBilling, useServerInfo, type AgentInfo } from './server.ts'
import { clock, modelLabel, money, post, sendToJob, tokens, useNow, type Usage, type UsageEvent } from './util.ts'

/** How long the run has taken: ticking while it runs, its final time once it ended. `now` is for tests; left out, it keeps its own clock. */
export function Elapsed({ state, now }: { state: JobState; now?: number }) {
  const ticking = useNow((state.status === 'running' || state.status === 'paused') && now === undefined)
  if (!state.runStarted) return null
  const end = state.runEnded ? Date.parse(state.runEnded) : (now ?? ticking)
  return (
    <span className="elapsed" title={t.elapsed}>
      ⏱ {clock(end - Date.parse(state.runStarted))}
    </span>
  )
}

/** Next to the run time: the tokens used and the agent's turns (usageOf, worked out once for the page). */
export function RunUsage({ usage: u }: { usage: Usage }) {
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
  const trigger = useRef<HTMLButtonElement>(null)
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
    <div
      className="billing-chip"
      ref={box}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || !open) return
        setOpen(false)
        trigger.current?.focus()
      }}
    >
      <button ref={trigger} className={`chip-btn auth-${nowAuth}${switching ? ' switching' : ''}`} onClick={() => setOpen(!open)} aria-expanded={open} title={t.agent.chipHint}>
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

/** The AI model and who pays, as a new run will take them; '' leaves each to the server's default. */
export function AgentFields({ agent, model, setModel, auth, setAuth, disabled }: { agent: AgentInfo; model: string; setModel: (m: string) => void; auth: string; setAuth: (a: string) => void; disabled: boolean }) {
  return (
    <div className="field-row">
      <label className="field">
        <span>{t.agent.model}</span>
        <select value={model} onChange={(e) => setModel(e.target.value)} disabled={disabled}>
          <option value="">{modelLabel(null, agent)}</option>
          {agent.models.map((m) => (
            <option key={m.id} value={m.id}>
              {m.label}
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        <span>{t.agent.billingLabel}</span>
        <select value={auth} onChange={(e) => setAuth(e.target.value)} disabled={disabled}>
          <option value="">
            {t.agent.defaultModel} ({t.agent.billing[agent.defaultAuth]})
          </option>
          <option value="subscription">{t.agent.billing.subscription}</option>
          <option value="api_key" disabled={!agent.apiKey}>
            {t.agent.billing.api_key}
            {agent.apiKey ? '' : ` — ${t.agent.noKey}`}
          </option>
        </select>
      </label>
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
            {t.profileOption(p.label, p.tolerance)}
          </option>
        ))}
      </select>
      {error && <span className="warn">{t.sendFailed(error)}</span>}
    </label>
  )
}

type Control = 'pause' | 'resume' | 'stop' | 'accept'
/** The event each control shows at once, before the journal confirms it. */
const SHOWN = { pause: 'job.paused', resume: 'job.resumed', stop: 'job.stop_requested', accept: 'job.stop_requested' } as const

export function Controls({ jobId, state }: { jobId: string; state: JobState }) {
  const [confirming, setConfirming] = useState<'stop' | 'accept' | null>(null)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const live = state.status === 'running' || state.status === 'paused'
  useEffect(() => setConfirming(null), [state.status, state.stopRequested])
  if (!live) return null
  // Accepted: nothing left to ask, but the run still validates and exports; say so rather than go blank.
  if (state.accepted) return <div className="controls"><span className="control-state">{t.controls.accepted}</span></div>
  const act = async (type: Control) => {
    setConfirming(null)
    setSending(true)
    setError(await sendToJob(jobId, 'control', { type }, SHOWN[type], (rid) => ({ rid, ...(type === 'accept' ? { accepted: true } : {}) })))
    setSending(false)
  }
  return (
    <div className="controls">
      {state.stopRequested && <span className="control-state">{t.controls.stopping}</span>}
      {state.status === 'paused' && state.resumeWaiting && !state.stopRequested && (
        <span className="control-state" title={t.controls.waitingSlotHint}>
          {t.controls.waitingSlot}
        </span>
      )}
      {confirming === 'accept' ? (
        <>
          <button className="good" disabled={sending} onClick={() => act('accept')} title={t.controls.acceptHint}>
            {t.controls.confirmAccept}
          </button>
          <button onClick={() => setConfirming(null)}>{t.controls.cancel}</button>
        </>
      ) : confirming === 'stop' ? (
        <>
          <button className="danger" disabled={sending} onClick={() => act('stop')} title={t.controls.stopHint}>
            {t.controls.confirmStop}
          </button>
          <button onClick={() => setConfirming(null)}>{t.controls.cancel}</button>
        </>
      ) : (
        <>
          <button className="good" disabled={sending} onClick={() => setConfirming('accept')} title={t.controls.acceptHint}>
            {t.controls.accept}
          </button>
          {!state.stopRequested &&
            (state.status === 'running' ? (
              <button disabled={sending} onClick={() => act('pause')} title={t.controls.pauseHint}>
                {t.controls.pause}
              </button>
            ) : (
              !state.resumeWaiting && (
                <button disabled={sending} onClick={() => act('resume')}>
                  {t.controls.resume}
                </button>
              )
            ))}
          {!state.stopRequested && (
            <button disabled={sending} onClick={() => setConfirming('stop')}>
              {t.controls.stop}
            </button>
          )}
        </>
      )}
      {error && <span className="warn">{t.sendFailed(error)}</span>}
    </div>
  )
}

/** A result that needs review: good marks it done. Bad asks no reason: with notes still open the agent goes back to them at once;
 *  with none the job waits for the person's notes, and the first one sent re-queues it for a correction pass. */
export function Review({ jobId, openNotes, onHold }: { jobId: string; openNotes: number; onHold: () => void }) {
  const [held, setHeld] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const good = async () => setError(await sendToJob(jobId, 'control', { type: 'approve' }, 'job.approved', (rid) => ({ rid })))
  const bad = async () => {
    if (openNotes) return setError(await post(jobId, 'queue', { action: 'rework', jobId }))
    setHeld(true)
    onHold()
  }
  return (
    <div className="controls">
      {held ? (
        <span className="warn">{t.review.held}</span>
      ) : (
        <>
          <button className="good" onClick={good} title={t.review.goodHint}>
            {t.review.good}
          </button>
          <button className="danger" onClick={bad} title={openNotes ? t.review.badOpenHint : t.review.badHint}>
            {t.review.bad}
          </button>
        </>
      )}
      {error && <span className="warn">{t.sendFailed(error)}</span>}
    </div>
  )
}

/** A failed run whose model is right all the same (the export failed, say): the snapshot on show becomes the
 *  job's result and the job is done, as Set as the final part does from the timeline. */
export function Rescue({ n, usable, later, serving, onChoose }: { n: number; usable: boolean; later: number; serving: boolean; onChoose: (n: number) => Promise<string | null> }) {
  const [confirming, setConfirming] = useState(false)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => setConfirming(false), [n])
  const blocked = !usable ? t.chooseResult.noProject : !serving ? t.chooseResult.needsServe : null
  const go = async () => {
    setSending(true)
    setError(await onChoose(n))
    setSending(false)
    setConfirming(false)
  }
  return (
    <div className="controls">
      {confirming ? (
        <>
          <button className="good" disabled={sending} onClick={go} title={t.chooseResult.confirmText(n, later)}>
            {t.rescue.confirm(n)}
          </button>
          <button onClick={() => setConfirming(false)}>{t.controls.cancel}</button>
        </>
      ) : (
        <button className="good" disabled={Boolean(blocked)} onClick={() => setConfirming(true)} title={blocked ?? t.rescue.hint(n)}>
          {t.controls.accept}
        </button>
      )}
      {error && <span className="warn">{t.sendFailed(error)}</span>}
    </div>
  )
}
