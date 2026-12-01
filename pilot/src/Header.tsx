// SPDX-License-Identifier: AGPL-3.0-only
// The header's job controls: run time and usage, the job's agent and profile, pause/stop and the review.

import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import type { AuthMode, JournalEvent } from '../../shared/src/journal.ts'
import type { JobState } from '../../shared/src/jobState.ts'
import { Icon } from './icons.tsx'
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
export function RunUsage({ usage: u, job }: { usage: Usage; job?: Usage }) {
  if (!u.turns && !u.input) return null
  // Earlier runs of the part are said in the hint, not added to this run's figures.
  const earlier = job && job.input + job.output > u.input + u.output
  return (
    <span className="run-usage" title={earlier ? t.agent.usageRunHint(tokens(job.input + job.output), job.cost ? `${job.estimated ? '≈ ' : ''}${money(job.cost)}` : null) : t.agent.usageHint}>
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

type Control = 'pause' | 'resume' | 'stop' | 'accept'
/** The event each control shows at once, before the journal confirms it. */
const SHOWN = { pause: 'job.paused', resume: 'job.resumed', stop: 'job.stop_requested', accept: 'job.stop_requested' } as const

/** `children` (the restart) sits with the run buttons, before the good part, which ends the header. */
export function Controls({ jobId, state, children }: { jobId: string; state: JobState; children?: ReactNode }) {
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
          {!state.stopRequested &&
            (state.status === 'running' ? (
              <button className="icon-btn" disabled={sending} onClick={() => act('pause')} title={t.controls.pauseHint} aria-label={t.controls.pause}>
                <Icon name="pause" />
              </button>
            ) : (
              !state.resumeWaiting && (
                <button className="icon-btn" disabled={sending} onClick={() => act('resume')} title={t.controls.resume} aria-label={t.controls.resume}>
                  <Icon name="play" />
                </button>
              )
            ))}
          {!state.stopRequested && (
            <button className="icon-btn" disabled={sending} onClick={() => setConfirming('stop')} title={t.controls.stop} aria-label={t.controls.stop}>
              <Icon name="stop" />
            </button>
          )}
          {children}
          <span className="vr" />
          <button className="good big" disabled={sending} onClick={() => setConfirming('accept')} title={t.controls.acceptHint}>
            <Icon name="check" />
            {t.controls.accept}
          </button>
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
          <button className="danger big pair" onClick={bad} title={openNotes ? t.review.badOpenHint : t.review.badHint}>
            <Icon name="close" />
            {t.review.bad}
          </button>
          <button className="good big pair" onClick={good} title={t.review.goodHint}>
            <Icon name="check" />
            {t.review.good}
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
  const blocked = !usable ? t.chooseResult.noStep : !serving ? t.chooseResult.needsServe : null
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
        <button className="good big" disabled={Boolean(blocked)} onClick={() => setConfirming(true)} title={blocked ?? t.rescue.hint(n)}>
          <Icon name="check" />
          {t.controls.accept}
        </button>
      )}
      {error && <span className="warn">{t.sendFailed(error)}</span>}
    </div>
  )
}

/** The ⋯ button: what the header needs only now and then (report, STEP while the run goes on, delete). */
export function MoreMenu({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!open) return
    const away = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false)
    window.addEventListener('mousedown', away)
    return () => window.removeEventListener('mousedown', away)
  }, [open])
  return (
    <div
      className="more-menu"
      ref={box}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || !open) return
        setOpen(false)
        trigger.current?.focus()
      }}
    >
      <button ref={trigger} className={`icon-btn ghost${open ? ' active' : ''}`} onClick={() => setOpen(!open)} aria-expanded={open} aria-label={t.more} title={t.more}>
        <Icon name="more" />
      </button>
      {open && (
        <div className="billing-pop more-pop" role="dialog" aria-label={t.more}>
          {children}
        </div>
      )}
    </div>
  )
}

/** The ⋯ menu's last line. Deleting cannot be undone: the button is held for a second, its fill showing how long is left. */
export const HOLD_MS = 1000
export function DeleteJob({ jobId, serving }: { jobId: string; serving: boolean }) {
  const [holding, setHolding] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const stop = () => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = null
    setHolding(false)
  }
  const start = () => {
    if (timer.current) return
    setHolding(true)
    timer.current = setTimeout(async () => {
      timer.current = null
      setHolding(false)
      setError(await post(null, 'queue', { action: 'delete', jobId }))
    }, HOLD_MS)
  }
  useEffect(() => stop, [])
  return (
    <>
      <button
        className={`menu-item hold-delete${holding ? ' holding' : ''}`}
        style={{ '--hold': `${HOLD_MS}ms` } as CSSProperties}
        disabled={!serving}
        title={serving ? t.queue.deleteHint : t.queue.deleteNeedsServe}
        onPointerDown={(e) => e.button === 0 && start()}
        onPointerUp={stop}
        onPointerLeave={stop}
        onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && !e.repeat && (e.preventDefault(), start())}
        onKeyUp={stop}
        onBlur={stop}
      >
        <Icon name="trash" />
        {holding ? t.queue.holdingDelete : t.queue.holdDelete}
      </button>
      {error && <span className="warn small">{t.sendFailed(error)}</span>}
    </>
  )
}
