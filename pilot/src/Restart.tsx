// SPDX-License-Identifier: AGPL-3.0-only
// A job started again from its scan (a running or paused one is stopped first): the part was not right, so the person changes what the run
// is given (the brief, the tolerance profile, the AI model and who pays) and queues it afresh. The server
// writes every setting before it queues the job, so the run starts with all of them.
import { useState } from 'react'
import type { JobState } from '../../shared/src/jobState.ts'
import { AgentFields } from './Header.tsx'
import { t } from './locale.ts'
import { Modal } from './Modal.tsx'
import { useServerInfo } from './server.ts'
import { post } from './util.ts'

export function Restart({ jobId, state, serving }: { jobId: string; state: JobState; serving: boolean }) {
  const { profiles, defaultProfile, agent } = useServerInfo()
  const [open, setOpen] = useState(false)
  const [brief, setBrief] = useState('')
  const [profile, setProfile] = useState('')
  const [model, setModel] = useState('')
  const [auth, setAuth] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // Filled with what the job has now, each time the dialog opens.
  const show = () => {
    setBrief(state.brief ?? '')
    setProfile(state.profile ?? defaultProfile ?? '')
    setModel(state.agentModel ?? '')
    setAuth(state.agentAuth ?? '')
    setError(null)
    setOpen(true)
  }
  const send = async () => {
    setSending(true)
    const err = await post(null, 'queue', { action: 'restart', jobId, brief, ...(profile ? { profile } : {}), model: model || null, auth: auth || null })
    setSending(false)
    setError(err)
    if (!err) setOpen(false)
  }

  const live = state.status === 'running' || state.status === 'paused'
  return (
    <>
      <button onClick={show} disabled={!serving || Boolean(state.restartRequested)} title={state.restartRequested ? t.restart.pending : serving ? t.restart.hint : t.restart.needsServe}>
        {t.restart.button}
      </button>
      {open && (
        <Modal labelledBy="restart-title" onClose={sending ? null : () => setOpen(false)}>
          <h2 id="restart-title">{t.restart.title}</h2>
          <p className="muted small">{live ? t.restart.explainLive : t.restart.explain}</p>
          <label className="field">
            <span>{t.brief.label}</span>
            <textarea value={brief} onChange={(e) => setBrief(e.target.value)} rows={5} maxLength={4000} placeholder={t.brief.placeholder} disabled={sending} autoFocus />
          </label>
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
              {t.sendFailed(error)}
            </p>
          )}
          <div className="modal-actions">
            <button onClick={() => setOpen(false)} disabled={sending}>
              {t.controls.cancel}
            </button>
            <button className="primary" onClick={send} disabled={sending}>
              {t.restart.send}
            </button>
          </div>
        </Modal>
      )}
    </>
  )
}
