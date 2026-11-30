// SPDX-License-Identifier: AGPL-3.0-only
// The section as a flat drawing: the scan's and the model's outlines in the
// section plane, to read a profile the way a drawing shows it. The wheel zooms
// about the cursor, a drag pans, and the cursor's place in the plane is read out.
import { useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type WheelEvent } from 'react'
import { t } from './locale.ts'
import { profileDxf, profileName, profileSvg } from './profileExport.ts'
import { niceStep } from './scene.ts'

function save(text: string, name: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }))
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/** Outlines in the plane, as 2D segment pairs: u0 v0 u1 v1 … */
export interface Profile {
  scan: Float32Array | null
  model: Float32Array | null
  /** The plane's two drawing axes, as the world's (X, Y or Z). */
  axes: [string, string]
  /** Where the plane cuts its own axis. */
  at: string
}

/** Segments as one SVG path, v upwards. */
const pathOf = (s: Float32Array | null) => {
  if (!s) return ''
  const out: string[] = []
  for (let i = 0; i + 3 < s.length; i += 4) out.push(`M${s[i]} ${-s[i + 1]}L${s[i + 2]} ${-s[i + 3]}`)
  return out.join('')
}

function boundsOf(...all: (Float32Array | null)[]) {
  let [u0, v0, u1, v1] = [Infinity, Infinity, -Infinity, -Infinity]
  for (const s of all)
    for (let i = 0; s && i + 1 < s.length; i += 2) {
      u0 = Math.min(u0, s[i])
      u1 = Math.max(u1, s[i])
      v0 = Math.min(v0, s[i + 1])
      v1 = Math.max(v1, s[i + 1])
    }
  return Number.isFinite(u0) ? { u0, v0, u1, v1 } : null
}

export function SectionProfile({ profile, onClose }: { profile: Profile; onClose: () => void }) {
  const svg = useRef<SVGSVGElement>(null)
  const paths = useMemo(() => ({ scan: pathOf(profile.scan), model: pathOf(profile.model) }), [profile.scan, profile.model])
  const fit = useMemo(() => {
    const b = boundsOf(profile.scan, profile.model)
    if (!b) return null
    const pad = Math.max(b.u1 - b.u0, b.v1 - b.v0) * 0.06 || 1
    return { x: b.u0 - pad, y: -b.v1 - pad, w: b.u1 - b.u0 + 2 * pad, h: b.v1 - b.v0 + 2 * pad }
  }, [profile.scan, profile.model])
  // The view box the person zoomed or panned to; reset when the outline's extent changes.
  const [box, setBox] = useState<{ key: unknown; x: number; y: number; w: number; h: number } | null>(null)
  const view = box && box.key === fit ? box : fit
  const [cursor, setCursor] = useState<[number, number] | null>(null)

  /** The plane's coordinates under a page point. */
  const toPlane = (cx: number, cy: number): [number, number] | null => {
    const m = svg.current?.getScreenCTM()
    if (!m) return null
    const p = new DOMPoint(cx, cy).matrixTransform(m.inverse())
    return [p.x, -p.y]
  }
  const zoom = (e: WheelEvent) => {
    if (!view) return
    const p = toPlane(e.clientX, e.clientY)
    if (!p) return
    const k = Math.exp(e.deltaY * 0.0015)
    const [px, py] = [p[0], -p[1]]
    setBox({ key: fit, x: px - (px - view.x) * k, y: py - (py - view.y) * k, w: view.w * k, h: view.h * k })
  }
  const pan = (e: ReactPointerEvent) => {
    if (!view || e.button !== 0) return
    const r = svg.current!.getBoundingClientRect()
    // The drawing keeps its proportions: one screen pixel is the larger of the two scales.
    const per = Math.max(view.w / r.width, view.h / r.height)
    const [x0, y0, v0] = [e.clientX, e.clientY, view]
    const move = (ev: PointerEvent) => setBox({ key: fit, x: v0.x - (ev.clientX - x0) * per, y: v0.y - (ev.clientY - y0) * per, w: v0.w, h: v0.h })
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  const bar = view ? niceStep(view.w / 5) : 0
  const fmt = (v: number) => v.toFixed(3)
  return (
    <div className="section-profile" role="dialog" aria-label={t.tools.profile}>
      <header>
        <strong>{t.tools.profile}</strong>
        <span className="muted">{t.tools.profileAt(profile.at)}</span>
        <span className="legend-swatches">
          {profile.scan && <span className="sw-scan">{t.show.scan}</span>}
          {profile.model && <span className="sw-model">{t.show.model}</span>}
        </span>
        <button className="link" onClick={() => setBox(null)}>
          {t.fitView}
        </button>
        {fit && (
          <>
            <button className="link" title={t.tools.exportHint} onClick={() => save(profileSvg(profile), `${profileName(profile)}.svg`, 'image/svg+xml')}>
              SVG
            </button>
            <button className="link" title={t.tools.exportHint} onClick={() => save(profileDxf(profile), `${profileName(profile)}.dxf`, 'application/dxf')}>
              DXF
            </button>
          </>
        )}
        <button className="icon-btn" onClick={onClose} aria-label={t.tools.clear}>
          ×
        </button>
      </header>
      {view ? (
        <svg
          ref={svg}
          viewBox={`${view.x} ${view.y} ${view.w} ${view.h}`}
          onWheel={zoom}
          onPointerDown={pan}
          onPointerMove={(e) => setCursor(toPlane(e.clientX, e.clientY))}
          onPointerLeave={() => setCursor(null)}
        >
          <path d={paths.model} className="profile-model" vectorEffect="non-scaling-stroke" />
          <path d={paths.scan} className="profile-scan" vectorEffect="non-scaling-stroke" />
          {/* The scale bar in the drawing's own units, so it stays true at any zoom and any window shape. */}
          <g className="profile-scale">
            <line x1={view.x + view.w * 0.04} x2={view.x + view.w * 0.04 + bar} y1={view.y + view.h * 0.95} y2={view.y + view.h * 0.95} vectorEffect="non-scaling-stroke" />
            <text x={view.x + view.w * 0.04} y={view.y + view.h * 0.95 - view.h * 0.02} fontSize={view.h * 0.05}>
              {bar} {t.mm}
            </text>
          </g>
        </svg>
      ) : (
        <p className="muted small">{t.tools.profileEmpty}</p>
      )}
      <footer>
        <span>{cursor ? `${profile.axes[0]} ${fmt(cursor[0])} · ${profile.axes[1]} ${fmt(cursor[1])}` : t.tools.profileHelp}</span>
      </footer>
    </div>
  )
}
