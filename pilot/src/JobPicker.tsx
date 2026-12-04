// SPDX-License-Identifier: AGPL-3.0-only
// The job picker in the header: the jobs grouped by what needs the eye first (running, paused or on hold,
// queued, to review, finished), each group under its own heading, with a filter and the keyboard.
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { t } from './locale.ts'
import type { JobSummary } from './useJournal.ts'

export type GroupKey = 'running' | 'paused' | 'queued' | 'review' | 'finished'
const GROUPS: GroupKey[] = ['running', 'paused', 'queued', 'review', 'finished']

const groupOf = (j: JobSummary): GroupKey =>
  j.status === 'running' ? 'running' : j.status === 'paused' || (j.status === 'queued' && j.held) ? 'paused' : j.status === 'queued' ? 'queued' : j.status === 'needs_review' ? 'review' : 'finished'

const time = (s: string | null) => (s ? Date.parse(s) : 0)

/** The jobs in the order the picker lists them: by group, then the longest running first, the queue in its order,
 *  and the most recently ended first. Empty groups are left out. */
export function jobGroups(jobs: JobSummary[]): { key: GroupKey; jobs: JobSummary[] }[] {
  const by = new Map<GroupKey, JobSummary[]>(GROUPS.map((g) => [g, []]))
  for (const j of jobs) by.get(groupOf(j))!.push(j)
  by.get('running')!.sort((a, b) => time(a.runStarted) - time(b.runStarted))
  by.get('queued')!.sort((a, b) => (a.position ?? 1e9) - (b.position ?? 1e9))
  for (const g of ['paused', 'review', 'finished'] as const) by.get(g)!.sort((a, b) => time(b.runEnded ?? b.created) - time(a.runEnded ?? a.created))
  return GROUPS.map((key) => ({ key, jobs: by.get(key)! })).filter((g) => g.jobs.length)
}

/** A job id is <time>-<scan name>: the name is what a person recognises. */
export const jobName = (jobId: string) => jobId.replace(/^\d{8}T\d{6}-/, '').replace(/_/g, ' ')

/** The dot of a job's status; a part approved though its criteria were not met is not the green of one that met them. */
export const dotOf = (j: { status: string; held?: boolean; endReason: string | null; criteriaMet: boolean | null }) =>
  `jp-dot dot-${j.held ? 'held' : j.endReason === 'approved' && j.criteriaMet === false ? 'unmet' : j.status}`

function detail(j: JobSummary): string {
  if (j.status === 'running' || j.status === 'paused') return j.stage ? t.stage[j.stage as keyof typeof t.stage] ?? j.stage : ''
  if (j.status === 'queued') return j.held ? t.queue.held : j.position !== null ? `#${j.position + 1}` : ''
  if (j.withinPct !== null) return `${j.withinPct.toFixed(1)}%`
  return j.status === 'failed' ? t.status.failed : ''
}

export function JobPicker({ jobs, value, onPick }: { jobs: JobSummary[]; value: string | null; onPick: (jobId: string) => void }) {
  const [open, setOpen] = useState(false)
  const [filter, setFilter] = useState('')
  const [active, setActive] = useState<string | null>(null)
  const root = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const groups = useMemo(() => {
    const f = filter.trim().toLowerCase()
    return jobGroups(f ? jobs.filter((j) => j.jobId.toLowerCase().includes(f) || jobName(j.jobId).toLowerCase().includes(f)) : jobs)
  }, [jobs, filter])
  const flat = groups.flatMap((g) => g.jobs.map((j) => j.jobId))
  const current = jobs.find((j) => j.jobId === value)

  useEffect(() => {
    if (!open) return
    const away = (e: PointerEvent) => !root.current?.contains(e.target as Node) && setOpen(false)
    window.addEventListener('pointerdown', away)
    return () => window.removeEventListener('pointerdown', away)
  }, [open])
  useEffect(() => {
    if (open) document.getElementById(`jp-${active}`)?.scrollIntoView({ block: 'nearest' })
  }, [open, active])

  const show = () => {
    setFilter('')
    setActive(value)
    setOpen(true)
  }
  // Closed from the menu: the keyboard goes back to the button that opened it, not to the page's top.
  const close = () => {
    setOpen(false)
    trigger.current?.focus()
  }
  const pick = (id: string) => {
    onPick(id)
    close()
  }
  const key = (e: KeyboardEvent) => {
    if (e.key === 'Escape') return close()
    if (e.key === 'Enter' && active && flat.includes(active)) return pick(active)
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    e.preventDefault()
    const at = active ? flat.indexOf(active) : -1
    const next = e.key === 'ArrowDown' ? Math.min(flat.length - 1, at + 1) : Math.max(0, at - 1)
    setActive(flat[next] ?? null)
  }

  return (
    <div className="job-picker" ref={root}>
      <button
        ref={trigger}
        className="jp-button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={t.job}
        onClick={() => (open ? setOpen(false) : show())}
        onKeyDown={(e) => !open && (e.key === 'ArrowDown' || e.key === 'Enter') && (e.preventDefault(), show())}
      >
        {current ? (
          <>
            <span className={dotOf(current)} aria-hidden="true" />
            <span className="jp-name">{jobName(current.jobId)}</span>
          </>
        ) : (
          <span className="muted">{t.jobPicker.none}</span>
        )}
        <span className="jp-caret" aria-hidden="true">▾</span>
      </button>
      {open && (
        <div className="jp-menu" onKeyDown={key}>
          <input
            autoFocus
            className="jp-filter"
            value={filter}
            placeholder={t.jobPicker.filter}
            aria-label={t.jobPicker.filter}
            aria-controls="jp-list"
            aria-activedescendant={active ? `jp-${active}` : undefined}
            onChange={(e) => {
              setFilter(e.target.value)
              setActive(null)
            }}
          />
          <div className="jp-list" id="jp-list" role="listbox" aria-label={t.job}>
            {groups.map((g) => (
              <div key={g.key} role="group" aria-labelledby={`jp-g-${g.key}`}>
                <div className="jp-group" id={`jp-g-${g.key}`}>
                  {t.jobPicker.groups[g.key]} <small>{g.jobs.length}</small>
                </div>
                {g.jobs.map((j) => (
                  <div
                    key={j.jobId}
                    id={`jp-${j.jobId}`}
                    role="option"
                    aria-selected={j.jobId === value}
                    className={`jp-item${j.jobId === active ? ' active' : ''}${j.jobId === value ? ' chosen' : ''}`}
                    onPointerMove={() => setActive(j.jobId)}
                    onClick={() => pick(j.jobId)}
                    title={j.jobId}
                  >
                    <span className={dotOf(j)} aria-hidden="true" />
                    <span className="jp-name">{jobName(j.jobId)}</span>
                    <small className="jp-detail">{detail(j)}</small>
                  </div>
                ))}
              </div>
            ))}
            {!groups.length && <p className="jp-empty">{t.jobPicker.noMatch}</p>}
          </div>
        </div>
      )}
    </div>
  )
}
