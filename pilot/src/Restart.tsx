// SPDX-License-Identifier: AGPL-3.0-only
// An ended job started again from its scan: the part was not right, so the person changes what the run
// is given (the brief, the tolerance profile, the AI model and who pays) and queues it afresh. The server
// writes every setting before it queues the job, so the run starts with all of them.
import { useState } from 'react'
import type { JobState } from '../../shared/src/jobState.ts'
import { t } from './locale.ts'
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

  return (
    <>
      <button onClick={show} disabled={!serving} title={serving ? t.restart.hint : t.restart.needsServe}>
        {t.restart.button}
      </button>
      {open && (
        <div className="modal-veil" onClick={() => !sending && setOpen(false)}>
          <div className="modal" role="dialog" aria-modal="true" aria-labelledby="restart-title" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.key === 'Escape' && !sending && setOpen(false)}>
            <h2 id="restart-title">{t.restart.title}</h2>
            <p className="muted small">{t.restart.explain}</p>
            <label className="field">
              <span>{t.brief.label}</span>
              <textarea value={brief} onChange={(e) => setBrief(e.target.value)} rows={5} maxLength={4000} placeholder={t.brief.placeholder} disabled={sending} autoFocus />
            </label>
            <label className="field">
              <span>{t.profile}</span>
              <select value={profile} onChange={(e) => setProfile(e.target.value)} disabled={sending}>
                {profiles.map((p) => (
                  <option key={p.name} value={p.name}>
                    {p.label} (±{p.tolerance} mm)
                  </option>
                ))}
              </select>
            </label>
            <div className="field-row">
              <label className="field">
                <span>{t.agent.model}</span>
                <select value={model} onChange={(e) => setModel(e.target.value)} disabled={sending}>
                  <option value="">
                    {t.agent.defaultModel}
                    {agent.defaultModel ? ` (${agent.models.find((m) => m.id === agent.defaultModel)?.label ?? agent.defaultModel})` : ''}
                  </option>
                  {agent.models.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span>{t.agent.billingLabel}</span>
                <select value={auth} onChange={(e) => setAuth(e.target.value)} disabled={sending}>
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
          </div>
        </div>
      )}
    </>
  )
}
