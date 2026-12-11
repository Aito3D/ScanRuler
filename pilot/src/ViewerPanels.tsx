// SPDX-License-Identifier: AGPL-3.0-only
// The 3D view's panels that hold no 3D state: the display style menu, the
// deviation legend and its histogram, the section bar and the shortcut list.
import { useEffect, useRef, useState } from 'react'
import type { Histogram } from './deviation.ts'
import type { ThicknessStats } from './thickness.ts'
import type { ScanRegion } from '../../shared/src/journal.ts'
import { regionHue } from './scene.ts'
import { Icon } from './icons.tsx'
import { t } from './locale.ts'
import { COLORS, LIGHTINGS, MATERIALS, STYLES, type ColorPreset, type Look } from './look.ts'

export type Axis = 'x' | 'y' | 'z'
export interface Clip {
  on: boolean
  axis: Axis
  at: number
  flip: boolean
}

export function LookMenu({ look, set, open, setOpen }: { look: Look; set: (l: Look) => void; open: boolean; setOpen: (o: boolean) => void }) {
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const away = (e: PointerEvent) => !root.current?.contains(e.target as Node) && setOpen(false)
    window.addEventListener('pointerdown', away)
    return () => window.removeEventListener('pointerdown', away)
  }, [open, setOpen])
  return (
    <div className="look-menu" ref={root}>
      <button className={`look-btn${open ? ' active' : ''}`} onClick={() => setOpen(!open)} aria-expanded={open} aria-haspopup="true" title={`${t.look.title} (K)`}>
        <span className={`look-swatch mat-${look.material}`} style={look.color ? { background: COLORS[look.color] } : undefined} />
        {t.look.style[look.style]}
        <span className={`caret${open ? ' open' : ''}`}>▾</span>
      </button>
      {open && (
        <div className="look-pop" role="dialog" aria-label={t.look.title}>
          <h4>{t.look.styleTitle}</h4>
          <div className="look-styles">
            {STYLES.map((st) => (
              <button key={st} className={look.style === st ? 'on' : ''} aria-pressed={look.style === st} onClick={() => set({ ...look, style: st })}>
                <span className={`style-ico style-${st}`} aria-hidden="true" />
                {t.look.style[st]}
              </button>
            ))}
          </div>
          <h4>{t.look.materialTitle}</h4>
          <div className="look-materials">
            {(Object.keys(MATERIALS) as (keyof typeof MATERIALS)[]).map((m) => (
              <button key={m} className={look.material === m ? 'on' : ''} aria-pressed={look.material === m} onClick={() => set({ ...look, material: m })} title={t.look.material[m]}>
                <span className={`look-swatch big mat-${m}`} />
                <small>{t.look.material[m]}</small>
              </button>
            ))}
          </div>
          <h4>{t.look.colorTitle}</h4>
          <div className="look-colors">
            <button className={look.color === null ? 'on' : ''} aria-pressed={look.color === null} onClick={() => set({ ...look, color: null })} title={t.look.colorOwn}>
              <span className={`look-swatch mat-${look.material}`} />
            </button>
            {(Object.keys(COLORS) as ColorPreset[]).map((c) => (
              <button key={c} className={look.color === c ? 'on' : ''} aria-pressed={look.color === c} onClick={() => set({ ...look, color: c })} title={t.look.color[c]} aria-label={t.look.color[c]}>
                <span className="look-swatch" style={{ background: COLORS[c] }} />
              </button>
            ))}
          </div>
          <h4>{t.look.lightingTitle}</h4>
          <div className="seg small">
            {LIGHTINGS.map((l) => (
              <button key={l} className={look.lighting === l ? 'on' : ''} aria-pressed={look.lighting === l} onClick={() => set({ ...look, lighting: l })}>
                {t.look.lighting[l]}
              </button>
            ))}
          </div>
          <p className="muted small">{t.look.note}</p>
        </div>
      )}
    </div>
  )
}

