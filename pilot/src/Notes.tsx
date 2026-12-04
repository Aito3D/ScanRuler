// SPDX-License-Identifier: AGPL-3.0-only
// Notes to the agent: the thread and its composer, and the quick note a right click opens on the scan.

import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import type { NoteAnchor, NotePriority } from '../../shared/src/journal.ts'
import type { JobState } from '../../shared/src/jobState.ts'
import { Icon } from './icons.tsx'
import { t } from './locale.ts'
import { sendToJob } from './util.ts'
import { Dictate } from './Dictate.tsx'

export type Vec3 = [number, number, number]
/** A note being written; a region note can point at several places, all with one radius. */
export type Draft = { text: string; anchorKind: NoteAnchor['kind']; feature: string; places: { point: Vec3; normal?: Vec3 }[]; radius: number }
export const EMPTY_DRAFT: Draft = { text: '', anchorKind: 'part', feature: '', places: [], radius: 3 }
export const PLACES_MAX = 21
/** Every note is a correction: read once the agent's current change is done. Info and stop stay in the journal for old notes; the Stop button halts a job. */
const PRIORITY: NotePriority = 'correction'
/** A note the agent has finished with, applied or declined. */
export const isDone = (n: { status: string }) => n.status === 'applied' || n.status === 'declined'
type SetDraft = Dispatch<SetStateAction<Draft>>

/** What the note's assistant answers (orchestrator/src/assist.ts). */
export type AssistDraft = { note: string; priority: NotePriority; anchor: { kind: 'part' } | { kind: 'feature'; feature: string } | { kind: 'hotspot'; index: number } | null }
export type HotspotPlace = { point: Vec3; d: number; count: number }

/** The draft without its k-th place; a region note left with none falls back on the whole part. */
export const withoutPlace = (draft: Draft, k: number): Draft => {
  const places = draft.places.filter((_, j) => j !== k)
  return { ...draft, places, ...(draft.anchorKind === 'region' && !places.length ? { anchorKind: 'part' as const } : {}) }
}

/** A region anchor on the places picked, the first one carrying the others. */
function regionAnchor(places: Draft['places'], radius: number): NoteAnchor | null {
  if (!places.length) return null
  const at = (p: Draft['places'][number]) => ({ point: p.point, radius, ...(p.normal ? { normal: p.normal } : {}) })
  return { kind: 'region', ...at(places[0]), ...(places.length > 1 ? { also: places.slice(1).map(at) } : {}) }
}

/** The assistant's note in the composer; places the person already picked stay the anchor. */
export function applyAssist(draft: Draft, a: AssistDraft, hotspots: HotspotPlace[]): Draft {
  const next = { ...draft, text: a.note }
  if (draft.anchorKind === 'region' && draft.places.length) return next
  if (a.anchor?.kind === 'part') return { ...next, anchorKind: 'part' }
  if (a.anchor?.kind === 'feature') return { ...next, anchorKind: 'feature', feature: a.anchor.feature }
  if (a.anchor?.kind === 'hotspot' && hotspots[a.anchor.index]) return { ...next, anchorKind: 'region', places: [{ point: hotspots[a.anchor.index].point }] }
  return next
}

/** Empties the composer for a note on its way; the returned function brings the note back if it is refused,
 *  unless the composer moved on meanwhile (another job opened, a new note begun): that is not overwritten. */
export function clearForSend(draft: Draft, setDraft: SetDraft): () => void {
  const cleared = { ...EMPTY_DRAFT, radius: draft.radius }
  setDraft(cleared)
  return () => setDraft((now) => (now === cleared ? draft : now))
}

