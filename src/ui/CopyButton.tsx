// SPDX-License-Identifier: AGPL-3.0-only
// A button that copies something and says so: the label flips to a tick (or
// says the copy failed) for a moment after each click. The timer lives in an effect so it is cleaned up —
// a copy right before unmount must not set state on a component that is gone.

import { useEffect, useState } from 'react'

export function CopyButton({
  label,
  className,
  disabled,
  onCopy,
}: {
  label: string
  className?: string
  disabled?: boolean
  /** Whether the copy went through. */
  onCopy: () => Promise<boolean>
}) {
  // A click counter rather than a boolean, so copying again while the tick is
  // still up restarts the two seconds instead of quietly doing nothing.
  const [clicks, setClicks] = useState(0)
  const [ok, setOk] = useState(true)
  const [shown, setShown] = useState(false)
  useEffect(() => {
    if (clicks === 0) return
    setShown(true)
    const t = setTimeout(() => setShown(false), 2000)
    return () => clearTimeout(t)
  }, [clicks])
  return (
    <button
      className={className}
      disabled={disabled}
      onClick={async () => {
        setOk(await onCopy())
        setClicks((n) => n + 1)
      }}
    >
      {shown ? (ok ? 'Copied ✓' : 'Copy failed') : label}
    </button>
  )
}
