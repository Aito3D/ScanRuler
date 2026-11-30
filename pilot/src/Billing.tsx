// SPDX-License-Identifier: AGPL-3.0-only
// The header's billing chip: who pays for new jobs, and how much API credit is
// left (the Console's balance as entered, less what runs on credits cost since).
import { useEffect, useRef, useState } from 'react'
import { t } from './locale.ts'
import { updateBilling, useBilling } from './server.ts'
import { money } from './util.ts'

const usd = (amount: number) => money({ amount, currency: 'USD' })

export function BillingChip() {
  const b = useBilling()
  const [open, setOpen] = useState(false)
  const [balance, setBalance] = useState('')
  const [error, setError] = useState<string | null>(null)
  const box = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!open) return
    const away = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false)
    window.addEventListener('mousedown', away)
    return () => window.removeEventListener('mousedown', away)
  }, [open])
  if (!b) return null
  const c = b.credits
  const low = c !== null && (c.leftUsd < 10 || c.leftUsd < c.balanceUsd * 0.1)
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
      <button ref={trigger} className={`chip-btn auth-${b.defaultAuth}${low ? ' low' : ''}`} onClick={() => setOpen(!open)} aria-expanded={open} title={t.billing.hint}>
        {t.billing.chip(b.defaultAuth === 'api_key' ? t.agent.billing.api_key : t.agent.billing.subscription)}
        {c && <b>{t.billing.left(usd(Math.max(0, c.leftUsd)))}</b>}
      </button>
      {open && (
        <div className="billing-pop" role="dialog" aria-label={t.billing.title}>
          <h4>{t.billing.defaultTitle}</h4>
          <div className="seg small">
            {(['subscription', 'api_key'] as const).map((a) => (
              <button key={a} className={b.defaultAuth === a ? 'on' : ''} aria-pressed={b.defaultAuth === a} disabled={a === 'api_key' && !b.apiKey} onClick={async () => setError(await updateBilling({ defaultAuth: a }))}>
                {t.agent.billing[a]}
              </button>
            ))}
          </div>
          <p className="muted small">{t.agent.billingExplain[b.defaultAuth]}</p>
          {!b.apiKey && <p className="warn small">{t.billing.noKey}</p>}
          <h4>{t.billing.creditsTitle}</h4>
          {c ? (
            <div className="credit-lines">
              <span>{t.billing.entered(usd(c.balanceUsd), new Date(c.asOf).toLocaleString('en-GB', { dateStyle: 'short', timeStyle: 'short' }))}</span>
              <span>{t.billing.spent(usd(c.spentUsd))}</span>
              <b className={low ? 'warn' : ''}>{t.billing.left(usd(c.leftUsd))}</b>
            </div>
          ) : (
            <p className="muted small">{t.billing.noBalance}</p>
          )}
          <form
            className="balance-form"
            onSubmit={async (e) => {
              e.preventDefault()
              const v = Number(balance)
              if (!balance.trim() || !Number.isFinite(v) || v < 0) return setError(t.billing.badAmount)
              const err = await updateBilling({ balanceUsd: v })
              setError(err)
              if (!err) setBalance('')
            }}
          >
            <label>
              $ <input type="number" min={0} step={0.01} value={balance} onChange={(e) => setBalance(e.target.value)} placeholder={c ? c.leftUsd.toFixed(2) : '200.00'} aria-label={t.billing.balanceLabel} />
            </label>
            <button type="submit">{t.billing.update}</button>
          </form>
          <p className="muted small">{t.billing.how}</p>
          {error && <p className="warn small">{t.sendFailed(error)}</p>}
        </div>
      )}
    </div>
  )
}