/** A note written where the right click was; each further right click adds a place, a click on a place's label takes it away. */
export function QuickNote({ jobId, at, draft, setDraft, onClose }: { jobId: string; at: { x: number; y: number; failed?: string }; draft: Draft; setDraft: SetDraft; onClose: (failed?: string) => void }) {
  const error = at.failed ?? null
  const anchor = regionAnchor(draft.places, draft.radius)
  const cancel = useRef(() => {})
  cancel.current = () => {
    setDraft((d) => ({ ...d, places: [], anchorKind: 'part' }))
    onClose()
  }
  // Escape leaves wherever the focus is: after a right click it is on the scan, not in the box.
  useEffect(() => {
    const on = (e: KeyboardEvent) => e.key === 'Escape' && cancel.current()
    window.addEventListener('keydown', on)
    return () => window.removeEventListener('keydown', on)
  }, [])
  // Closes at once; a refused note comes back here with its text and the reason.
  const send = async () => {
    if (!anchor || !draft.text.trim()) return
    const { text } = draft
    const priority = PRIORITY
    const restore = clearForSend(draft, setDraft)
    onClose()
    const err = await sendToJob(jobId, 'notes', { text, priority, anchor }, 'note.created', (noteId) => ({ noteId, text, priority, anchor }))
    if (err) {
      restore()
      onClose(err)
    }
  }
  // Kept on screen when the click was near the window's right or bottom edge.
  const style = { left: Math.min(at.x, window.innerWidth - 400), top: Math.min(at.y, window.innerHeight - 260) }
  return (
    <div className="quick-note composer glass" style={style} role="dialog" aria-label={t.quickNote}>
      <span className="dictate-field">
        <textarea
        autoFocus
        value={draft.text}
        placeholder={t.noteText}
        rows={4}
        maxLength={4000}
        onChange={(e) => setDraft({ ...draft, text: e.target.value })}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault()
            send()
          }
        }}
      />
        <Dictate value={draft.text} onText={(text) => setDraft({ ...draft, text })} />
      </span>
      <div className="composer-row">
        <label className="muted">
          {t.radius}{' '}
          <input type="number" min={0.5} max={100} step={0.5} value={draft.radius} onChange={(e) => setDraft({ ...draft, radius: Math.max(0.5, Number(e.target.value) || 3) })} />
        </label>
        <span className="spacer" />
        <button onClick={() => cancel.current()}>{t.controls.cancel}</button>
        <button className="primary" disabled={!anchor || !draft.text.trim()} onClick={send}>
          {t.send}
        </button>
      </div>
      <small className="muted">{draft.places.length > 1 ? t.places(draft.places.length) : ''} {t.quickHint}</small>
      {error && <span className="warn">{t.sendFailed(error)}</span>}
    </div>
  )
}

