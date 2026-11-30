// SPDX-License-Identifier: AGPL-3.0-only
// The settings page: what an operator changes without editing config.json. The server writes them to
// config.local.json and the next job started takes them; a job running keeps the ones it started with.
import { useEffect, useState, type ReactNode } from 'react'
import { t } from './locale.ts'
import { forgetServerInfo, useServerInfo, type ProfileInfo } from './server.ts'

export interface Settings {
  maxParallel: number
  defaultProfile: string
  model: string | null
  onCreditExhausted: 'pause_queue' | 'fallback_subscription'
  budgets: { maxCorrectionIterations: number; maxAgentTurns: number; maxWallClockMin: number; maxTokens: number }
}

const MAX_PARALLEL = 8
/** Tokens are typed in millions: a budget of 3000000 reads as 3. */
const MILLION = 1_000_000

const same = (a: Settings, b: Settings) => JSON.stringify(a) === JSON.stringify(b)

/** A section: what it is for on the left, its controls on the right. */
function Section({ id, title, about, children }: { id: string; title: string; about: string; children: ReactNode }) {
  return (
    <section className="set-section" aria-labelledby={id}>
      <div className="set-about">
        <h2 id={id}>{title}</h2>
        <p>{about}</p>
      </div>
      <div className="set-controls">{children}</div>
    </section>
  )
}

/** One choice of a few, each with what it does: radio buttons drawn as rows. */
function Choice<T extends string>({ name, value, options, onChange }: { name: string; value: T; options: { value: T; title: ReactNode; detail?: ReactNode }[]; onChange: (v: T) => void }) {
  return (
    <div className="set-choices" role="radiogroup">
      {options.map((o) => (
        <label key={o.value} className={`set-choice${o.value === value ? ' on' : ''}`}>
          <input type="radio" name={name} value={o.value} checked={o.value === value} onChange={() => onChange(o.value)} />
          <span className="set-choice-title">{o.title}</span>
          {o.detail && <span className="set-choice-detail">{o.detail}</span>}
        </label>
      ))}
    </div>
  )
}

const criteria = (p: ProfileInfo) =>
  [
    t.settings.profileTolerance(p.tolerance),
    p.minWithinPct !== undefined && t.settings.profileWithin(p.minWithinPct),
    p.maxDeviation !== undefined && t.settings.profileP99(p.maxDeviation),
    p.maxVolumeErrorPct !== undefined && t.settings.profileVolume(p.maxVolumeErrorPct),
    p.edgeBreak ? t.settings.profileEdge(p.edgeBreak) : null,
  ].filter(Boolean) as string[]

