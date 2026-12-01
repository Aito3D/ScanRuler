// SPDX-License-Identifier: AGPL-3.0-only
// A modal dialog over a veil: Escape or a click on the veil closes it wherever the focus is, Tab stays
// inside it, and the focus goes back to what opened it once it closes.
import { useEffect, useRef, type ReactNode } from 'react'

const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

/** `onClose` is null while the dialog must stay (a request on its way). */
export function Modal({ labelledBy, onClose, children, wide = false }: { labelledBy: string; onClose: (() => void) | null; children: ReactNode; wide?: boolean }) {
  const box = useRef<HTMLDivElement>(null)
  const close = useRef(onClose)
  close.current = onClose
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null
    // Focus starts inside, on the field marked autoFocus if it took it, else on the dialog itself.
    if (!box.current?.contains(document.activeElement)) box.current?.focus()
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        close.current?.()
      } else if (e.key === 'Tab' && box.current) {
        const all = [...box.current.querySelectorAll<HTMLElement>(FOCUSABLE)]
        if (!all.length) return e.preventDefault()
        const [first, last] = [all[0], all[all.length - 1]]
        const at = document.activeElement
        if (e.shiftKey && (at === first || !box.current.contains(at))) {
          e.preventDefault()
          last.focus()
        } else if (!e.shiftKey && (at === last || !box.current.contains(at))) {
          e.preventDefault()
          first.focus()
        }
      }
    }
    window.addEventListener('keydown', key)
    return () => {
      window.removeEventListener('keydown', key)
      opener?.focus?.()
    }
  }, [])
  return (
    <div className="modal-veil" onClick={() => close.current?.()}>
      <div ref={box} className={wide ? 'modal wide' : 'modal'} role="dialog" aria-modal="true" aria-labelledby={labelledBy} tabIndex={-1} onClick={(e) => e.stopPropagation()}>
        {children}
      </div>
    </div>
  )
}
