// SPDX-License-Identifier: AGPL-3.0-only
// The activity feed: what the agent says and what happens, newest first. Runs
// of tool calls fold into one line that opens on a click, so the agent's own
// words stand out; filters keep only the kinds wanted.
import { Fragment, useMemo, useState, type ReactNode } from 'react'
import type { JournalEvent } from '../../shared/src/journal.ts'
import { t } from './locale.ts'
import { fmt, time } from './util.ts'

type Kind = 'agent' | 'tools' | 'snaps' | 'errors' | 'system'
const KINDS: Kind[] = ['agent', 'tools', 'snaps', 'errors', 'system']
const KIND_OF: Record<string, Kind> = { agent: 'agent', progress: 'agent', tool: 'tools', snap: 'snaps', err: 'errors', stage: 'system', sys: 'system' }

/** Markdown as plain text, for the lines cut short. */
const plain = (md: string) => md.replace(/\*\*(.+?)\*\*/g, '$1').replace(/`([^`]+)`/g, '$1').replace(/^#+\s*/gm, '')

const inline = (s: string): ReactNode[] =>
  s.split(/(\*\*.+?\*\*|`[^`]+`)/g).map((p, i) => (p.length > 4 && p.startsWith('**') ? <b key={i}>{p.slice(2, -2)}</b> : p.length > 2 && p.startsWith('`') ? <code key={i}>{p.slice(1, -1)}</code> : p))

/** The agent's own words keep the little Markdown it writes in: bullet lists, bold, code and headings. Anything else stays as typed. */
function Md({ text }: { text: string }) {
  const blocks: { list: boolean; lines: string[] }[] = []
  for (const line of text.split('\n')) {
    const item = /^\s*[-*]\s+(.*)$/.exec(line)
    const last = blocks.at(-1)
    if (last && last.list === Boolean(item)) last.lines.push(item ? item[1] : line)
    else blocks.push({ list: Boolean(item), lines: [item ? item[1] : line] })
  }
  return (
    <div className="md">
      {blocks.map((b, i) => {
        if (b.list) return <ul key={i}>{b.lines.map((l, k) => <li key={k}>{inline(l)}</li>)}</ul>
        // The blank lines round a list are the list's own margins.
        const lines = b.lines.join('\n').replace(/^\n+|\n+$/g, '').split('\n')
        if (lines.length === 1 && !lines[0]) return null
        return lines.map((l, k) => {
          const head = /^#+\s*(.*)$/.exec(l)
          return <Fragment key={`${i}.${k}`}>{k > 0 && '\n'}{head ? <b>{head[1]}</b> : inline(l)}</Fragment>
        })
      })}
    </div>
  )
}

/** One line per event worth a person's attention. */
function feedLine(e: JournalEvent): { cls: string; text: string; snap?: number; md?: boolean } | null {
  switch (e.type) {
    case 'job.created':
      return { cls: 'sys', text: t.feed.created }
    case 'job.recovered':
      return { cls: 'sys', text: t.feed.recovered(e.data.fromSnapshot) }
    case 'job.paused':
      return { cls: 'sys', text: t.feed.paused }
    case 'job.resumed':
      return { cls: 'sys', text: t.feed.resumed }
    case 'job.resume_waiting':
      return { cls: 'sys', text: t.feed.resumeWaiting }
    case 'job.stop_requested':
      return { cls: 'sys', text: e.data.accepted ? t.feed.acceptedAsIs : t.feed.stopAsked }
    case 'job.restart_requested':
      return { cls: 'sys', text: t.feed.restartAsked }
    case 'stage.started':
      return { cls: 'stage', text: t.feed.stageStarted(t.stage[e.data.stage]) }
    case 'stage.finished':
      return e.data.ok ? null : { cls: 'err', text: t.feed.stageFailed(t.stage[e.data.stage]) }
    case 'agent.message':
      return { cls: 'agent', text: e.data.text, md: true }
    case 'progress.reported':
      return { cls: 'progress', text: e.data.message }
    case 'tool.called':
      return { cls: 'tool', text: e.data.tool }
    case 'tool.result':
      return e.data.ok ? null : { cls: 'err', text: `${t.feed.toolError(e.data.tool)} — ${e.data.text.slice(0, 240)}` }
    case 'snapshot.created': {
      const m = e.data.metrics
      return { cls: 'snap', snap: e.data.n, text: `${t.feed.snapshot(e.data.n)}${m?.withinPct !== undefined ? ` · ${m.withinPct.toFixed(1)}% ${t.within(fmt(m.tolerance, 2))}` : ''}` }
    }
    case 'agent.finished':
      return { cls: 'sys', text: t.feed.handedOver }
    case 'agent.ended':
      // A clean end's summary is the agent's last message, already in the feed.
      return e.data.ok ? { cls: 'sys', text: t.feed.agentEnded(e.data.turns) } : { cls: 'err', text: `${t.feed.agentEnded(e.data.turns)} — ${plain(e.data.summary).slice(0, 400)}` }
    case 'job.finished':
      return { cls: 'sys', text: t.feed.finished(t.status[e.data.status], e.data.criteriaMet) }
    case 'job.failed':
      return { cls: 'err', text: `${t.feed.failed} — ${t.reasons[e.data.error] ?? e.data.error}` }
    case 'analysis.created':
      return { cls: 'stage', text: t.feed.analysis(e.data.graph.planes.length, e.data.graph.cylinders.length) }
    case 'plan.created':
      return { cls: 'progress', text: t.feed.plan(e.data.plan.archetype, e.data.plan.groups.length) }
    case 'validation.result':
      return { cls: e.data.met ? 'snap' : 'err', text: t.feed.validation(e.data.met, t.criteriaPhase[e.data.phase]) }
    case 'correction.tried':
      return { cls: e.data.kept ? 'snap' : 'sys', text: t.feed.correction(e.data.feature, e.data.kept) }
    case 'budget.exceeded':
      return { cls: 'err', text: t.feed.budget(t.budgetWhat[e.data.what] ?? e.data.what, e.data.used, e.data.limit) }
    case 'job.profile_set':
      return { cls: 'sys', text: t.feed.profile(e.data.profile) }
    default:
      return null
  }
}

