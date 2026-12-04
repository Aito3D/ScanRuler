// SPDX-License-Identifier: AGPL-3.0-only
// A job started again from its scan (a running or paused one is stopped first): the part was not right, so the person changes what the run
// is given (the brief, the tolerance profile, the AI model and who pays) and queues it afresh. The server
// writes every setting before it queues the job, so the run starts with all of them.
import { useState } from 'react'
import type { JobState } from '../../shared/src/jobState.ts'
import { briefOf, IntakeFields, useIntake } from './AddScan.tsx'
import { AgentFields } from './Header.tsx'
import { t } from './locale.ts'
import { Icon } from './icons.tsx'
import { Modal } from './Modal.tsx'
import { ScanPreview } from './ScanPreview.tsx'
import { useServerInfo } from './server.ts'
import { post } from './util.ts'
import { Dictate } from './Dictate.tsx'

export function Restart({ jobId, state, serving }: { jobId: string; state: JobState; serving: boolean }) {
  const { profiles, defaultProfile, agent } = useServerInfo()
  const [open, setOpen] = useState(false)
  const [brief, setBrief] = useState('')
  const [profile, setProfile] = useState('')
  const [model, setModel] = useState('')
  const [auth, setAuth] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const intake = useIntake(setBrief, setError)
  const busy = sending || Boolean(intake.drafting)

  // Filled with what the job has now, each time the dialog opens.
  const show = () => {
    setBrief(state.brief ?? '')
    setProfile(state.profile ?? defaultProfile ?? '')
    setModel(state.agentModel ?? '')
    setAuth(state.agentAuth ?? '')
    setError(null)
    intake.reset()
    setOpen(true)
  }
  const close = () => {
    intake.reset()
    setOpen(false)
  }
  /** The intake reads the job's own scan, already on the server. */
  const draft = () => intake.draft({ job: jobId, line: brief.trim(), ...(profile ? { profile } : {}), ...(auth ? { auth } : {}) })
  const send = async () => {
    setSending(true)
    const err = await post(null, 'queue', { action: 'restart', jobId, brief: briefOf(brief, intake.questions), ...(profile ? { profile } : {}), model: model || null, auth: auth || null })
    setSending(false)
    setError(err && t.sendFailed(err))
    if (!err) setOpen(false)
  }

  const live = state.status === 'running' || state.status === 'paused'
  return (
    <>
      <button className="icon-btn" onClick={show} disabled={!serving || Boolean(state.restartRequested)} title={state.restartRequested ? t.restart.pending : serving ? t.restart.hint : t.restart.needsServe} aria-label={t.restart.button}>
        <Icon name="restart" />
      </button>
      {open && (
        <Modal labelledBy="restart-title" onClose={sending ? null : close} wide>
          <h2 id="restart-title">{t.restart.title}</h2>
          <p className="muted small">{live ? t.restart.explainLive : t.restart.explain}</p>
          <div className="add-scan-body">
          <div className="add-scan-look">
            <ScanPreview url={`/api/jobs/${encodeURIComponent(jobId)}/scan.bin`} />
            {intake.views && <img className="intake-views" src={intake.views} alt={t.brief.intakeViews} />}
          </div>
          <div className="add-scan-form">
          <label className="field">
            <span>{t.brief.label}</span>
            <span className="dictate-field">
              <textarea value={brief} onChange={(e) => setBrief(e.target.value)} rows={5} maxLength={4000} placeholder={t.brief.placeholder} disabled={busy} autoFocus />
              <Dictate value={brief} onText={setBrief} disabled={busy} />
            </span>
          </label>
          <IntakeFields intake={intake} onDraft={draft} disabled={sending} />
          <label className="field">
            <span>{t.profile}</span>
            <select value={profile} onChange={(e) => setProfile(e.target.value)} disabled={sending}>
              {profiles.map((p) => (
                <option key={p.name} value={p.name}>
                  {t.profileOption(p.label, p.tolerance)}
                </option>
              ))}
            </select>
          </label>
          <AgentFields agent={agent} model={model} setModel={setModel} auth={auth} setAuth={setAuth} disabled={sending} />
          {error && (
            <p className="warn" role="alert">
              {error}
            </p>
          )}
          </div>
          </div>
          <div className="modal-actions">
            <button onClick={close} disabled={sending}>
              {t.controls.cancel}
            </button>
            <button className="primary" onClick={send} disabled={busy}>
              {t.restart.send}
            </button>
          </div>
        </Modal>
      )}
    </>
  )
}