/** Keeps what is typed ("0.", "") while it is not yet a number, instead of snapping back to the current range. */
function RangeInput({ range, setRange }: { range: number; setRange: (r: number) => void }) {
  const [text, setText] = useState<string | null>(null)
  return (
    <input
      type="number"
      min={0.01}
      step={0.05}
      value={text ?? Number(range.toFixed(3))}
      onChange={(e) => {
        setText(e.target.value)
        const v = Number(e.target.value)
        if (e.target.value !== '' && v > 0) setRange(Math.max(0.01, v))
      }}
      onBlur={() => setText(null)}
    />
  )
}

export function Legend({
  hist,
  outOnly,
  setOutOnly,
  tol,
  range,
  rangeSet,
  setRange,
}: {
  hist: Histogram | null
  outOnly: boolean
  setOutOnly: (on: boolean) => void
  tol: number
  range: number
  rangeSet: boolean
  /** null: back to the automatic range. */
  setRange: (r: number | null) => void
}) {
  const hb = hist ? Math.max(1, ...hist.bins) : 1
  return (
    <div className="legend">
      {hist && (
        <svg className="legend-hist" viewBox={`0 0 ${hist.bins.length} 20`} preserveAspectRatio="none" aria-hidden="true">
          {hist.bins.map((b, i) => (
            <rect key={i} x={i + 0.1} width={0.8} y={20 - (20 * b) / hb} height={(20 * b) / hb} />
          ))}
          <line x1={(hist.bins.length * (1 - tol / range)) / 2} x2={(hist.bins.length * (1 - tol / range)) / 2} y1={0} y2={20} className="tol" />
          <line x1={(hist.bins.length * (1 + tol / range)) / 2} x2={(hist.bins.length * (1 + tol / range)) / 2} y1={0} y2={20} className="tol" />
        </svg>
      )}
      <div className={`legend-bar${outOnly ? ' out-only' : ''}`} style={{ ['--tol' as string]: `${(tol / range) * 50}%` }} />
      <div className="legend-ends">
        <span>−{range.toFixed(2)}</span>
        <small title={hist ? t.legendWithinHint : undefined}>{hist ? t.legendWithin(((100 * hist.within) / Math.max(1, hist.total)).toFixed(1), tol.toFixed(2)) : t.legend(range.toFixed(2))}</small>
        <span>+{range.toFixed(2)}</span>
      </div>
      <div className="legend-controls">
        <label title={t.display.rangeHint}>
          ±
          <RangeInput range={range} setRange={setRange} />
          {t.mm}
        </label>
        {rangeSet && (
          <button className="link" onClick={() => setRange(null)}>
            {t.display.auto}
          </button>
        )}
        <label className="out-toggle" title={`${t.display.outOnlyHint} (H)`}>
          <input type="checkbox" checked={outOnly} onChange={(e) => setOutOnly(e.target.checked)} /> {t.display.outOnly}
        </label>
      </div>
    </div>
  )
}

export function SectionBar({ clip, set, profile, setProfile }: { clip: Clip; set: (c: Clip) => void; profile: boolean; setProfile: (on: boolean) => void }) {
  return (
    <div className="viewer-section">
      <span className="muted">{t.tools.section}</span>
      <div className="seg small">
        {(['x', 'y', 'z'] as const).map((a) => (
          <button key={a} className={clip.axis === a ? 'on' : ''} onClick={() => set({ ...clip, axis: a })}>
            {a.toUpperCase()}
          </button>
        ))}
      </div>
      <input type="range" min={0} max={1} step={0.002} value={clip.at} onChange={(e) => set({ ...clip, at: Number(e.target.value) })} aria-label={t.tools.sectionAt} />
      <button className="icon-btn" onClick={() => set({ ...clip, flip: !clip.flip })} title={t.tools.sectionFlip} aria-label={t.tools.sectionFlip}>
        <Icon name="flip" />
      </button>
      <button className={`icon-btn${profile ? ' active' : ''}`} onClick={() => setProfile(!profile)} title={`${t.tools.profileHint} (Z)`} aria-label={t.tools.profile} aria-pressed={profile}>
        <Icon name="profile" />
      </button>
    </div>
  )
}