export function SettingsView() {
  const { profiles, agent } = useServerInfo()
  const [saved, setSaved] = useState<Settings | null>(null)
  const [s, setS] = useState<Settings | null>(null)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [saving, setSaving] = useState(false)
  useEffect(() => {
    fetch('/api/settings')
      .then(async (r) => {
        if (!r.ok) return setMsg({ ok: false, text: t.settings.needServe })
        const got = (await r.json()) as Settings
        setSaved(got)
        setS(got)
      })
      .catch((e) => setMsg({ ok: false, text: String(e) }))
  }, [])
  if (!s || !saved)
    return (
      <div className="settings">
        <div className="set-page">{msg ? <p className="set-empty warn">{msg.text}</p> : <p className="set-empty muted">{t.settings.loading}</p>}</div>
      </div>
    )
  const dirty = !same(s, saved)
  const set = (o: Partial<Settings>) => {
    setMsg(null)
    setS({ ...s, ...o })
  }
  const budget = (o: Partial<Settings['budgets']>) => set({ budgets: { ...s.budgets, ...o } })
  const save = async () => {
    setSaving(true)
    try {
      const r = await fetch('/api/settings', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(s) })
      const j = await r.json()
      if (!r.ok) return setMsg({ ok: false, text: j.error ?? String(r.status) })
      setSaved(j)
      setS(j)
      forgetServerInfo()
      setMsg({ ok: true, text: t.settings.saved })
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) })
    } finally {
      setSaving(false)
    }
  }
  const parallel = (n: number) => set({ maxParallel: Math.min(MAX_PARALLEL, Math.max(1, Math.round(n) || 1)) })

  return (
    <div className="settings">
      <form
        className="set-page"
        onSubmit={(e) => {
          e.preventDefault()
          if (dirty && !saving) save()
        }}
      >
        <header className="set-head">
          <h1>{t.settings.title}</h1>
          <p>{t.settings.intro}</p>
        </header>

        <Section id="set-queue" title={t.settings.queue} about={t.settings.queueAbout}>
          <div className="set-field">
            <span className="set-label" id="set-parallel-label">
              {t.settings.maxParallel}
            </span>
            <div className="set-stepper" role="group" aria-labelledby="set-parallel-label">
              <button type="button" onClick={() => parallel(s.maxParallel - 1)} disabled={s.maxParallel <= 1} aria-label={t.settings.fewer}>
                −
              </button>
              <input type="number" min={1} max={MAX_PARALLEL} step={1} value={s.maxParallel} onChange={(e) => parallel(Number(e.target.value))} aria-labelledby="set-parallel-label" />
              <button type="button" onClick={() => parallel(s.maxParallel + 1)} disabled={s.maxParallel >= MAX_PARALLEL} aria-label={t.settings.more}>
                +
              </button>
            </div>
            <small>{t.settings.parallelCost(s.maxParallel)}</small>
          </div>
          <div className="set-field">
            <span className="set-label">{t.settings.onCreditExhausted}</span>
            <Choice
              name="credit"
              value={s.onCreditExhausted}
              onChange={(v) => set({ onCreditExhausted: v })}
              options={[
                { value: 'pause_queue', title: t.settings.pauseQueue, detail: t.settings.pauseQueueDetail },
                { value: 'fallback_subscription', title: t.settings.fallback, detail: t.settings.fallbackDetail },
              ]}
            />
          </div>
        </Section>

        <Section id="set-profile" title={t.settings.profileTitle} about={t.settings.profileAbout}>
          <Choice
            name="profile"
            value={s.defaultProfile}
            onChange={(v) => set({ defaultProfile: v })}
            options={profiles.map((p) => ({
              value: p.name,
              title: p.label,
              detail: (
                <span className="set-criteria">
                  {criteria(p).map((c) => (
                    <span key={c}>{c}</span>
                  ))}
                </span>
              ),
            }))}
          />
        </Section>

        <Section id="set-model" title={t.settings.model} about={t.settings.modelAbout}>
          <div className="seg set-seg" role="radiogroup" aria-labelledby="set-model">
            {[{ id: '', label: t.settings.cliDefault }, ...agent.models].map((m) => (
              <button key={m.id} type="button" role="radio" aria-checked={(s.model ?? '') === m.id} className={(s.model ?? '') === m.id ? 'on' : ''} onClick={() => set({ model: m.id || null })}>
                {m.label}
              </button>
            ))}
          </div>
        </Section>

        <Section id="set-budgets" title={t.settings.budgets} about={t.settings.budgetsAbout}>
          <div className="set-budgets">
            <label className="set-field">
              <span className="set-label">{t.settings.budget.maxAgentTurns}</span>
              <span className="set-unit">
                <input type="number" min={1} step={10} value={s.budgets.maxAgentTurns} onChange={(e) => budget({ maxAgentTurns: Number(e.target.value) })} />
                <span>{t.settings.unitTurns}</span>
              </span>
            </label>
            <label className="set-field">
              <span className="set-label">{t.settings.budget.maxWallClockMin}</span>
              <span className="set-unit">
                <input type="number" min={1} step={5} value={s.budgets.maxWallClockMin} onChange={(e) => budget({ maxWallClockMin: Number(e.target.value) })} />
                <span>{t.settings.unitMin}</span>
              </span>
            </label>
            <label className="set-field">
              <span className="set-label">{t.settings.budget.maxTokens}</span>
              <span className="set-unit">
                <input type="number" min={0.1} step={0.5} value={s.budgets.maxTokens / MILLION} onChange={(e) => budget({ maxTokens: Math.round(Number(e.target.value) * MILLION) })} />
                <span>{t.settings.unitMillion}</span>
              </span>
            </label>
            <label className="set-field">
              <span className="set-label">{t.settings.budget.maxCorrectionIterations}</span>
              <span className="set-unit">
                <input type="number" min={0} step={1} value={s.budgets.maxCorrectionIterations} onChange={(e) => budget({ maxCorrectionIterations: Number(e.target.value) })} />
                <span>{t.settings.unitPasses}</span>
              </span>
            </label>
          </div>
          <small>{t.settings.budgetsHint}</small>
        </Section>

        <div className={`set-bar${dirty || msg ? ' show' : ''}`} aria-live="polite">
          {msg ? <span className={msg.ok ? 'ok' : 'warn'}>{msg.text}</span> : <span className="muted">{t.settings.unsaved}</span>}
          <span className="spacer" />
          {dirty && (
            <button type="button" onClick={() => (setS(saved), setMsg(null))} disabled={saving}>
              {t.settings.discard}
            </button>
          )}
          <button className="primary" type="submit" disabled={!dirty || saving}>
            {saving ? t.settings.saving : t.settings.save}
          </button>
        </div>
      </form>
    </div>
  )
}
