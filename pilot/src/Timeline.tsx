// SPDX-License-Identifier: AGPL-3.0-only
// The timeline: one step per snapshot, with the share of the scan within
// tolerance drawn over it, the stages as bands, checkpoints and refused calls
// as ticks. Clicking or dragging over the curve picks a snapshot.
import { useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from 'react'
import type { JournalEvent, Stage } from '../../shared/src/journal.ts'
import { Icon } from './icons.tsx'
import { t } from './locale.ts'
import { featureChange, snapAtOrAfter, time } from './util.ts'

type Snap = JournalEvent<'snapshot.created'>
export type CompareSpec = 'none' | 'prev' | 'first' | number

const STAGE_TINT: Record<Stage, string> = {
  ingest: '#6b7380',
  analyze: '#5b8def',
  plan: '#9b7be0',
  build: '#d9a441',
  validate: '#2fb36b',
  correct: '#e07a3a',
  export: '#3ab8c4',
}

export function Timeline({
  snaps,
  events,
  current,
  live,
  onPick,
  compare,
  setCompare,
  compareTo,
  target,
  chosen = null,
  onChoose,
  chooseBlocked = null,
}: {
  snaps: Snap[]
  events: JournalEvent[]
  current?: Snap
  live: boolean
  onPick: (n: number | null) => void
  compare: CompareSpec
  setCompare: (c: CompareSpec) => void
  compareTo: number | null
  /** The share within tolerance the exit criteria ask for, %. */
  target: number | null
  /** The snapshot the person took as the final part, if any. */
  chosen?: number | null
  /** Takes a snapshot as the final part; resolves to an error to show, or null. */
  onChoose?: (n: number) => Promise<string | null>
  /** Why no snapshot can be taken now (the job runs, no queue), or null. */
  chooseBlocked?: string | null
}) {
  const svg = useRef<SVGSVGElement>(null)
  const [hover, setHover] = useState<number | null>(null)
  /** The right-click menu: on which snapshot, where on the page, whether it asks to confirm, and its error. */
  const [menu, setMenu] = useState<{ i: number; x: number; y: number; confirm: boolean; error: string | null; sending?: boolean } | null>(null)
  useEffect(() => {
    if (!menu) return
    const close = (e: Event) => (e.type !== 'keydown' || (e as KeyboardEvent).key === 'Escape') && setMenu(null)
    window.addEventListener('pointerdown', close)
    window.addEventListener('keydown', close)
    return () => {
      window.removeEventListener('pointerdown', close)
      window.removeEventListener('keydown', close)
    }
  }, [menu])
  const marks = useMemo(() => {
    // Each event placed at the snapshot it led to (the first one after it).
    const at = (seq: number) => snapAtOrAfter(snaps, seq)
    const bands = events.filter((e): e is JournalEvent<'stage.started'> => e.type === 'stage.started').map((e) => ({ stage: e.data.stage, from: at(e.seq) }))
    const errors = [...new Set(events.filter((e) => e.type === 'tool.result' && !e.data.ok).map((e) => at(e.seq)))]
    return { bands, errors }
  }, [snaps, events])
  if (!snaps.length) return <div className="timeline muted">{t.noSnapshots}</div>
  const N = snaps.length
  const last = snaps.at(-1)!.data.n
  const first = snaps[0].data.n
  const idx = current ? snaps.indexOf(current) : N - 1
  const pcts = snaps.map((s) => s.data.metrics?.withinPct)
  const known = pcts.filter((v): v is number => v !== undefined)
  // The floor follows the bulk of the readings, not the first rough ones: lower values sit on the axis.
  const sorted = [...known].sort((a, b) => a - b)
  const p10 = sorted[Math.floor(sorted.length * 0.1)] ?? 0
  const lo = Math.max(0, Math.min(Math.floor((Math.min(p10, target ?? 100) - 5) / 10) * 10, 90))
  const x = (i: number) => (N === 1 ? 50 : (i / (N - 1)) * 100)
  const y = (v: number) => 30 - ((Math.max(lo, v) - lo) / (100 - lo)) * 28
  let line = ''
  pcts.forEach((v, i) => v !== undefined && (line += `${line ? 'L' : 'M'}${x(i)},${y(v)}`))
  const area = known.length ? `${line}L${x(pcts.map((v, i) => (v === undefined ? -1 : i)).filter((i) => i >= 0).at(-1)!)},30L${x(pcts.findIndex((v) => v !== undefined))},30Z` : ''
  const pickAt = (clientX: number) => {
    const r = svg.current!.getBoundingClientRect()
    const i = Math.round(((clientX - r.left) / r.width) * (N - 1))
    return Math.max(0, Math.min(N - 1, i))
  }
  const choose = (i: number) => onPick(i === N - 1 ? null : snaps[i].data.n)
  const drag = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (e.button !== 0) return
    choose(pickAt(e.clientX))
    const move = (ev: PointerEvent) => choose(pickAt(ev.clientX))
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }
  // A hover left over from a longer job's timeline must not point past this one.
  const shown = Math.min(hover ?? idx, N - 1)
  const s = snaps[shown]
  const prev = snaps[shown - 1]?.data.metrics?.withinPct
  const pct = s.data.metrics?.withinPct
  const delta = pct !== undefined && prev !== undefined ? pct - prev : null
  const changed = shown > 0 ? featureChange(snaps[shown - 1].data.features, s.data.features) : { added: [], removed: [] }
  const list = (names: string[]) => (names.length > 3 ? `${names.slice(0, 3).join(', ')} +${names.length - 3}` : names.join(', '))
  const cmpIdx = compareTo === null ? -1 : snaps.findIndex((x) => x.data.n === compareTo)
  const chosenIdx = chosen === null ? -1 : snaps.findIndex((x) => x.data.n === chosen)
  const openMenu = (e: ReactMouseEvent) => {
    if (!onChoose) return
    e.preventDefault()
    const i = pickAt(e.clientX)
    choose(i)
    setMenu({ i, x: e.clientX, y: e.clientY, confirm: false, error: null })
  }
  const menuSnap = menu ? snaps[menu.i] : null
  // A snapshot with its STEP can be the result; one whose project was not kept has it made again on the server.
  const unusable = menuSnap && !menuSnap.data.step ? t.chooseResult.noStep : null
  const rebuilds = Boolean(menuSnap && !menuSnap.data.project)
  const takeIt = async () => {
    if (!menu || !menuSnap) return
    // A rebuild takes up to a minute: the button holds until the answer, so it is not sent twice.
    setMenu({ ...menu, sending: true, error: null })
    const error = await onChoose!(menuSnap.data.n)
    setMenu(error ? { ...menu, sending: false, error } : null)
  }
  return (
    <div className="timeline">
      <div className="tl-track" title={onChoose ? t.chooseResult.hint : undefined}>
        <svg
          ref={svg}
          className="tl-chart"
          viewBox="0 0 100 34"
          preserveAspectRatio="none"
          onPointerDown={drag}
          onContextMenu={openMenu}
          onPointerMove={(e) => setHover(pickAt(e.clientX))}
          onPointerLeave={() => setHover(null)}
          role="img"
          aria-label={t.timelineChart}
        >
          {marks.bands.map((b, i) => {
            const to = marks.bands[i + 1]?.from ?? N - 1
            return <rect key={i} x={x(b.from)} width={Math.max(0.3, x(to) - x(b.from))} y={31} height={3} fill={STAGE_TINT[b.stage]} opacity={0.85}><title>{t.stage[b.stage]}</title></rect>
          })}
          {target !== null && target > lo && <line className="tl-target" x1={0} x2={100} y1={y(target)} y2={y(target)} />}
          {area && <path className="tl-area" d={area} />}
          {line && <path className="tl-line" d={line} vectorEffect="non-scaling-stroke" />}
          {snaps.map((sn, i) => (sn.data.afterTool.startsWith('checkpoint') ? <circle key={i} className="tl-check" cx={x(i)} cy={y(sn.data.metrics?.withinPct ?? lo)} r={0.9} /> : null))}
          {marks.errors.map((i) => (
            <line key={`e${i}`} className="tl-err" x1={x(i)} x2={x(i)} y1={27} y2={31} vectorEffect="non-scaling-stroke" />
          ))}
          {cmpIdx >= 0 && <line className="tl-cmp" x1={x(cmpIdx)} x2={x(cmpIdx)} y1={0} y2={31} vectorEffect="non-scaling-stroke" />}
          {chosenIdx >= 0 && (
            <line className="tl-chosen" x1={x(chosenIdx)} x2={x(chosenIdx)} y1={0} y2={31} vectorEffect="non-scaling-stroke">
              <title>{t.chooseResult.mark(chosen!)}</title>
            </line>
          )}
          <line className="tl-cur" x1={x(idx)} x2={x(idx)} y1={0} y2={31} vectorEffect="non-scaling-stroke" />
          {hover !== null && hover !== idx && <line className="tl-hover" x1={x(hover)} x2={x(hover)} y1={0} y2={31} vectorEffect="non-scaling-stroke" />}
        </svg>
        <input
          type="range"
          className="tl-range"
          min={first}
          max={last}
          step={1}
          value={current?.data.n ?? last}
          aria-label={t.timeline}
          onChange={(e) => {
            const n = Number(e.target.value)
            const i = snaps.findIndex((x) => x.data.n >= n)
            choose(i < 0 ? N - 1 : i)
          }}
        />
      </div>
      <div className="tl-info">
        <div className="tl-nav seg small">
          <button onClick={() => choose(0)} disabled={idx <= 0} title={t.firstSnap} aria-label={t.firstSnap}>
            ⏮
          </button>
          <button onClick={() => choose(idx - 1)} disabled={idx <= 0} title={t.prevSnap} aria-label={t.prevSnap}>
            <Icon name="chevronLeft" size={14} />
          </button>
          <button onClick={() => choose(idx + 1)} disabled={idx >= N - 1} title={t.nextSnap} aria-label={t.nextSnap}>
            <Icon name="chevron" size={14} />
          </button>
        </div>
        <span className="tl-label">
          <b>{t.snapshot(s.data.n, last)}</b>
          {s.data.n === chosen && <span className="chip chip-done tl-final">{t.chooseResult.final}</span>}
          {pct !== undefined && (
            <>
              {' '}
              · {pct.toFixed(1)}%
              {delta !== null && Math.abs(delta) >= 0.05 && <span className={delta > 0 ? 'up' : 'down'}> {delta > 0 ? '▲' : '▼'} {Math.abs(delta).toFixed(1)}</span>}
            </>
          )}
          <small>
            {t.after(s.data.afterTool.length > 70 ? `${s.data.afterTool.slice(0, 70)}…` : s.data.afterTool)} · {time(s.ts)}
            {changed.added.length > 0 && <span className="up" title={changed.added.join(', ')}> · + {list(changed.added)}</span>}
            {changed.removed.length > 0 && <span className="down" title={changed.removed.join(', ')}> · − {list(changed.removed)}</span>}
          </small>
        </span>
        <label className="tl-compare" title={t.compareHint}>
          {t.compareWith}
          <select
            value={typeof compare === 'number' ? String(compare) : compare}
            onChange={(e) => setCompare(e.target.value === 'none' || e.target.value === 'prev' || e.target.value === 'first' ? e.target.value : Number(e.target.value))}
          >
            <option value="none">—</option>
            <option value="prev">{t.compareOpt.prev}</option>
            <option value="first">{t.compareOpt.first}</option>
            {snaps
              .filter((x) => x.data.afterTool.startsWith('checkpoint'))
              .map((x) => (
                <option key={x.data.n} value={x.data.n}>
                  {t.compareOpt.checkpoint(x.data.n)}
                </option>
              ))}
          </select>
        </label>
        {live ? (
          <span className="chip chip-running live-chip">
            <span className="pulse" aria-hidden="true" />
            {t.live}
          </span>
        ) : (
          <button onClick={() => onPick(null)} title={`${t.followLive} (L)`}>
            {t.followLive}
          </button>
        )}
      </div>
      {menu && menuSnap && (
        // Inside the menu a press is the menu's own: it does not close it.
        <div className="tl-menu" role="menu" style={{ left: menu.x, top: menu.y }} onPointerDown={(e) => e.stopPropagation()}>
          <div className="muted small">{t.snapshot(menuSnap.data.n, last)}</div>
          {menu.confirm ? (
            <>
              <p className="small">{t.chooseResult.confirmText(menuSnap.data.n, snaps.filter((x) => x.data.n > menuSnap.data.n).length)}</p>
              {rebuilds && <p className="muted small">{t.chooseResult.rebuild}</p>}
              <div className="row">
                <button className="good" role="menuitem" onClick={takeIt} disabled={menu.sending}>
                  {t.chooseResult.confirm}
                </button>
                <button onClick={() => setMenu(null)}>{t.controls.cancel}</button>
              </div>
            </>
          ) : (
            <button role="menuitem" disabled={Boolean(chooseBlocked || unusable) || menuSnap.data.n === chosen} title={chooseBlocked ?? unusable ?? undefined} onClick={() => setMenu({ ...menu, confirm: true })}>
              {t.chooseResult.action}
            </button>
          )}
          {(chooseBlocked || unusable) && !menu.confirm && <p className="muted small">{chooseBlocked ?? unusable}</p>}
          {menu.error && <p className="warn small">{t.sendFailed(menu.error)}</p>}
        </div>
      )}
    </div>
  )
}
