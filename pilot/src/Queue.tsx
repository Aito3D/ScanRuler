// SPDX-License-Identifier: AGPL-3.0-only
// The queue tab: the jobs in run order, then the rest, with their actions.

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { BillingChip } from './Billing.tsx'
import { HoldButton } from './HoldButton.tsx'
import { jobName } from './JobPicker.tsx'
import { t } from './locale.ts'
import { useServerInfo } from './server.ts'
import { changeJobs, queueChange, type JobSummary, type QueueAction } from './useJournal.ts'
import { clock, fmt, modelLabel, money, post, sendToJob, tokens, useNow } from './util.ts'

/** The status chips above the table: the jobs still to end as one group, then each way of having ended. */
const GROUPS = { active: ['sending', 'queued', 'running', 'paused'], needs_review: ['needs_review'], done: ['done'], failed: ['failed'] } as const
type Group = keyof typeof GROUPS
const groupOf = (j: JobSummary) => (Object.keys(GROUPS) as Group[]).find((g) => (GROUPS[g] as readonly string[]).includes(j.status))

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
  // Queued jobs first in run order, then the rest newest first (the server lists newest first).
  const all = [...jobs.filter((j) => j.position !== null).sort((a, b) => a.position! - b.position!), ...jobs.filter((j) => j.position === null)]
  const [picked, setPicked] = useState<Group | null>(null)
  const count = (g: Group) => all.filter((j) => groupOf(j) === g).length
  // A group emptied under the filter (its last job ended or was deleted) shows every job again.
  const only = picked && count(picked) ? picked : null
  const rows = only ? all.filter((j) => groupOf(j) === only) : all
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
  const queued = all.filter((j) => j.position !== null).length
  const now = useNow(jobs.some((j) => j.status === 'running' || j.status === 'paused'))
  return (
    <section className="queue">
      <div className="queue-defaults">
        <div className="filters" role="group" aria-label={t.queue.filters}>
          {(Object.keys(GROUPS) as Group[]).map((g) => {
            const n = count(g)
            return n ? (
              <button key={g} className={`filter${only === g ? ' on' : ''}`} aria-pressed={only === g} onClick={() => setPicked(only === g ? null : g)}>
                {g === 'active' ? t.queue.active : t.status[g]} {n}
              </button>
            ) : null
          })}
        </div>
        <span className="spacer" />
        <BillingChip />
      </div>
      {paused && !resumed && (
        <p className="warn">
          {t.queuePaused(t.reasons[paused] ?? paused)} <button onClick={resume}>{t.resumeQueue}</button>
        </p>
      )}
      {error && <p className="warn">{t.sendFailed(error.includes('eitri serve') ? t.queue.noQueue : error)}</p>}
      {all.length === 0 ? (
        <p className="muted">{t.queue.empty}</p>
      ) : (
        <table className={queued ? undefined : 'no-rank'}>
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
                <tr key={j.jobId} className={!live && !sending && j.status !== 'queued' ? 'ended' : undefined}>
                  <td>{j.position === null ? '' : j.position + 1}</td>
                  <td>
                    {sending ? (
                      j.scan
                    ) : (
                      <button className="link" onClick={() => onOpen(j.jobId)} title={j.jobId}>
                        {jobName(j.jobId)}
                      </button>
                    )}
                    {/* The id's own date and time: what tells two jobs of the same scan apart. */}
                    {!sending && /^\d{8}T\d{6}-/.test(j.jobId) && (
                      <small> {j.jobId.replace(/^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d).*$/, '$1-$2-$3 $4:$5')}</small>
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
                  <td>
                    {j.withinPct === null ? '—' : (
                      <span className={`fit${j.criteriaMet ? ' fit-good' : ''}`}>
                        <span className="fit-bar"><span style={{ width: `${Math.max(0, Math.min(100, j.withinPct))}%` }} /></span>
                        {`${j.withinPct.toFixed(1)}% ${t.within(fmt(j.tolerance ?? undefined, 2))}`}
                      </span>
                    )}
                  </td>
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
                      <HoldButton className="danger" title={t.queue.deleteHint} onHold={() => act({ action: 'delete', jobId: j.jobId })}>
                        {t.queue.delete}
                      </HoldButton>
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
