// SPDX-License-Identifier: AGPL-3.0-only
// A button for what cannot be taken back (stop, good part, delete): instead of asking to confirm, it is held for a
// second while its outline lights up from the top centre round both sides; let go before the outline closes and
// nothing happens.
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { t } from './locale.ts'

export const HOLD_MS = 1000

export function HoldButton({ className = '', title, label, disabled, role, onHold, children }: { className?: string; title: string; label?: string; disabled?: boolean; role?: string; onHold: () => void; children: ReactNode }) {
  const [holding, setHolding] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const stop = () => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = null
    setHolding(false)
  }
  const start = () => {
    if (timer.current || disabled) return
    setHolding(true)
    timer.current = setTimeout(() => {
      timer.current = null
      setHolding(false)
      onHold()
    }, HOLD_MS)
  }
  useEffect(() => stop, [])
  return (
    <button
      className={`hold ${className}${holding ? ' holding' : ''}`}
      style={{ '--hold': `${HOLD_MS}ms` } as CSSProperties}
      disabled={disabled}
      role={role}
      title={disabled ? title : t.holdTo(title)}
      aria-label={label}
      onPointerDown={(e) => e.button === 0 && start()}
      onPointerUp={stop}
      onPointerLeave={stop}
      onPointerCancel={stop}
      onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && !e.repeat && (e.preventDefault(), start())}
      onKeyUp={stop}
      onBlur={stop}
    >
      {children}
    </button>
  )
}
