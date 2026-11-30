// SPDX-License-Identifier: AGPL-3.0-only
// Notes to the agent: the thread and its composer, and the quick note a right click opens on the scan.

import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import type { NoteAnchor, NotePriority } from '../../shared/src/journal.ts'
import type { JobState } from '../../shared/src/jobState.ts'
import { Icon } from './icons.tsx'
import { t } from './locale.ts'
import { sendToJob } from './util.ts'

export type Vec3 = [number, number, number]
/** A note being written; a region note can point at several places, all with one radius. */
export type Draft = { text: string; priority: NotePriority; anchorKind: NoteAnchor['kind']; feature: string; places: { point: Vec3; normal?: Vec3 }[]; radius: number }
export const EMPTY_DRAFT: Draft = { text: '', priority: 'correction', anchorKind: 'region', feature: '', places: [], radius: 3 }
export const PLACES_MAX = 21
/** A note the agent has finished with, applied or declined. */
export const isDone = (n: { status: string }) => n.status === 'applied' || n.status === 'declined'
type SetDraft = Dispatch<SetStateAction<Draft>>

/** Empties the composer for a note on its way; the returned function brings the note back if it is refused,
 *  unless the composer moved on meanwhile (another job opened, a new note begun): that is not overwritten. */
export function clearForSend(draft: Draft, setDraft: SetDraft): () => void {
  const cleared = { ...EMPTY_DRAFT, priority: draft.priority, radius: draft.radius }
  setDraft(cleared)
  return () => setDraft((now) => (now === cleared ? draft : now))
}

/** A note written where the right click was, on one place. */
export function QuickNote({ jobId, at, draft, setDraft, onClose }: { jobId: string; at: { x: number; y: number; failed?: string }; draft: Draft; setDraft: SetDraft; onClose: (failed?: string) => void }) {
  const error = at.failed ?? null
  const place = draft.places[0]
  const cancel = () => {
    setDraft({ ...draft, places: [] })
    onClose()
  }
  // Closes at once; a refused note comes back here with its text and the reason.
  const send = async () => {
    if (!place || !draft.text.trim()) return
    const { text, priority } = draft
    const anchor: NoteAnchor = { kind: 'region', point: place.point, radius: draft.radius, ...(place.normal ? { normal: place.normal } : {}) }
    const restore = clearForSend(draft, setDraft)
    onClose()
    const err = await sendToJob(jobId, 'notes', { text, priority, anchor }, 'note.created', (noteId) => ({ noteId, text, priority, anchor }))
    if (err) {
      restore()
      onClose(err)
    }
  }
  // Kept on screen when the click was near the window's right or bottom edge.
  const style = { left: Math.min(at.x, window.innerWidth - 400), top: Math.min(at.y, window.innerHeight - 230) }
  return (
    <div className="quick-note composer glass" style={style} role="dialog" aria-label={t.quickNote} onKeyDown={(e) => e.key === 'Escape' && cancel()}>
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
      <div className="composer-row">
        <select value={draft.priority} onChange={(e) => setDraft({ ...draft, priority: e.target.value as NotePriority })} title={t.priority[draft.priority]} aria-label={t.priorityLabel}>
          {(Object.keys(t.priority) as NotePriority[]).map((p) => (
            <option key={p} value={p}>
              {t.priority[p]}
            </option>
          ))}
        </select>
        <span className="spacer" />
        <button onClick={cancel}>{t.controls.cancel}</button>
        <button className="primary" disabled={!place || !draft.text.trim()} onClick={send}>
          {t.send}
        </button>
      </div>
      {error && <span className="warn">{t.sendFailed(error)}</span>}
    </div>
  )
}