export function KeysHelp() {
  return (
    <div className="keys-help" role="dialog" aria-label={t.keys.title}>
      <h3>{t.keys.title}</h3>
      <dl>
        {t.keys.list.map(([k, what]) => (
          <div key={k}>
            <dt>
              <kbd>{k}</kbd>
            </dt>
            <dd>{what}</dd>
          </div>
        ))}
      </dl>
    </div>
  )
}

/** The measuring tool's panel: its modes, what to click next, and the readings. */
export function MeasurePanel({
  mode,
  choose,
  hint,
  readout,
  clear,
  close,
}: {
  mode: 'measure' | 'angle' | 'probe'
  choose: (m: 'measure' | 'angle' | 'probe') => void
  hint: string
  readout: { names: string; lines: string[] } | null
  clear: () => void
  close: () => void
}) {
  return (
    <div className="measure-panel" role="dialog" aria-label={t.tools.measureTitle}>
      <header>
        <strong>{t.tools.measureTitle}</strong>
        <button className="icon-btn" onClick={close} aria-label={t.tools.clear} title={`${t.keys.esc}`}>
          <Icon name="close" />
        </button>
      </header>
      <div className="seg small" role="group">
        {(['measure', 'angle', 'probe'] as const).map((m) => (
          <button key={m} className={mode === m ? 'on' : ''} aria-pressed={mode === m} onClick={() => mode !== m && choose(m)} title={`${t.tools.hint[m]} (${t.tools.key[m]})`}>
            {t.tools.name[m]}
          </button>
        ))}
      </div>
      <p className="muted small">{hint}</p>
      {readout && (
        <div className="measure-readout">
          <div className="muted small">{readout.names}</div>
          {readout.lines.map((l) => (
            <div key={l} className="measure-line">
              {l}
            </div>
          ))}
          <button className="link" onClick={clear}>
            {t.tools.clear}
          </button>
        </div>
      )}
    </div>
  )
}

/** The wall thickness map's key: red under the minimum wall, yellow to blue up to three times it. */
export function ThicknessLegend({ stats, failed, minWall, setMinWall }: { stats: ThicknessStats | null; failed: boolean; minWall: number; setMinWall: (v: number) => void }) {
  const hb = stats ? Math.max(1, ...stats.bins) : 1
  return (
    <div className="legend">
      {stats && stats.total > 0 && (
        <svg className="legend-hist" viewBox={`0 0 ${stats.bins.length} 20`} preserveAspectRatio="none" aria-hidden="true">
          {stats.bins.map((b, i) => (
            <rect key={i} x={i + 0.1} width={0.8} y={20 - (20 * b) / hb} height={(20 * b) / hb} className={(i + 1) * stats.top <= minWall * stats.bins.length ? 'thin' : undefined} />
          ))}
          {/* The minimum wall, where the bar turns from red. */}
          <line x1={(stats.bins.length * minWall) / stats.top} x2={(stats.bins.length * minWall) / stats.top} y1={0} y2={20} className="tol" />
        </svg>
      )}
      <div className="legend-bar thickness" style={{ ['--min' as string]: `${(100 * minWall) / (stats?.top ?? 3 * minWall)}%` }} />
      <div className="legend-ends">
        <span>0</span>
        <small title={stats?.thinnest != null ? t.thickness.thinnestHint(stats.thinnest.toFixed(2)) : undefined}>
          {failed
            ? t.thickness.failed
            : !stats
              ? t.thickness.computing
              : stats.thinnest === null
                ? t.thickness.none
                : t.thickness.summary(((100 * stats.under) / stats.total).toFixed(1), minWall.toFixed(2))}
        </small>
        <span>{(stats?.top ?? 3 * minWall).toFixed(2)}</span>
      </div>
      <div className="legend-controls">
        <label title={t.thickness.minHint}>
          {t.thickness.min}
          <RangeInput range={minWall} setRange={setMinWall} />
          {t.mm}
        </label>
      </div>
    </div>
  )
}

