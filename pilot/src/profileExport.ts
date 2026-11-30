// SPDX-License-Identifier: AGPL-3.0-only
// The section profile as a drawing file: SVG at true scale (1 unit = 1 mm) and
// DXF, the scan, the model and the overall width and height each on its own
// layer, to take a profile into a CAD sketch or onto paper.
import type { Profile } from './SectionProfile.tsx'

type Seg = [number, number, number, number]
const segs = (s: Float32Array | null): Seg[] => {
  const out: Seg[] = []
  for (let i = 0; s && i + 3 < s.length; i += 4) out.push([s[i], s[i + 1], s[i + 2], s[i + 3]])
  return out
}

/** The drawing's extent, null when the plane cuts nothing. */
function extent(p: Profile) {
  let [u0, v0, u1, v1] = [Infinity, Infinity, -Infinity, -Infinity]
  for (const s of [p.scan, p.model])
    for (let i = 0; s && i + 1 < s.length; i += 2) {
      u0 = Math.min(u0, s[i])
      u1 = Math.max(u1, s[i])
      v0 = Math.min(v0, s[i + 1])
      v1 = Math.max(v1, s[i + 1])
    }
  return Number.isFinite(u0) ? { u0, v0, u1, v1 } : null
}

const num = (v: number) => String(Number(v.toFixed(4)))

/** The overall dimensions: a line under the drawing for its width, one left of it for its height, each with its text. */
function dimensions(e: { u0: number; v0: number; u1: number; v1: number }) {
  const size = Math.max(e.u1 - e.u0, e.v1 - e.v0)
  const gap = size * 0.08
  const h = size * 0.035
  return {
    h,
    lines: [
      [e.u0, e.v0 - gap, e.u1, e.v0 - gap],
      [e.u0, e.v0, e.u0, e.v0 - gap * 1.2],
      [e.u1, e.v0, e.u1, e.v0 - gap * 1.2],
      [e.u0 - gap, e.v0, e.u0 - gap, e.v1],
      [e.u0, e.v0, e.u0 - gap * 1.2, e.v0],
      [e.u0, e.v1, e.u0 - gap * 1.2, e.v1],
    ] as Seg[],
    texts: [
      { u: (e.u0 + e.u1) / 2, v: e.v0 - gap - h * 1.4, text: num(e.u1 - e.u0), rot: 0 },
      { u: e.u0 - gap - h * 0.6, v: (e.v0 + e.v1) / 2, text: num(e.v1 - e.v0), rot: 90 },
    ],
  }
}

export function profileSvg(p: Profile): string {
  const e = extent(p)
  if (!e) return ''
  const d = dimensions(e)
  const pad = Math.max(e.u1 - e.u0, e.v1 - e.v0) * 0.2
  const [x, y, w, h] = [e.u0 - pad, -e.v1 - pad * 0.5, e.u1 - e.u0 + pad * 1.5, e.v1 - e.v0 + pad * 1.5]
  // v goes up in the plane, y down in SVG.
  const path = (s: Seg[]) => s.map(([a, b, c, f]) => `M${num(a)} ${num(-b)}L${num(c)} ${num(-f)}`).join('')
  const stroke = Math.max(w, h) / 600
  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<svg xmlns="http://www.w3.org/2000/svg" width="${num(w)}mm" height="${num(h)}mm" viewBox="${num(x)} ${num(y)} ${num(w)} ${num(h)}">`,
    `<title>Section ${p.axes.join('')} at ${p.at} mm</title>`,
    `<g id="model" fill="none" stroke="#e0661f" stroke-width="${num(stroke)}"><path d="${path(segs(p.model))}"/></g>`,
    `<g id="scan" fill="none" stroke="#1a7fc0" stroke-width="${num(stroke)}"><path d="${path(segs(p.scan))}"/></g>`,
    `<g id="dimensions" fill="#333" stroke="#333" stroke-width="${num(stroke / 2)}" font-family="sans-serif" font-size="${num(d.h)}" text-anchor="middle">`,
    `<path d="${path(d.lines)}"/>`,
    ...d.texts.map((t) => `<text stroke="none" x="${num(t.u)}" y="${num(-t.v)}"${t.rot ? ` transform="rotate(-90 ${num(t.u)} ${num(-t.v)})"` : ''}>${t.text}</text>`),
    `</g>`,
    `<text x="${num(x + pad * 0.1)}" y="${num(y + d.h * 1.5)}" font-family="sans-serif" font-size="${num(d.h)}" fill="#666">Section ${p.axes[0]}${p.axes[1]} at ${p.at} mm · scan blue, model orange</text>`,
    `</svg>`,
  ].join('\n')
}

/** DXF (R12 entities, millimetres): LINE per segment, TEXT for the dimensions; layers SCAN, MODEL, DIMENSIONS. */
export function profileDxf(p: Profile): string {
  const e = extent(p)
  if (!e) return ''
  const d = dimensions(e)
  const out: (string | number)[] = [0, 'SECTION', 2, 'HEADER', 9, '$INSUNITS', 70, 4, 0, 'ENDSEC', 0, 'SECTION', 2, 'ENTITIES']
  const line = (layer: string, colour: number, [a, b, c, f]: Seg) => out.push(0, 'LINE', 8, layer, 62, colour, 10, num(a), 20, num(b), 30, 0, 11, num(c), 21, num(f), 31, 0)
  for (const s of segs(p.scan)) line('SCAN', 5, s)
  for (const s of segs(p.model)) line('MODEL', 30, s)
  for (const s of d.lines) line('DIMENSIONS', 7, s)
  // Centred text: group 72 = 1 and its alignment point in 11/21.
  for (const t of d.texts) out.push(0, 'TEXT', 8, 'DIMENSIONS', 62, 7, 10, num(t.u), 20, num(t.v), 30, 0, 40, num(d.h), 1, t.text, 50, t.rot, 72, 1, 11, num(t.u), 21, num(t.v), 31, 0)
  out.push(0, 'ENDSEC', 0, 'EOF')
  return out.join('\n') + '\n'
}

/** A file name for the profile: `section-XY-at-12.5`. */
export const profileName = (p: Profile) => `section-${p.axes.join('')}-at-${p.at.replace(/[^\d.-]/g, '')}`
