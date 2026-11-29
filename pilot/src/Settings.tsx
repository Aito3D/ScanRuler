// SPDX-License-Identifier: AGPL-3.0-only
// The settings page: what an operator changes without editing config.json. The server writes them to
// config.local.json and the next job started takes them; a job running keeps the ones it started with.
import { useEffect, useState } from 'react'
import { t } from './locale.ts'
import { forgetServerInfo, useServerInfo } from './server.ts'

export interface Settings {
  maxParallel: number
  defaultProfile: string
  model: string | null
  onCreditExhausted: 'pause_queue' | 'fallback_subscription'
  budgets: { maxCorrectionIterations: number; maxAgentTurns: number; maxWallClockMin: number; maxTokens: number }
}

const BUDGETS = ['maxAgentTurns', 'maxWallClockMin', 'maxTokens', 'maxCorrectionIterations'] as const

export function SettingsView() {
  const { profiles, agent } = useServerInfo()
  const [s, setS] = useState<Settings | null>(null)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  useEffect(() => {
    fetch('/api/settings')
      .then(async (r) => (r.ok ? setS(await r.json()) : setMsg({ ok: false, text: t.settings.needServe })))
      .catch((e) => setMsg({ ok: false, text: String(e) }))
  }, [])
  if (!s) return <section className="settings">{msg && <p className="warn">{msg.text}</p>}</section>
  const set = (o: Partial<Settings>) => {
    setMsg(null)
    setS({ ...s, ...o })
  }
  const save = async () => {
    try {
      const r = await fetch('/api/settings', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(s) })
      const j = await r.json()
      if (!r.ok) return setMsg({ ok: false, text: j.error ?? String(r.status) })
      setS(j)
      forgetServerInfo()
      setMsg({ ok: true, text: t.settings.saved })
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) })
    }
  }
  return (
    <section className="settings">
      <form
        className="card"
        onSubmit={(e) => {
          e.preventDefault()
          save()
        }}
      >
        <h2>{t.settings.queue}</h2>
        <label className="field">
          <span>{t.settings.maxParallel}</span>
          <input type="number" min={1} max={8} step={1} value={s.maxParallel} onChange={(e) => set({ maxParallel: Number(e.target.value) })} />
          <small>{t.settings.maxParallelHint}</small>
        </label>
        <label className="field">
          <span>{t.settings.onCreditExhausted}</span>
          <select value={s.onCreditExhausted} onChange={(e) => set({ onCreditExhausted: e.target.value as Settings['onCreditExhausted'] })}>
            <option value="pause_queue">{t.settings.pauseQueue}</option>
            <option value="fallback_subscription">{t.settings.fallback}</option>
          </select>
        </label>

        <h2>{t.settings.defaults}</h2>
        <div className="field-row">
          <label className="field">
            <span>{t.profile}</span>
            <select value={s.defaultProfile} onChange={(e) => set({ defaultProfile: e.target.value })}>
              {profiles.map((p) => (
                <option key={p.name} value={p.name}>
                  {p.label}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>{t.settings.model}</span>
            <select value={s.model ?? ''} onChange={(e) => set({ model: e.target.value || null })}>
              <option value="">{t.settings.cliDefault}</option>
              {agent.models.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </select>
          </label>
        </div>

        <h2>{t.settings.budgets}</h2>
        <div className="field-row">
          {BUDGETS.map((k) => (
            <label key={k} className="field">
              <span>{t.settings.budget[k]}</span>
              <input type="number" min={k === 'maxCorrectionIterations' ? 0 : 1} step={1} value={s.budgets[k]} onChange={(e) => set({ budgets: { ...s.budgets, [k]: Number(e.target.value) } })} />
            </label>
          ))}
        </div>

        <div className="modal-actions">
          {msg && <span className={msg.ok ? 'ok' : 'warn'}>{msg.text}</span>}
          <button className="primary" type="submit">
            {t.settings.save}
          </button>
        </div>
      </form>
    </section>
  )
}