/** A region as one line: its type, the sizes that type has (mm), how far the scan strays from it. */
export function regionLine(r: ScanRegion): string {
  const name = t.regions.type[r.type]
  if (r.type === 'freeform') return r.along ? `${name} · ${t.regions.extruded}` : name
  const sizes =
    r.type === 'cone' && r.halfAngleDeg !== undefined
      ? [t.regions.halfAngle(r.halfAngleDeg.toFixed(1))]
      : r.type === 'torus' && r.radius !== undefined && r.minor !== undefined
        ? [t.regions.major(r.radius.toFixed(2)), t.regions.minor(r.minor.toFixed(2))]
        : (r.type === 'cylinder' || r.type === 'sphere') && r.radius !== undefined
          ? [t.regions.diameter((2 * r.radius).toFixed(2))]
          : []
  return [name, ...sizes, t.regions.sigma(r.sigma.toFixed(2))].join(' · ')
}

/** The regions' key: each type the scan has, in its hue, with how many. */
export function RegionsLegend({ regions, failed }: { regions: ScanRegion[]; failed?: boolean }) {
  const types = (Object.keys(t.regions.type) as ScanRegion['type'][]).map((type) => ({ type, n: regions.filter((r) => r.type === type).length })).filter((x) => x.n)
  return (
    <div className="legend regions-legend">
      {types.map(({ type, n }) => (
        <div key={type} className="regions-row">
          <span className="swatch" style={{ background: `hsl(${360 * regionHue(type)} 90% 50%)` }} />
          <span>{t.regions.type[type]}</span><span className="muted">{n}</span>
        </div>
      ))}
      <small className="muted">{failed ? t.regions.failed : t.regions.legend}</small>
    </div>
  )
}

export type ScanColor = 'none' | 'deviation' | 'thickness' | 'regions'
/** The colourings on offer: the regions only for a job that has them (none made before they were read). */
export const colorings = (regions: boolean): ScanColor[] => ['none', 'deviation', 'thickness', ...(regions ? (['regions'] as const) : [])]

/** What the scan is coloured by, at the end of the layers: the button turns the map last chosen on or off,
 *  the caret before it opens the choice of map. */
export function ColorMenu({ color, last, set, regions }: { color: ScanColor; last: Exclude<ScanColor, 'none'>; set: (c: ScanColor) => void; regions: boolean }) {
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const away = (e: PointerEvent) => !root.current?.contains(e.target as Node) && setOpen(false)
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && (e.stopPropagation(), setOpen(false))
    window.addEventListener('pointerdown', away)
    window.addEventListener('keydown', esc, true)
    return () => {
      window.removeEventListener('pointerdown', away)
      window.removeEventListener('keydown', esc, true)
    }
  }, [open])
  const shown = color !== 'none' ? color : last === 'regions' && !regions ? 'deviation' : last
  const name = (c: ScanColor) => (c === 'none' ? t.display.colorNone : t.show[c])
  return (
    <div className="color-menu" ref={root}>
      <button className={`color-caret${open ? ' open' : ''}`} onClick={() => setOpen(!open)} aria-haspopup="menu" aria-expanded={open} aria-label={t.display.colorPick} title={t.display.colorPick}>
        <Icon name="chevron" size={12} />
      </button>
      <button className={color !== 'none' ? 'on' : ''} aria-pressed={color !== 'none'} onClick={() => set(color === 'none' ? shown : 'none')} title={`${t.show[shown]} (${t.keys.layer[shown]})`}>
        <span className={`swatch swatch-${shown}`} />
        {t.show[shown]}
      </button>
      {open && (
        <div className="color-pop" role="menu" aria-label={t.display.colorPick}>
          {colorings(regions).map((c) => (
            <button
              key={c}
              role="menuitemradio"
              aria-checked={color === c}
              className={color === c ? 'on' : ''}
              onClick={() => {
                set(c)
                setOpen(false)
              }}
            >
              <span className={`swatch swatch-${c}`} />
              <span className="color-name">{name(c)}</span>
              {c !== 'none' && <kbd>{t.keys.layer[c]}</kbd>}
              <span className="color-check" aria-hidden="true">{color === c ? '✓' : ''}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
