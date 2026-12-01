// SPDX-License-Identifier: AGPL-3.0-only
// The queue tab: the jobs in run order, then the rest, with their actions.

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { BillingChip } from './Billing.tsx'
import { t } from './locale.ts'
import { useServerInfo } from './server.ts'
import { changeJobs, queueChange, type JobSummary, type QueueAction } from './useJournal.ts'
import { clock, fmt, modelLabel, money, post, sendToJob, tokens, useNow } from './util.ts'

export function QueueView({ jobs, paused, onOpen }: { jobs: JobSummary[]; paused: string | null; onOpen: (jobId: string) => void }) {
  const [error, setError] = useState<string | null>(null)
  const { agent } = useServerInfo()
  const act = async (a: QueueAction) => setError(await changeJobs(queueChange(a), () => post(null, 'queue', a)))
  const control = async (jobId: string, type: 'pause' | 'resume') => setError(await sendToJob(jobId, 'control', { type }, type === 'pause' ? 'job.paused' : 'job.resumed', (rid) => ({ rid })))
  // Resuming hides the banner at once; it comes back if the server refuses.
  const [resumed, setResumed] = useState(false)
  useEffect(() => {
    if (!paused) setResumed(false)
  }, [paused])
  const resume = async () => {
    setResumed(true)
    const err = await post(null, 'queue', { action: 'resume' })
    if (err) setResumed(false)
    setError(err)
  }
  // Deleting cannot be undone: the first click arms it, the second deletes.
  const [deleting, setDeleting] = useState<string | null>(null)
  // Queued jobs first in run order, then the rest newest first (the server lists newest first).
  const rows = [...jobs.filter((j) => j.position !== null).sort((a, b) => a.position! - b.position!), ...jobs.filter((j) => j.position === null)]
  // A row that changes place glides there from where it was (measured before and after, then eased back to none).
  const body = useRef<HTMLTableSectionElement>(null)
  const tops = useRef(new Map<string, number>())
  const order = rows.map((j) => j.jobId).join(' ')
  useLayoutEffect(() => {
    const el = body.current
    if (!el) return
    const top0 = el.getBoundingClientRect().top
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches
    const next = new Map<string, number>()
    // The table's rows are `rows`, in order.
    for (const [i, r] of Array.from(el.rows).entries()) {
      const id = rows[i]?.jobId
      if (!id) continue
      const top = r.getBoundingClientRect().top - top0
      next.set(id, top)
      const before = tops.current.get(id)
      // A job new since the last render fades in; not on the tab's first render, nor a sent scan taking over its placeholder row.
      if (before === undefined && tops.current.size && ![...tops.current.keys()].some((k) => k.startsWith('sending:'))) {
        r.style.transition = 'none'
        r.style.opacity = '0'
        requestAnimationFrame(() => {
          r.style.transition = 'opacity 200ms var(--ease-out)'
          r.style.opacity = ''
        })
      }
      if (still || before === undefined || Math.abs(before - top) < 1) continue
      r.style.transition = 'none'
      r.style.transform = `translateY(${before - top}px)`
      requestAnimationFrame(() => {
        r.style.transition = 'transform 220ms var(--ease-out)'
        r.style.transform = ''
      })
    }
    tops.current = next
  }, [order])
  const queued = rows.filter((j) => j.position !== null).length
  const now = useNow(jobs.some((j) => j.status === 'running' || j.status === 'paused'))
  return (
    <section className="queue">
      <div className="queue-defaults">
        <BillingChip />
      </div>
      {paused && !resumed && (
        <p className="warn">
          {t.queuePaused(t.reasons[paused] ?? paused)} <button onClick={resume}>{t.resumeQueue}</button>
        </p>
      )}
      {error && <p className="warn">{t.sendFailed(error.includes('eitri serve') ? t.queue.noQueue : error)}</p>}
      {rows.length === 0 ? (
        <p className="muted">{t.queue.empty}</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>{t.queue.position}</th>
              <th>{t.queue.jobCol}</th>
              <th>{t.queue.statusCol}</th>
              <th>{t.queue.fitCol}</th>
              <th>{t.queue.attemptsCol}</th>
              <th>{t.queue.criteriaCol}</th>
              <th>{t.queue.durationCol}</th>
              <th>{t.queue.usageCol}</th>
              <th>{t.queue.agentCol}</th>
              <th>{t.queue.actionsCol}</th>
            </tr>
          </thead>
          <tbody ref={body}>
            {rows.map((j) => {
              const live = j.status === 'running' || j.status === 'paused'
              // A scan still being sent (shown before the server has it) has no job yet to open or act on.
              const sending = j.status === 'sending'
              return (
                <tr key={j.jobId}>
                  <td>{j.position === null ? '' : j.position + 1}</td>
                  <td>
                    {sending ? (
                      j.scan
                    ) : (
                      <button className="link" onClick={() => onOpen(j.jobId)}>
                        {j.jobId}
                      </button>
                    )}
                    {j.status === 'queued' && j.mode === 'correction' && <small> · {t.queue.correction}</small>}
                  </td>
                  <td>
                    <span className={`chip chip-${j.status}`}>{sending ? t.addScan.row : t.status[j.status as keyof typeof t.status] ?? j.status}</span>
                    {j.held && <small className="warn"> {t.queue.held}</small>}
                    {live && j.stage && <small> {t.stage[j.stage as keyof typeof t.stage]}</small>}
                    {live && j.control && <small className="muted"> · {t.queue.control[j.control]}</small>}
                    {j.endReason && !live && (j.status !== 'done' || j.endReason === 'approved') && <small className="muted"> {t.reasons[j.endReason] ?? j.endReason}</small>}
                  </td>
                  <td>{j.withinPct === null ? '—' : `${j.withinPct.toFixed(1)}% ${t.within(fmt(j.tolerance ?? undefined, 2))}`}</td>
                  <td>{j.attempts}</td>
                  <td className={j.criteriaMet === false ? 'warn' : j.criteriaMet ? 'ok' : ''}>{j.criteriaMet === null ? '—' : j.criteriaMet ? `✓ ${t.met}` : `✗ ${t.notMet}`}</td>
                  <td>{j.runStarted ? clock((j.runEnded ? Date.parse(j.runEnded) : now) - Date.parse(j.runStarted)) : '—'}</td>
                  <td>
                    {j.tokens ? `${tokens(j.tokens)} · ${j.turns} ${t.turns}` : '—'}
                    {j.costUsd !== null && <small> · {money({ amount: j.costUsd, currency: 'USD' })}</small>}
                  </td>
                  <td>
                    {modelLabel(j.model, agent)} <small className={`auth-${j.auth ?? agent.defaultAuth}`}>· {t.agent.billing[j.auth ?? agent.defaultAuth]}</small>
                  </td>
                  <td>
                    <div className="row-actions" hidden={sending}>
                    {j.position !== null && (
                      <>
                        <button disabled={j.position === 0} title={t.queue.up} aria-label={t.queue.up} onClick={() => act({ action: 'move', jobId: j.jobId, to: j.position! - 1 })}>
                          ↑
                        </button>
                        <button disabled={j.position === queued - 1} title={t.queue.down} aria-label={t.queue.down} onClick={() => act({ action: 'move', jobId: j.jobId, to: j.position! + 1 })}>
                          ↓
                        </button>
                      </>
                    )}
                    {/* A run stopping or waiting for a slot has nothing to pause or resume: the window says what it is doing instead. */}
                    {live && !j.control && (
                      <button onClick={() => control(j.jobId, j.status === 'running' ? 'pause' : 'resume')}>{j.status === 'running' ? t.controls.pause : t.controls.resume}</button>
                    )}
                    {j.status === 'queued' && (
                      <button title={j.held ? t.queue.releaseHint : t.queue.holdHint} onClick={() => act({ action: j.held ? 'release' : 'hold', jobId: j.jobId })}>
                        {j.held ? t.queue.release : t.queue.hold}
                      </button>
                    )}
                    {(j.status === 'queued' || (live && j.control !== 'stopping' && j.control !== 'accepted')) && <button onClick={() => act({ action: 'cancel', jobId: j.jobId })}>{t.queue.cancel}</button>}
                    {!live && j.status !== 'queued' && <button onClick={() => act({ action: 'requeue', jobId: j.jobId })}>{t.queue.requeue}</button>}
                    {!live && j.status !== 'queued' && (
                      <button
                        className={deleting === j.jobId ? 'danger' : ''}
                        title={t.queue.deleteHint}
                        onBlur={() => setDeleting(null)}
                        onClick={() => {
                          if (deleting !== j.jobId) return setDeleting(j.jobId)
                          setDeleting(null)
                          act({ action: 'delete', jobId: j.jobId })
                        }}
                      >
                        {deleting === j.jobId ? t.queue.confirmDelete : t.queue.delete}
                      </button>
                    )}
                    </div>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      )}
    </section>
  )
}
