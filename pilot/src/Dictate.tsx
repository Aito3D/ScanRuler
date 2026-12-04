// SPDX-License-Identifier: AGPL-3.0-only
// A microphone beside a text field: the browser's own speech recognition writes what is said after the text already
// there. Nothing is drawn where the browser has none (Firefox).
import { useEffect, useRef, useState } from 'react'
import { Icon } from './icons.tsx'
import { t } from './locale.ts'

// The part of the Web Speech API used here; TypeScript's DOM types do not carry it everywhere.
interface Recognition {
  lang: string
  continuous: boolean
  interimResults: boolean
  onresult: ((e: { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null
  onerror: ((e: { error: string }) => void) | null
  onend: (() => void) | null
  start(): void
  stop(): void
  abort(): void
}
type Engine = new () => Recognition

/** The field's text with what was said after it, one space between, no longer than the field allows. */
export function spoken(before: string, said: string, max = 4000): string {
  const s = said.trim()
  return (before && s && !/\s$/.test(before) ? `${before} ${s}` : before + s).slice(0, max)
}

export function Dictate({ value, onText, disabled }: { value: string; onText: (text: string) => void; disabled?: boolean }) {
  const [listening, setListening] = useState(false)
  const [error, setError] = useState('')
  const rec = useRef<Recognition | null>(null)
  const latest = useRef({ value, onText })
  latest.current = { value, onText }
  useEffect(() => () => rec.current?.abort(), [])
  useEffect(() => {
    if (disabled) rec.current?.stop()
  }, [disabled])
  const w = globalThis as { SpeechRecognition?: Engine; webkitSpeechRecognition?: Engine }
  const Engine = w.SpeechRecognition ?? w.webkitSpeechRecognition
  if (!Engine) return null
  const toggle = () => {
    if (rec.current) return rec.current.stop()
    const r = new Engine()
    r.lang = navigator.language
    r.continuous = true
    r.interimResults = true
    let before = latest.current.value
    let from = 0
    let wrote = before
    r.onresult = (e) => {
      // Typed in, or sent, since the last words: what is said from here on goes after the field as it now is.
      if (latest.current.value !== wrote) {
        before = latest.current.value
        from = e.resultIndex
      }
      wrote = spoken(before, Array.from(e.results).slice(from).map((x) => x[0].transcript).join(''))
      latest.current.onText(wrote)
    }
    // Silence and our own stop are not failures; anything else is said under the field, or the button just seems dead.
    r.onerror = (e) => {
      if (e.error === 'no-speech' || e.error === 'aborted') return
      setError(e.error === 'not-allowed' || e.error === 'service-not-allowed' ? t.dictate.blocked : e.error === 'audio-capture' ? t.dictate.noMic : t.dictate.noService)
    }
    r.onend = () => {
      rec.current = null
      setListening(false)
    }
    rec.current = r
    setError('')
    setListening(true)
    r.start()
  }
  const title = listening ? t.dictate.stop : t.dictate.start
  return (
    <>
      <button type="button" className={`dictate${listening ? ' listening' : ''}`} title={title} aria-label={title} aria-pressed={listening} disabled={disabled} onClick={toggle}>
        <Icon name="mic" size={15} />
      </button>
      {error && (
        <small className="dictate-error" role="alert">
          {error}
        </small>
      )}
    </>
  )
}