export function NotesPanel({
  jobId,
  state,
  draft,
  setDraft,
  features,
  selected,
  hideDone,
  setHideDone,
  onShow,
  loaded = true,
  capture,
  hotspots = [],
}: {
  jobId: string
  state: JobState
  /** The job's journal has come: what the thread holds then is not new. */
  loaded?: boolean
  draft: Draft
  setDraft: SetDraft
  features: string[]
  selected: string | null
  hideDone: boolean
  setHideDone: (on: boolean) => void
  onShow: (noteId: string, point: [number, number, number]) => void
  /** The view as the person sees it, for the note's assistant. */
  capture?: () => string | null
  /** The worst places on the map shown: the assistant may anchor the note on one. */
  hotspots?: HotspotPlace[]
}) {
  const [error, setError] = useState<string | null>(null)
  const [drafting, setDrafting] = useState<AbortController | null>(null)
  const [assistError, setAssistError] = useState<string | null>(null)
  /** The person's own line, while the assistant's note replaces it in the composer. */
  const [before, setBefore] = useState<string | null>(null)
  const askAssistant = async () => {
    const line = draft.text.trim()
    if (!line) return
    const ac = new AbortController()
    setDrafting(ac)
    setAssistError(null)
    try {
      const r = await fetch(`/api/jobs/${encodeURIComponent(jobId)}/assist`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ line, image: capture?.() ?? null, hotspots, places: draft.places.map((p) => p.point) }),
        signal: ac.signal,
      })
      const res = (await r.json().catch(() => ({}))) as Partial<AssistDraft> & { error?: string }
      if (!r.ok || !res.note) throw new Error(res.error ?? String(r.status))
      setBefore(line)
      setDraft((d) => applyAssist(d, res as AssistDraft, hotspots))
    } catch (e) {
      if (!ac.signal.aborted) setAssistError(t.assistFailed(e instanceof Error ? e.message : String(e)))
    } finally {
      setDrafting(null)
    }
  }
  // Notes and replies already there when the thread was opened stay still; only those that come while it is watched slide in.
  const known = useRef<Set<string> | null>(null)
  if (loaded && !known.current) known.current = new Set(state.notes.flatMap((n) => [n.noteId, ...(n.reply ? [`reply:${n.noteId}`] : [])]))
  const arrived = (key: string) => (known.current && !known.current.has(key) ? ' arrived' : '')
  const anchor: NoteAnchor | null =
    draft.anchorKind === 'part'
      ? { kind: 'part' }
      : draft.anchorKind === 'feature'
        ? draft.feature
          ? { kind: 'feature', feature: draft.feature }
          : null
        : regionAnchor(draft.places, draft.radius)
  const send = async () => {
    if (!anchor || !draft.text.trim()) return
    const { text } = draft
    const priority = PRIORITY
    const restore = clearForSend(draft, setDraft)
    const err = await sendToJob(jobId, 'notes', { text, priority, anchor }, 'note.created', (noteId) => ({ noteId, text, priority, anchor }))
    setError(err)
    // Refused: the note leaves the thread and its text comes back to the composer.
    if (err) restore()
  }
  const thread = useRef<HTMLOListElement>(null)
  // Done notes shown again fade in instead of dropping into the thread; a panel switch never sets this.
  const revealed = useRef(false)
  // The thread keeps its newest message in view, as a chat does.
  useEffect(() => {
    const el = thread.current
    if (el) el.scrollTop = el.scrollHeight
  }, [state.notes.length, state.notes.filter((n) => n.reply).length])
  const done = state.notes.filter(isDone).length
  const where = (n: JobState['notes'][number]) =>
    n.anchor.kind === 'feature' ? n.anchor.feature : n.anchor.kind === 'region' ? (n.anchor.also?.length ? t.places(n.anchor.also.length + 1) : t.picked(n.anchor.point)) : t.anchorPart
  return (
    <div className="notes-pane">
      {state.notes.length > 0 && (
        <div className="notes-queue composer-row">
          {(['pending', 'read'] as const).map((st) => {
            const k = state.notes.filter((n) => n.status === st).length
            return k ? <span key={st} className={`chip chip-note-${st}`}>{k} · {t.noteStatus[st]}</span> : null
          })}
          <span className="spacer" />
          {done > 0 && (
            <button className="link" onClick={() => ((revealed.current = hideDone), setHideDone(!hideDone))} aria-pressed={!hideDone}>
              {hideDone ? t.showDone(done) : t.hideDone}
            </button>
          )}
        </div>
      )}
      <ol className="thread" ref={thread}>
        {state.notes.every((n) => hideDone && isDone(n)) && (
          <li className="thread-empty">
            <b>{t.notesEmptyTitle}</b>
            <span>{t.notesEmptyHint}</span>
          </li>
        )}
        {state.notes.map((n, i) => hideDone && isDone(n) ? null : (
          <li key={n.noteId} id={`note-${n.noteId}`} className={`msg-pair${n.noteId === selected ? ' selected' : ''}${revealed.current && isDone(n) ? ' revealed' : ''}`}>
            <div className={`msg mine prio-${n.priority}${arrived(n.noteId)}`}>
              <div className="msg-head">
                <b className="note-n">#{i + 1}</b>
                <span className={`chip chip-note-${n.status}`}>{t.noteStatus[n.status]}</span>
                {/* Only notes from before every note was a correction say their priority. */}
                {n.priority !== 'correction' && <small>{t.priorityShort[n.priority]}</small>}
                <small className="muted">{where(n)}</small>
                {n.anchor.kind === 'region' && (
                  <button className="icon-btn note-go" onClick={() => onShow(n.noteId, (n.anchor as { point: [number, number, number] }).point)} title={t.showOnScan} aria-label={t.showOnScan}>
                    <Icon name="target" />
                  </button>
                )}
              </div>
              <p>{n.text}</p>
              <time>{new Date(n.ts).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}</time>
            </div>
            {n.reply ? (
              <div className={`msg agent outcome-${n.status}${arrived(`reply:${n.noteId}`)}`}>
                <div className="msg-head">
                  <b>{t.agentName}</b>
                  <small className="muted">{n.status === 'declined' ? t.noteStatus.declined : t.noteStatus.applied}</small>
                </div>
                <p>{n.reply}</p>
              </div>
            ) : (
              <div className="msg-wait">{n.status === 'read' ? t.agentWorking : state.status === 'queued' ? t.inInbox : t.agentNotYet}</div>
            )}
          </li>
        ))}
      </ol>
      <div className="composer">
        {state.status === 'queued' && <p className="muted small">{t.notesBefore}</p>}
        {(state.status === 'done' || state.status === 'needs_review' || state.status === 'failed') && <p className="muted small">{t.notesAfter}</p>}
        <span className="dictate-field">
          <textarea
          id="note-text"
          value={draft.text}
          placeholder={t.noteText}
          rows={2}
          maxLength={4000}
          disabled={Boolean(drafting)}
          onChange={(e) => setDraft({ ...draft, text: e.target.value })}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              send()
            }
          }}
        />
          <Dictate value={draft.text} onText={(text) => setDraft({ ...draft, text })} disabled={Boolean(drafting)} />
        </span>
        <div className="composer-row">
          <button onClick={drafting ? () => drafting.abort() : askAssistant} disabled={!drafting && !draft.text.trim()} title={t.assistHint}>
            {drafting ? t.assistStop : t.assist}
          </button>
          {drafting ? (
            <small className="muted spacer">{t.assistBusy}</small>
          ) : before !== null ? (
            <button
              className="link"
              onClick={() => {
                setDraft({ ...draft, text: before })
                setBefore(null)
              }}
            >
              {t.assistUndo}
            </button>
          ) : null}
          {assistError && <span className="warn">{assistError}</span>}
        </div>
        <div className="composer-row">
          <select value={draft.anchorKind} onChange={(e) => setDraft({ ...draft, anchorKind: e.target.value as NoteAnchor['kind'] })} aria-label={t.anchor}>
            {/* Places come from a right click on the scan or the assistant, not from here. */}
            {draft.anchorKind === 'region' && <option value="region">{t.places(draft.places.length)}</option>}
            <option value="feature">{t.anchorFeature}</option>
            <option value="part">{t.anchorPart}</option>
          </select>
        </div>
        {draft.anchorKind === 'region' && draft.places.length > 0 && (
          <ul className="places">
            {draft.places.map((p, k) => (
              <li key={k}>
                <b>{k + 1}</b> {t.picked(p.point)}
                <button className="link" onClick={() => setDraft(withoutPlace(draft, k))} aria-label={t.removePlace} title={t.removePlace}>
                  ×
                </button>
              </li>
            ))}
          </ul>
        )}
        {draft.anchorKind === 'feature' && (
          <select value={draft.feature} onChange={(e) => setDraft({ ...draft, feature: e.target.value })} aria-label={t.anchorFeature}>
            <option value="">—</option>
            {features.map((f) => (
              <option key={f} value={f}>
                {f}
              </option>
            ))}
          </select>
        )}
        <div className="composer-row">
          {error && <span className="warn">{t.sendFailed(error)}</span>}
          <small className="muted spacer">{t.sendKeys}</small>
          <button className="primary" disabled={!anchor || !draft.text.trim()} onClick={send}>
            {t.send}
          </button>
        </div>
      </div>
    </div>
  )
}