type Item = { key: number; ts: string; cls: string; text: string; snap?: number; md?: boolean } | { key: number; ts: string; tools: string[] }

export function Feed({ events, onSnap }: { events: JournalEvent[]; onSnap: (n: number) => void }) {
  const [on, setOn] = useState<Record<Kind, boolean>>({ agent: true, tools: true, snaps: true, errors: true, system: true })
  const [open, setOpen] = useState<Set<number>>(new Set())
  const items = useMemo(() => {
    // Oldest first, so a run of calls folds onto its first; then newest first by time, not by arrival.
    const out: Item[] = []
    for (const e of events) {
      const line = feedLine(e)
      if (!line || !on[KIND_OF[line.cls]]) continue
      const prev = out.at(-1)
      if (line.cls === 'tool' && prev && 'tools' in prev) prev.tools.push(line.text)
      else if (line.cls === 'tool') out.push({ key: e.seq, ts: e.ts, tools: [line.text] })
      else out.push({ key: e.seq, ts: e.ts, ...line })
    }
    return out.reverse().sort((a, b) => b.ts.localeCompare(a.ts)).slice(0, 400)
  }, [events, on])
  return (
    <div className="feed-pane">
      <div className="card-head">
        <div className="filters" role="group" aria-label={t.feedFilters}>
          {KINDS.map((k) => (
            <button key={k} className={`filter filter-${k}${on[k] ? ' on' : ''}`} aria-pressed={on[k]} onClick={() => setOn({ ...on, [k]: !on[k] })}>
              {t.feedKind[k]}
            </button>
          ))}
        </div>
      </div>
      <ol className="feed">
        {items.map((it) =>
          'tools' in it ? (
            <li key={it.key} className="feed-tool">
              <time>{time(it.ts)}</time>
              <span>
                <button
                  className="fold"
                  aria-expanded={open.has(it.key)}
                  onClick={() => {
                    const next = new Set(open)
                    if (!next.delete(it.key)) next.add(it.key)
                    setOpen(next)
                  }}
                >
                  <span className={`caret${open.has(it.key) ? ' open' : ''}`}>▸</span> {t.toolRun(it.tools.length)}
                  {!open.has(it.key) && <em> {[...new Set(it.tools)].slice(0, 3).join(', ')}</em>}
                </button>
                {open.has(it.key) && (
                  <ul className="tool-list">
                    {it.tools.map((name, i) => (
                      <li key={i}>{name}</li>
                    ))}
                  </ul>
                )}
              </span>
            </li>
          ) : (
            <li key={it.key} className={`feed-${it.cls}`}>
              <time>{time(it.ts)}</time>
              {it.snap !== undefined ? (
                <button className="link feed-snap-link" onClick={() => onSnap(it.snap!)} title={t.showSnapshot}>
                  {it.text}
                </button>
              ) : it.md ? (
                <Md text={it.text} />
              ) : (
                <span>{it.text}</span>
              )}
            </li>
          ),
        )}
      </ol>
    </div>
  )
}