export function NotesPanel({
  jobId,
  state,
  draft,
  setDraft,
  picking,
  setPicking,
  features,
  selected,
  hideDone,
  setHideDone,
  onShow,
  loaded = true,
}: {
  jobId: string
  state: JobState
  /** The job's journal has come: what the thread holds then is not new. */
  loaded?: boolean
  draft: Draft
  setDraft: SetDraft
  picking: boolean
  setPicking: (on: boolean) => void
  features: string[]
  selected: string | null
  hideDone: boolean
  setHideDone: (on: boolean) => void
  onShow: (noteId: string, point: [number, number, number]) => void
}) {
  const [error, setError] = useState<string | null>(null)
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
        : draft.places.length
          ? {
              kind: 'region',
              point: draft.places[0].point,
              radius: draft.radius,
              ...(draft.places[0].normal ? { normal: draft.places[0].normal } : {}),
              ...(draft.places.length > 1 ? { also: draft.places.slice(1).map((p) => ({ point: p.point, radius: draft.radius, ...(p.normal ? { normal: p.normal } : {}) })) } : {}),
            }
          : null
  const send = async () => {
    if (!anchor || !draft.text.trim()) return
    const { text, priority } = draft
    const restore = clearForSend(draft, setDraft)
    setPicking(false)
    const err = await sendToJob(jobId, 'notes', { text, priority, anchor }, 'note.created', (noteId) => ({ noteId, text, priority, anchor }))
    setError(err)
    // Refused: the note leaves the thread and its text comes back to the composer.
    if (err) restore()
  }
  const thread = useRef<HTMLOListElement>(null)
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
            <button className="link" onClick={() => setHideDone(!hideDone)} aria-pressed={!hideDone}>
              {hideDone ? t.showDone(done) : t.hideDone}
            </button>
          )}
        </div>
      )}
      <ol className="thread" ref={thread}>
        {state.notes.length === 0 && (
          <li className="thread-empty">
            <b>{t.notesEmptyTitle}</b>
            <span>{t.notesEmptyHint}</span>
          </li>
        )}
        {state.notes.map((n, i) => hideDone && isDone(n) ? null : (
          <li key={n.noteId} id={`note-${n.noteId}`} className={`msg-pair${n.noteId === selected ? ' selected' : ''}`}>
            <div className={`msg mine prio-${n.priority}${arrived(n.noteId)}`}>
              <div className="msg-head">
                <b className="note-n">#{i + 1}</b>
                <span className={`chip chip-note-${n.status}`}>{t.noteStatus[n.status]}</span>
                {n.status === 'pending' && n.priority !== 'stop' ? (
                  <button
                    className="link"
                    onClick={async () => {
                      const priority = n.priority === 'correction' ? 'info' : 'correction'
                      setError(await sendToJob(jobId, 'control', { type: 'note_priority', noteId: n.noteId, priority }, 'note.priority_set', (rid) => ({ noteId: n.noteId, priority, rid })))
                    }}
                    title={t.priorityChange(t.priorityShort[n.priority === 'correction' ? 'info' : 'correction'])}
                  >
                    {t.priorityShort[n.priority]}
                  </button>
                ) : (
                  <small>{t.priorityShort[n.priority]}</small>
                )}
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
        <textarea
          id="note-text"
          value={draft.text}
          placeholder={t.noteText}
          rows={2}
          maxLength={4000}
          onChange={(e) => setDraft({ ...draft, text: e.target.value })}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              send()
            }
          }}
        />
        <div className="composer-row">
          <select value={draft.priority} onChange={(e) => setDraft({ ...draft, priority: e.target.value as NotePriority })} title={t.priority[draft.priority]} aria-label={t.priorityLabel}>
            {(Object.keys(t.priority) as NotePriority[]).map((p) => (
              <option key={p} value={p}>
                {t.priority[p]}
              </option>
            ))}
          </select>
          <select value={draft.anchorKind} onChange={(e) => setDraft({ ...draft, anchorKind: e.target.value as NoteAnchor['kind'] })} aria-label={t.anchor}>
            <option value="region">{t.anchorRegion}</option>
            <option value="feature">{t.anchorFeature}</option>
            <option value="part">{t.anchorPart}</option>
          </select>
        </div>
        {draft.anchorKind === 'region' && (
          <div className="composer-row">
            <button className={picking ? 'active' : ''} onClick={() => setPicking(!picking)} title={t.pickHint}>
              <Icon name="pin" /> {picking ? t.pickDone : draft.places.length ? t.pickMore : t.pickOnScan}
            </button>
            <label className="muted">
              {t.radius}{' '}
              <input type="number" min={0.5} max={100} step={0.5} value={draft.radius} onChange={(e) => setDraft({ ...draft, radius: Math.max(0.5, Number(e.target.value) || 3) })} />
            </label>
          </div>
        )}
        {draft.anchorKind === 'region' && draft.places.length > 0 && (
          <ul className="places">
            {draft.places.map((p, k) => (
              <li key={k}>
                <b>{k + 1}</b> {t.picked(p.point)}
                <button className="link" onClick={() => setDraft({ ...draft, places: draft.places.filter((_, j) => j !== k) })} aria-label={t.removePlace} title={t.removePlace}>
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
          <small className="muted spacer">{!anchor && draft.anchorKind === 'region' ? t.pickFirst : t.sendKeys}</small>
          <button className="primary" disabled={!anchor || !draft.text.trim()} onClick={send}>
            {t.send}
          </button>
        </div>
      </div>
    </div>
  )
}
