// SPDX-License-Identifier: AGPL-3.0-only
// The 3D view: the scan (grey, or coloured by its deviation from the model),
// and the selected snapshot's model, shown over each other, either side of a
// curtain, or side by side. Its camera is the person's own: loading a new
// snapshot never moves it. Renders only when something changed. The world
// itself (renderer, cameras, draw) is in world.ts, the panels in ViewerPanels.tsx.
import { memo, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import * as THREE from 'three'
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js'
import { toCreasedNormals } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { acceleratedRaycast, computeBoundsTree, disposeBoundsTree } from 'three-mesh-bvh'
import { histogram, type Histogram, type Hotspot } from './deviation.ts'
import { Icon } from './icons.tsx'
import { t } from './locale.ts'
import { applyLighting, applyLook, DEFAULT_LOOK, STYLES, type Look } from './look.ts'
import { angleAt, readOne, relate, type Geo, type Measured, type Reading, type Vec } from './measure.ts'
import { deviationColor, disposeTree, findHotspots, findThickness, GREY, loadScan, meshStep, niceStep, QUIET, regionColor, thicknessColor } from './scene.ts'
import { thicknessStats } from './thickness.ts'
import { litFace, modelGroup, originGroup, pinsGroup, thickEdge } from './layers.ts'
import { sectionSegments } from './section.ts'
import { SectionProfile, type Profile } from './SectionProfile.tsx'
import { typing, useSaved } from './util.ts'
import { ColorMenu, KeysHelp, Legend, LookMenu, MeasurePanel, regionLine, RegionsLegend, SectionBar, ThicknessLegend, type Clip, type ScanColor } from './ViewerPanels.tsx'
import type { ScanRegion } from '../../shared/src/journal.ts'
import { createWorld, type Cast, type Click, type CompareMode, type World } from './world.ts'

export type { CompareMode }

export interface ViewSnapshot {
  n: number
  hasModel: boolean
  /** The snapshot has its bodies as STEP: the view draws them from the exact B-rep. */
  hasStep: boolean
  scanPose: { r: number[]; t: number[] } | null
  tolerance: number
}

/** A note's pin, in the scan file's own coordinates. */
export interface Marker {
  id: string
  point: [number, number, number]
  /** The scan's outward normal there, when known: a note on the far side is shown faded. */
  normal?: [number, number, number]
  radius: number
  status: 'draft' | 'pending' | 'read' | 'applied' | 'declined'
  /** Its number in the notes list, its priority and text, for the label on the scan. */
  n?: number
  priority?: string
  text?: string
}

const MARKER_COLOR: Record<Marker['status'], string> = { draft: '#ffffff', pending: '#e0a43a', read: '#5b8def', applied: '#2fb36b', declined: '#8b939c' }

export interface Shown {
  scan: boolean
  model: boolean
  deviation: boolean
  notes: boolean
  /** The scan coloured by its wall thickness instead of its deviation. */
  thickness: boolean
  /** The scan coloured by the regions it was read as (absent in a view saved before them). */
  regions?: boolean
}

/** What the deviation map of the shown snapshot says, for the side column. */
export interface ViewStats {
  hist: Histogram
  hotspots: Hotspot[]
  tolerance: number
}

// Clicks on a scan of a million triangles test a bounding-volume tree, not every triangle.
THREE.BufferGeometry.prototype.computeBoundsTree = computeBoundsTree
THREE.BufferGeometry.prototype.disposeBoundsTree = disposeBoundsTree
THREE.Mesh.prototype.raycast = acceleratedRaycast

/** Deviation maps and converted models kept per job, so going back along the timeline asks for nothing again. */
const DEVIATIONS_KEPT = 8
const MODELS_KEPT = 6
/** How long the timeline must rest on a snapshot before its model or map is asked for. */
const LOAD_DELAY_MS = 150

/** Faces meeting at more than this are an edge of the part; less, the facets of one curved face. */
const CREASE_DEG = 30
const ISO = new THREE.Vector3(1, -1.4, 0.9)
/** Standard views, as the direction the camera looks from; z is up. */
const VIEWS = [
  { key: 'top', dir: new THREE.Vector3(0, 0, 1), shortcut: '7' },
  { key: 'front', dir: new THREE.Vector3(0, -1, 0), shortcut: '1' },
  { key: 'right', dir: new THREE.Vector3(1, 0, 0), shortcut: '3' },
  { key: 'iso', dir: new THREE.Vector3(1, -1, 1), shortcut: '0' },
] as const
/** How near an edge, in screen pixels, a click picks the edge rather than the face under it. */
const EDGE_PICK_PX = 6
const PICK_COLOR = '#5bd0ff'
/** What the model tool would pick under the pointer, lit before the click. */
const HOVER_COLOR = '#ffe27a'

/** The model's faces and edges as its STEP gives them, for measuring: per triangle and per edge segment, which. */
interface Features {
  faceOf: Uint32Array
  edgeOf: Uint32Array
  faceGeo: (Geo | null)[]
  edgeGeo: (Geo | null)[]
}
interface MadeModel {
  faces: THREE.BufferGeometry
  lines: THREE.BufferGeometry
  cad: boolean
  features: Features | null
}

/** A pick of the model-measuring tool: what was picked, where, and what to light up. */
interface FeaturePick {
  geo: Geo
  at: Vec
  lit: { kind: 'face' | 'edge'; index: number } | null
  /** A point on the scan, drawn in its picture (the model's picks only in the model's). */
  onScan?: boolean
}

/** The measuring tool's modes: points and the model's faces and edges, an angle at three points, a probe. */
export type MeasureMode = 'measure' | 'angle' | 'probe'
type Tool = 'none' | MeasureMode

const poseMatrix = (p: ViewSnapshot['scanPose']) =>
  p ? new THREE.Matrix4().set(p.r[0], p.r[1], p.r[2], p.t[0], p.r[3], p.r[4], p.r[5], p.t[1], p.r[6], p.r[7], p.r[8], p.t[2], 0, 0, 0, 1) : new THREE.Matrix4()

/** The look last chosen, kept per viewer (it may be missing or blocked: then the default). */
const LOOK_KEY = 'eitri.look'
function savedLook(): Look {
  try {
    return { ...DEFAULT_LOOK, ...JSON.parse(localStorage.getItem(LOOK_KEY) ?? '{}') }
  } catch {
    return DEFAULT_LOOK
  }
}

/** Hotspots per deviation map: changing the colour range or the out-of-tolerance view must not search them again. */
const hotCache = new WeakMap<Float32Array, { tol: number; h: Promise<Hotspot[]> }>()

const reducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
const mm = (v: number) => v.toFixed(3)
const xyz = (p: Vec | THREE.Vector3) => (Array.isArray(p) ? p : p.toArray()).map(mm).join(', ')

/** One reading as the label on the view says it. */
function sayReading(r: Reading): string {
  switch (r.kind) {
    case 'diameter':
      return `Ø ${mm(r.value)} ${t.mm}`
    case 'radius':
      return `R ${mm(r.value)} ${t.mm}`
    case 'length':
      return `${t.tools.reading.length} ${mm(r.value)} ${t.mm}`
    case 'distance':
      return `${mm(r.value)} ${t.mm}`
    case 'angle':
      return `${r.deg.toFixed(2)}°`
    case 'delta':
      return `ΔX ${mm(r.d[0])} · ΔY ${mm(r.d[1])} · ΔZ ${mm(r.d[2])}`
    case 'point':
      return `(${xyz(r.p)})`
    case 'normal':
      return `${t.tools.reading.normal} (${r.n.map((v) => v.toFixed(3)).join(', ')})`
  }
}
/** The readings as lines: a distance with its axis steps reads as one, as the distance tool always said it. */
function sayReadings(rs: Reading[]): string[] {
  const d = rs.find((r) => r.kind === 'distance')
  const delta = rs.find((r) => r.kind === 'delta')
  if (d?.kind !== 'distance' || delta?.kind !== 'delta') return rs.map(sayReading)
  return [t.tools.distanceLabel(mm(d.value), mm(delta.d[0]), mm(delta.d[1]), mm(delta.d[2])), ...rs.filter((r) => r !== d && r !== delta).map(sayReading)]
}
const geoName = (g: Geo) => t.tools.geo[g.kind === 'circle' && !g.full ? 'arc' : g.kind]

// Memoised: the page redraws for the notes, the feed and the cards; the 3D view only when what it shows changes.
export const Viewer = memo(function Viewer({
  jobId,
  snapshot,
  hasRegions = false,
  onPick,
  markers,
  focus,
  onStats,
  caption,
  onNote,
  onContextNote,
  selectedNote = null,
  captureRef,
}: {
  jobId: string
  snapshot: ViewSnapshot | null
  /** The job's analysis left regions of the scan to show. */
  hasRegions?: boolean
  /** While set, a click (not a drag) on the scan picks a point, in scan coordinates. */
  onPick?: ((point: [number, number, number], normal: [number, number, number]) => void) | null
  markers: Marker[]
  /** A place to fly to, in scan coordinates; `seq` changes for each request. */
  focus: { point: [number, number, number]; seq: number } | null
  onStats: (s: ViewStats | null) => void
  /** A right click (not a drag) on the scan or the model: the place in scan coordinates and the click on the page. */
  onContextNote?: (point: [number, number, number], normal: [number, number, number], at: { x: number; y: number }) => void
  /** A note's label on the scan was clicked. */
  onNote?: (id: string) => void
  selectedNote?: string | null
  /** Written on a saved picture. */
  caption: string
  /** Set to a function giving the view as the person sees it, as a JPEG data URL (null: nothing shown yet). */
  captureRef?: { current: (() => string | null) | null }
}) {
  const host = useRef<HTMLDivElement>(null)
  const cubeHost = useRef<HTMLDivElement>(null)
  const overlay = useRef<HTMLDivElement>(null)
  const pick = useRef(onPick)
  pick.current = onPick
  const contextNote = useRef(onContextNote)
  contextNote.current = onContextNote
  const statsOut = useRef(onStats)
  statsOut.current = onStats
  const world = useRef<World | null>(null)
  const scan = useRef<THREE.Mesh | null>(null)
  // The model as its CAD edges over the scan, and as a solid when the scan is
  // hidden or see-through: a solid lying on the scan's surface z-fights with it.
  const model = useRef<THREE.Group | null>(null)
  const features = useRef<Features | null>(null)
  const grid = useRef<THREE.GridHelper | null>(null)
  const deviations = useRef(new Map<number, Float32Array>())
  const models = useRef(new Map<number, Promise<MadeModel>>())
  const [scanReady, setScanReady] = useState(0)
  const [modelReady, setModelReady] = useState(0)
  /** The model on show was drawn from its STEP (else from its mesh). */
  const [fromCad, setFromCad] = useState(false)

  const [shown, setShown] = useSaved<Shown>('eitri.view.shown', { scan: true, model: true, deviation: true, notes: true, thickness: false })
  // The scan is coloured by one map at a time, or none: the menu at the end of the layers chooses it.
  /** The scan's regions as Analyze left them, for the job they are of; `ids`, the region of each scan vertex, once the colouring was asked for. */
  const [regions, setRegions] = useState<{ job: string; list: ScanRegion[]; ids: Uint16Array | null; failed?: boolean } | null>(null)
  const jobRegions = regions?.job === jobId ? regions : null
  const regionsRef = useRef(jobRegions)
  regionsRef.current = jobRegions
  // A job made before regions were read, or not analysed yet, has none: the colouring is then not offered, and one saved as shown shows nothing.
  const color: ScanColor = shown.deviation ? 'deviation' : shown.thickness ? 'thickness' : shown.regions && jobRegions ? 'regions' : 'none'
  /** The map last shown, what the menu's button turns back on. */
  const [lastColor, setLastColor] = useSaved<Exclude<ScanColor, 'none'>>('eitri.view.lastColor', 'deviation')
  const setColor = (c: ScanColor) => {
    setShown({ ...shown, deviation: c === 'deviation', thickness: c === 'thickness', regions: c === 'regions' })
    if (c !== 'none') setLastColor(c)
  }
  const [minWall, setMinWall] = useSaved('eitri.view.minWall', 1)
  /** The scan's wall thickness once worked out, for the scan it was worked out on (`scanReady`). */
  const [thick, setThick] = useState<{ of: number; t: Float32Array | null } | null>(null)
  const thickNow = shown.thickness && thick?.of === scanReady ? thick.t : null
  const thickStats = useMemo(() => (thickNow ? thicknessStats(thickNow, minWall) : null), [thickNow, minWall])
  const [mode, setMode] = useSaved<CompareMode>('eitri.view.mode', 'overlay')
  const [split, setSplit] = useSaved('eitri.view.split', 0.5)
  /** Overlay: 0 shows the scan with the model's edges, 1 the model alone. The model fades in under the
   *  opaque scan, then the scan fades out over the opaque model: never both see-through, since two
   *  see-through bodies draw in an order that flips with the view. */
  const [blend, setBlend] = useSaved('eitri.view.blend', 0)
  const blending = mode === 'overlay' && shown.scan && shown.model && !!snapshot?.hasModel
  const scanOpacity = blending ? Math.min(1, 2 * (1 - blend)) : 1
  const modelOpacity = blending ? Math.min(1, 2 * blend) : 1
  const modelOpacityRef = useRef(modelOpacity)
  modelOpacityRef.current = modelOpacity
  const [outOnly, setOutOnly] = useSaved('eitri.view.outOnly', false)
  const [rangeSet, setRangeSet] = useState<number | null>(null)
  const [showGrid, setShowGrid] = useSaved('eitri.view.grid', true)
  const [showOrigin, setShowOrigin] = useSaved('eitri.view.origin', false)
  const [appearance, setAppearanceState] = useState<Look>(savedLook)
  const setAppearance = (l: Look) => {
    setAppearanceState(l)
    try {
      localStorage.setItem(LOOK_KEY, JSON.stringify(l))
    } catch {
      // Storage blocked: the look lasts this visit.
    }
  }
  const appearanceRef = useRef(appearance)
  appearanceRef.current = appearance
  /** Whether the view wants the model's faces (not when only its edges go over the scan). */
  const solidWanted = useRef(false)
  const [lookOpen, setLookOpen] = useState(false)
  const [clip, setClip] = useSaved<Clip>('eitri.view.section', { on: false, axis: 'z', at: 0.5, flip: false })
  const clipOn = useRef(false)
  clipOn.current = clip.on
  const [profileOpen, setProfileOpen] = useSaved('eitri.view.profile', false)
  const [profile, setProfile] = useState<Profile | null>(null)
  const [help, setHelp] = useState(false)
  const [hist, setHist] = useState<Histogram | null>(null)
  /** Read by the draw loop, which lives outside React. */
  const pass = useRef({ mode, split, both: false })
  pass.current = { mode, split, both: shown.scan && shown.model && Boolean(snapshot?.hasModel) }

  /** The scan's pose the camera was last framed on: an alignment moves the scan, and the view follows it once. */
  const framedPose = useRef<string | null>(null)
  const sceneRadius = useRef(50)
  const showGridRef = useRef(showGrid)
  showGridRef.current = showGrid

  /** The ground grid under the scan as it now lies. */
  const placeGrid = () => {
    const w = world.current
    const mesh = scan.current
    if (!w || !mesh?.geometry.boundingBox) return
    if (grid.current) {
      w.scene.remove(grid.current)
      grid.current.geometry.dispose()
    }
    const box = mesh.geometry.boundingBox.clone().applyMatrix4(mesh.matrix)
    const step = niceStep(sceneRadius.current / 4)
    const g = new THREE.GridHelper(step * 24, 24, 0x4a525c, 0x2a3038)
    g.rotateX(Math.PI / 2)
    const c = box.getCenter(new THREE.Vector3())
    g.position.set(Math.round(c.x / step) * step, Math.round(c.y / step) * step, box.min.z - sceneRadius.current * 0.01)
    const mat = g.material as THREE.Material
    mat.transparent = true
    mat.opacity = 0.55
    g.visible = showGridRef.current
    grid.current = g
    w.scene.add(g)
  }

  /** Looks at the scan from `dir` (the iso view by default), the whole part in view. */
  const frame = (dir = ISO, ms = 0) => {
    const w = world.current
    const mesh = scan.current
    if (!w || !mesh?.geometry.boundingSphere) return
    const { center, radius } = mesh.geometry.boundingSphere.clone().applyMatrix4(mesh.matrix)
    sceneRadius.current = radius
    const pos = center.clone().add(dir.clone().normalize().multiplyScalar(radius * 3.2))
    const cam = w.active()
    ;(cam === w.persp ? w.ortho : w.persp).position.copy(pos)
    for (const c of [w.persp, w.ortho]) c.far = radius * 100
    w.persp.near = radius / 100
    w.ortho.near = 0.01
    // The orthographic view keeps its size on screen at first; the glide brings its zoom to 1.
    const seen = w.ortho.top / w.ortho.zoom
    w.setOrthoHeight(radius * 1.15)
    w.ortho.zoom = cam === w.ortho ? w.ortho.top / seen : 1
    w.ortho.updateProjectionMatrix()
    w.persp.updateProjectionMatrix()
    placeGrid()
    w.glide(pos, center, ms, 1)
  }
  /** Turns the view to look from `dir`, keeping the distance and the point looked at. */
  const look = (dir: THREE.Vector3, ms = 0) => {
    const w = world.current
    if (!w) return
    const cam = w.active()
    const d = cam.position.distanceTo(w.controls.target)
    const v = dir.clone().normalize()
    w.glide(w.controls.target.clone().add(v.multiplyScalar(d)), w.controls.target.clone(), ms)
  }
  const lookRef = useRef(look)
  lookRef.current = look

  const [projection, setProjection] = useSaved<'perspective' | 'ortho'>('eitri.view.projection', 'perspective')
  const [tool, setTool] = useState<Tool>('none')
  const toolRef = useRef(tool)
  toolRef.current = tool
  /** The points picked by the distance and angle tools. */
  const [points, setPoints] = useState<THREE.Vector3[]>([])
  const [probe, setProbe] = useState<{ point: THREE.Vector3; d: number | null; on: 'scan' | 'model'; region?: ScanRegion | null } | null>(null)
  const [picks, setPicks] = useState<FeaturePick[]>([])
  const [hoverLit, setHoverLit] = useState<FeaturePick['lit']>(null)
  /** The distance or angle points were picked in the model's picture of two: their label goes there. */
  const [pointsOnModel, setPointsOnModel] = useState(false)
  const snapshotN = useRef<number | null>(null)
  snapshotN.current = snapshot?.n ?? null
  const [busy, setBusy] = useState<string | null>(null)
  /** The snapshots whose model and whose colours are on show now: while either is not the one picked, it is loading. */
  const [modelOf, setModelOf] = useState<number | null>(null)
  const [paintOf, setPaintOf] = useState<number | null>(null)

  /** A hit the section has not cut away. */
  const clipped = (h: THREE.Intersection) => !clipOn.current || world.current!.clipPlane.distanceToPoint(h.point) >= 0

  // The pointer over the model, with its tool on: the face or edge a click would pick lights up.
  const hover = useRef<(c: Cast | null) => void>(() => {})
  hover.current = (c) => {
    let lit: FeaturePick['lit'] = null
    const solid = model.current?.getObjectByName('solid') as THREE.Mesh | undefined
    if (c && toolRef.current === 'measure' && c.side !== 'scan' && solid && model.current?.visible) {
      c.ray.firstHitOnly = !clipOn.current
      lit = featureAt(c.ray, c.perPixel, solid)?.lit ?? null
    }
    setHoverLit((was) => (was?.kind === lit?.kind && was?.index === lit?.index ? was : lit))
  }

  // A click that did not move the view: a note's place, a point to measure, or a face or edge of the model.
  const click = useRef<(c: Click) => void>(() => {})
  click.current = ({ event: e, ray, side, perPixel }) => {
    const mesh = scan.current
    if (!mesh) return
    const menu = e.button === 2 ? contextNote.current : undefined
    if (e.button === 2 && !menu) return
    if (!menu && !pick.current && toolRef.current === 'none') return
    const solid = model.current?.getObjectByName('solid') as THREE.Mesh | undefined
    // Only the nearest hit is used, unless the section may have cut it away.
    ray.firstHitOnly = !clipOn.current
    // Measuring and right clicks: on what is shown there, scan or model.
    const targets: THREE.Mesh[] =
      side === 'scan' ? [mesh] : side === 'model' && solid ? [solid] : [mesh.visible ? mesh : null, solid?.visible || (solid && model.current?.visible && !mesh.visible) ? solid : null].filter((o): o is THREE.Mesh => Boolean(o))
    if (menu) {
      // The note is anchored in the scan's coordinates, whichever was clicked.
      const hit = ray.intersectObjects(targets, false).filter(clipped)[0]
      if (!hit?.face) return
      const q = mesh.worldToLocal(hit.point.clone())
      const n = hit.face.normal.clone().transformDirection(hit.object.matrixWorld).transformDirection(mesh.matrixWorld.clone().invert())
      menu([q.x, q.y, q.z], [n.x, n.y, n.z], { x: e.clientX, y: e.clientY })
      return
    }
    if (pick.current) {
      // A note is anchored on the scan, in its own coordinates.
      const hit = ray.intersectObject(mesh, false).filter(clipped)[0]
      if (!hit?.face) return
      const q = mesh.worldToLocal(hit.point.clone())
      pick.current([q.x, q.y, q.z], [hit.face.normal.x, hit.face.normal.y, hit.face.normal.z])
      return
    }
    // Measuring, in the model's frame.
    const hit = ray.intersectObjects(targets, false).filter(clipped)[0]
    if (!hit) return
    if (toolRef.current === 'measure') {
      // What was hit first: the model's own face or edge there, or a point on the scan.
      const at = hit.point.toArray() as Vec
      const f = hit.object === solid ? featureAt(ray, perPixel, solid) : { geo: { kind: 'point', p: at } as Geo, at, lit: null, onScan: true }
      if (f) setPicks((p) => (p.length >= 2 ? [f] : [...p, f]))
      return
    }
    setPointsOnModel(side === 'model')
    if (toolRef.current === 'angle') setPoints((m) => (m.length >= 3 ? [hit.point.clone()] : [...m, hit.point.clone()]))
    else {
      let d: number | null = null
      let region: ScanRegion | null | undefined
      if (hit.object === mesh && hit.face) {
        // The reading of the scan vertex nearest the click, where the map has been made.
        const local = mesh.worldToLocal(hit.point.clone())
        const pos = mesh.geometry.getAttribute('position')
        const nearest = [hit.face.a, hit.face.b, hit.face.c].reduce((best, i) => (new THREE.Vector3().fromBufferAttribute(pos, i).distanceTo(local) < new THREE.Vector3().fromBufferAttribute(pos, best).distanceTo(local) ? i : best))
        const map = snapshotN.current === null ? undefined : deviations.current.get(snapshotN.current)
        d = map && Number.isFinite(map[nearest]) ? map[nearest] : null
        // The region the place was read as, once the regions' map has been made; null: a place read as none.
        const read = regionsRef.current
        if (read?.ids) region = read.list.find((g) => g.id === read.ids![nearest]) ?? null
      }
      setProbe({ point: hit.point.clone(), d, on: hit.object === mesh ? 'scan' : 'model', region })
    }
  }

  /** The model's face or edge under a click: an edge when the click is within a few pixels of one in front. */
  const featureAt = (ray: THREE.Raycaster, perPixel: number, solid: THREE.Mesh): FeaturePick | null => {
    const faceHit = ray.intersectObject(solid, false).filter(clipped)[0]
    const edges = model.current?.getObjectByName('edges')
    const f = features.current
    ray.params.Line = { threshold: perPixel * EDGE_PICK_PX }
    const slack = perPixel * EDGE_PICK_PX * 2
    const edgeHit = edges && f ? ray.intersectObject(edges, false).filter((h) => clipped(h) && (!faceHit || h.distance <= faceHit.distance + slack))[0] : undefined
    if (edgeHit && f && edgeHit.index !== undefined) {
      const e = f.edgeOf[edgeHit.index / 2]
      const geo = f.edgeGeo[e]
      if (geo) return { geo, at: edgeHit.point.toArray() as Vec, lit: { kind: 'edge', index: e } }
    }
    if (!faceHit) return null
    const at = faceHit.point.toArray() as Vec
    const face = f && faceHit.faceIndex != null ? f.faceOf[faceHit.faceIndex] : undefined
    const geo = face !== undefined ? f!.faceGeo[face] : null
    // A face the tools do not read (a free-form surface), or a model from its mesh: the point clicked.
    return geo ? { geo, at, lit: { kind: 'face', index: face! } } : { geo: { kind: 'point', p: at }, at, lit: null }
  }

  // The world, once.
  useEffect(() => {
    const w = createWorld(host.current!, cubeHost.current!, {
      scan: () => scan.current,
      model: () => model.current,
      pass: () => pass.current,
      overlay: () => overlay.current,
      solid: (m, on) => applyLook(m, appearanceRef.current, on || solidWanted.current, modelOpacityRef.current),
      look: (dir) => lookRef.current(dir, 250),
      click: (c) => click.current(c),
      hover: (c) => hover.current(c),
    })
    world.current = w
    return () => {
      w.dispose()
      world.current = null
    }
  }, [])

  /** Takes the model off the view and frees it. */
  const dropModel = () => {
    if (!model.current) return
    world.current?.scene.remove(model.current)
    disposeTree(model.current)
    model.current = null
    features.current = null
  }

  // The scan, once per job, read off the main thread; the camera framed on it then, and never again.
  useEffect(() => {
    const w = world.current!
    // A new map per job: a deviation still arriving for the previous job lands in the old one.
    deviations.current = new Map()
    models.current = new Map()
    // The previous job's model must not stay over this job's scan until this one's arrives.
    dropModel()
    setModelOf(null)
    setModelReady((n) => n + 1)
    if (scan.current) {
      w.scene.remove(scan.current)
      disposeTree(scan.current)
      scan.current = null
      setScanReady((n) => n + 1)
    }
    setBusy(t.loading)
    return loadScan(
      `/api/jobs/${encodeURIComponent(jobId)}/scan.bin`,
      (g) => {
        // Grey until the map is painted: zeros would flash the scan black.
        const colors = new Float32Array(g.getAttribute('position').count * 3)
        for (let i = 0; i < colors.length; i += 3) GREY.toArray(colors, i)
        g.setAttribute('color', new THREE.BufferAttribute(colors, 3))
        // The scan stays a matte measurement surface: little of the studio room on it.
        const mesh = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, metalness: 0, side: THREE.DoubleSide, envMapIntensity: 0.25 }))
        mesh.matrixAutoUpdate = false
        scan.current = mesh
        w.scene.add(mesh)
        g.computeBoundingSphere()
        g.computeBoundingBox()
        framedPose.current = null
        frame()
        setBusy(null)
        setScanReady((n) => n + 1)
      },
      // Clicks before the tree came test every triangle; after, the tree.
      () => {},
      () => setBusy(null),
    )
  }, [jobId])

  // The snapshot's model.
  useEffect(() => {
    const w = world.current!
    let stopped = false
    if (!snapshot?.hasModel) {
      dropModel()
      setModelOf(null)
      setModelReady((n) => n + 1)
      return
    }
    const get = (file: string) =>
      fetch(`/api/jobs/${encodeURIComponent(jobId)}/snapshots/${snapshot.n}/${file}`).then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(String(r.status)))))
    /** From the STEP: faces meshed off the exact surfaces, edges off the B-rep's curves, each face and edge's geometry. */
    const fromStep = async (): Promise<MadeModel> => {
      const m = await meshStep(await get('model.step'))
      const faces = new THREE.BufferGeometry()
      faces.setAttribute('position', new THREE.BufferAttribute(m.positions, 3))
      faces.setAttribute('normal', new THREE.BufferAttribute(m.normals, 3))
      faces.setIndex(new THREE.BufferAttribute(m.indices, 1))
      const lines = new THREE.BufferGeometry()
      lines.setAttribute('position', new THREE.BufferAttribute(m.edges, 3))
      return { faces, lines, cad: true, features: { faceOf: m.faceOf, edgeOf: m.edgeOf, faceGeo: m.faceGeo, edgeGeo: m.edgeGeo } }
    }
    /** From the STL: smooth across a curved face's triangles, sharp where faces meet. */
    const fromStl = async (): Promise<MadeModel> => {
      const g = new STLLoader().parse(await get('model.stl'))
      const faces = toCreasedNormals(g, THREE.MathUtils.degToRad(CREASE_DEG))
      g.dispose()
      return { faces, lines: new THREE.EdgesGeometry(faces, CREASE_DEG), cad: false, features: null }
    }
    const kept = models.current
    const show = (made: Promise<MadeModel>) =>
      made
        .then(({ faces, lines, cad, features: f }) => {
          if (stopped) return
          dropModel()
          // Indirect, so a hit's triangle is the mesh's own and names its B-rep face.
          if (!faces.boundsTree) faces.computeBoundsTree({ indirect: true })
          model.current = modelGroup(faces, lines)
          features.current = f
          w.scene.add(model.current)
          setFromCad(cad)
          setModelOf(snapshot.n)
          setModelReady((n) => n + 1)
        })
        .catch(() => {
          // Neither its STEP nor its mesh could be read: nothing more is coming for it, and another snapshot's model must not stand in.
          if (stopped) return
          dropModel()
          setModelOf(snapshot.n)
          setModelReady((n) => n + 1)
        })
    const had = kept.get(snapshot.n)
    if (had) {
      show(had)
      return () => {
        stopped = true
      }
    }
    // Not made yet: started only once the timeline rests on it, so a drag across the snapshots fetches and meshes none of those passed.
    const timer = setTimeout(() => {
      const made = snapshot.hasStep ? fromStep().catch(fromStl) : fromStl()
      kept.set(snapshot.n, made)
      made.catch(() => kept.get(snapshot.n) === made && kept.delete(snapshot.n))
      // Dropping a kept model only forgets it: if it is on show, its own drop frees it.
      while (kept.size > MODELS_KEPT) kept.delete(kept.keys().next().value!)
      show(made)
    }, LOAD_DELAY_MS)
    return () => {
      stopped = true
      clearTimeout(timer)
    }
  }, [jobId, snapshot?.n, snapshot?.hasModel, snapshot?.hasStep])

  // Picks on another model mean nothing on this one.
  useEffect(() => setPicks([]), [jobId, snapshot?.n])
  // Points and the probe read another scan.
  useEffect(() => {
    setPoints([])
    setProbe(null)
  }, [jobId])

  // Visibility, pose, section and the see-through scan.
  useEffect(() => {
    const w = world.current!
    const mesh = scan.current
    const seeThrough = scanOpacity < 1
    if (model.current) {
      model.current.visible = shown.model
      solidWanted.current = !shown.scan || (blending && blend > 0)
      applyLook(model.current, appearance, solidWanted.current, modelOpacity)
    }
    if (grid.current) grid.current.visible = showGrid
    if (!mesh) return w.render()
    mesh.visible = shown.scan && scanOpacity > 0
    // After the model when both are see-through (its transparent style): the same order from every side.
    mesh.renderOrder = 1
    const mat = mesh.material as THREE.MeshStandardMaterial
    mat.transparent = seeThrough
    mat.opacity = seeThrough ? scanOpacity : 1
    mat.depthWrite = !seeThrough
    mesh.matrix.copy(poseMatrix(snapshot?.scanPose ?? null))
    const pose = JSON.stringify(snapshot?.scanPose ?? null)
    if (pose !== framedPose.current) {
      framedPose.current = pose
      // An alignment moved the scan: the view swings after it rather than jumping.
      frame(ISO, 350)
    }
    // The section keeps one side of a plane across the scan's box.
    const box = mesh.geometry.boundingBox!.clone().applyMatrix4(mesh.matrix)
    const i = { x: 0, y: 1, z: 2 }[clip.axis]
    const at = THREE.MathUtils.lerp(box.min.getComponent(i), box.max.getComponent(i), clip.at)
    const normal = new THREE.Vector3().setComponent(i, clip.flip ? 1 : -1)
    w.clipPlane.set(normal, clip.flip ? -at : at)
    const planes = clip.on ? [w.clipPlane] : []
    const mats: THREE.Material[] = [mat]
    model.current?.traverse((o) => (o as THREE.Mesh).material && mats.push((o as THREE.Mesh).material as THREE.Material))
    for (const m of mats) m.clippingPlanes = planes
    w.render()
  }, [snapshot, shown, mode, blend, blending, clip, showGrid, scanReady, modelReady, appearance])

  // The section's outline in its plane: the scan's and the model's, drawn over everything, and flat for the profile.
  useEffect(() => {
    const w = world.current!
    if (!clip.on) {
      setProfile(null)
      return w.render()
    }
    const drawn: THREE.LineSegments[] = []
    const i = { x: 0, y: 1, z: 2 }[clip.axis]
    // The profile's drawing axes: the two the plane holds, in order.
    const [u, v] = [0, 1, 2].filter((k) => k !== i)
    const flat: Profile = { scan: null, model: null, axes: [['X', 'Y', 'Z'][u], ['X', 'Y', 'Z'][v]], at: `${clip.axis.toUpperCase()} ${mm(-w.clipPlane.constant / w.clipPlane.normal.getComponent(i))}` }
    const outline = (on: THREE.Mesh | undefined, parent: THREE.Object3D | null, color: string): Float32Array | null => {
      if (!on || !parent) return null
      const g = on.geometry
      // The cut is made in the mesh's own frame, so the outline rides on its pose like the note pins.
      on.updateWorldMatrix(true, false)
      const plane = w.clipPlane.clone().applyMatrix4(on.matrixWorld.clone().invert())
      const segs = sectionSegments(g.getAttribute('position').array, g.getIndex()?.array ?? null, plane.normal.toArray(), plane.constant)
      if (!segs.length) return null
      const line = new THREE.LineSegments(new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(segs, 3)), new THREE.LineBasicMaterial({ color, depthTest: false }))
      line.renderOrder = 8
      parent.add(line)
      drawn.push(line)
      if (!profileOpen) return null
      // In the world's frame, the two drawing axes only.
      const m = on.matrixWorld
      const p = new THREE.Vector3()
      const out = new Float32Array((segs.length / 3) * 2)
      for (let k = 0, o = 0; k < segs.length; k += 3, o += 2) {
        p.set(segs[k], segs[k + 1], segs[k + 2]).applyMatrix4(m)
        out[o] = p.getComponent(u)
        out[o + 1] = p.getComponent(v)
      }
      return out
    }
    // Cut once a frame at most: a slider drag changes the plane faster than a large scan can be cut.
    const raf = requestAnimationFrame(() => {
      if (shown.scan) flat.scan = outline(scan.current ?? undefined, scan.current, '#5bd0ff')
      const solid = model.current?.getObjectByName('solid') as THREE.Mesh | undefined
      if (shown.model) flat.model = outline(solid, model.current, '#ff8a3d')
      setProfile(profileOpen ? flat : null)
      w.render()
    })
    // No render here: the next run (or the clip turned off) draws, so the outline does not blink while dragging.
    return () => {
      cancelAnimationFrame(raf)
      for (const l of drawn) {
        l.removeFromParent()
        disposeTree(l)
      }
    }
  }, [clip, snapshot?.scanPose, shown.scan, shown.model, scanReady, modelReady, profileOpen])

  // Colours: the deviation map.
  const tol = snapshot?.tolerance ?? 0.1
  const autoRange = Math.max(0.01, tol)
  const range = rangeSet ?? autoRange
  useEffect(() => {
    const w = world.current!
    const mesh = scan.current
    if (!mesh) return
    const colors = mesh.geometry.getAttribute('color') as THREE.BufferAttribute
    const paint = (d: Float32Array | null, h: Histogram | null) => {
      const c = new THREE.Color()
      if (color === 'regions') {
        // Still grey while the map is on its way, and if it is of another scan than the one drawn.
        const ids = jobRegions?.ids?.length === colors.count ? jobRegions.ids : null
        const byId = new Map(jobRegions?.list.map((g) => [g.id, g]))
        for (let i = 0; i < colors.count; i++) regionColor(ids ? byId.get(ids[i]) : undefined, c).toArray(colors.array, i * 3)
        setHist(null)
      } else if (shown.thickness) {
        const tk = thick?.of === scanReady ? thick.t : null
        for (let i = 0; i < colors.count; i++) (tk && thickStats ? thicknessColor(tk[i], minWall, thickStats.top, c) : GREY).toArray(colors.array, i * 3)
        setHist(null)
      } else if (!d) {
        for (let i = 0; i < colors.count; i++) GREY.toArray(colors.array, i * 3)
        setHist(null)
      } else {
        for (let i = 0; i < colors.count; i++) (outOnly && Math.abs(d[i]) <= tol ? c.copy(QUIET) : deviationColor(d[i], range, c)).toArray(colors.array, i * 3)
        setHist(h ?? histogram(d, range, tol))
      }
      colors.needsUpdate = true
      w.render()
    }
    /** The worst places, searched where the scan's points are kept, once per map and tolerance. */
    const hot = (d: Float32Array) => {
      const had = hotCache.get(d)
      if (had?.tol === tol) return had.h
      const h = findHotspots(d, tol, sceneRadius.current / 6)
      hotCache.set(d, { tol, h })
      // Asked of another scan's points: not an answer to keep.
      h.catch(() => hotCache.get(d)?.h === h && hotCache.delete(d))
      return h
    }
    if (!snapshot?.hasModel) {
      statsOut.current(null)
      setPaintOf(snapshot?.n ?? null)
      return paint(null, null)
    }
    const cache = deviations.current
    const get = (n: number) => {
      const cached = cache.get(n)
      if (cached) return Promise.resolve(cached)
      return fetch(`/api/jobs/${encodeURIComponent(jobId)}/snapshots/${n}/deviation.bin`)
        .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(String(r.status)))))
        .then((buf) => {
          const d = new Float32Array(buf)
          if (d.length !== colors.count) throw new Error('deviation does not match the scan')
          cache.set(n, d)
          for (const k of cache.keys()) if (cache.size > DEVIATIONS_KEPT && k !== snapshot.n) cache.delete(k)
          return d
        })
    }
    let stopped = false
    const load = () => get(snapshot.n)
      .then((d) => {
        if (stopped) return
        const h = histogram(d, range, tol)
        paint(shown.deviation ? d : null, h)
        setPaintOf(snapshot.n)
        hot(d)
          .catch((): Hotspot[] => [])
          .then((spots) => !stopped && statsOut.current({ hist: h, hotspots: spots, tolerance: tol }))
      })
      .catch(() => {
        if (stopped) return
        statsOut.current(null)
        paint(null, null)
        setPaintOf(snapshot.n)
      })
    // A map still to download waits for the timeline to rest (see the model); one held repaints at once.
    const timer = cache.has(snapshot.n) ? (load(), undefined) : setTimeout(load, LOAD_DELAY_MS)
    return () => {
      stopped = true
      clearTimeout(timer)
    }
  }, [jobId, snapshot?.n, snapshot?.hasModel, shown.deviation, shown.thickness, color, jobRegions, thick, thickStats, minWall, outOnly, range, tol, scanReady])

  // The regions of the job: the list as soon as its analysis says it left one (a job made before regions is never
  // asked), the region of each vertex the first time the colouring is chosen.
  useEffect(() => {
    if (!hasRegions || jobRegions) return
    let stopped = false
    fetch(`/api/jobs/${encodeURIComponent(jobId)}/regions.json`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((list: ScanRegion[]) => !stopped && setRegions({ job: jobId, list, ids: null }))
      .catch(() => {})
    return () => {
      stopped = true
    }
  }, [jobId, hasRegions, jobRegions])
  useEffect(() => {
    if (color !== 'regions' || !jobRegions || jobRegions.ids || jobRegions.failed) return
    let stopped = false
    const got = (ids: Uint16Array | null) => !stopped && setRegions((cur) => (cur?.job === jobId ? { ...cur, ids, failed: !ids } : cur))
    fetch(`/api/jobs/${encodeURIComponent(jobId)}/regions.bin`)
      .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(String(r.status)))))
      .then((buf) => got(new Uint16Array(buf)))
      .catch(() => got(null))
    return () => {
      stopped = true
    }
  }, [color, jobId, jobRegions])

  // The wall thickness, worked out once per scan, the first time it is asked for.
  useEffect(() => {
    const n = scan.current?.geometry.getAttribute('position').count
    if (!shown.thickness || !n || thick?.of === scanReady) return
    // Kept even if the effect was cleaned up meanwhile (the map hidden): `of` sets it aside once the scan changes,
    // and a late answer never replaces one for a newer scan.
    const done = () => setBusy((b) => (b === t.thickness.computing ? null : b))
    setBusy(t.thickness.computing)
    findThickness(n)
      .then((tk) => setThick((cur) => (cur && cur.of > scanReady ? cur : { of: scanReady, t: tk })))
      .catch(() => setThick((cur) => (cur && cur.of >= scanReady ? cur : { of: scanReady, t: null })))
      .finally(done)
    return done
  }, [shown.thickness, scanReady, thick])

  useEffect(() => world.current?.project(projection), [projection])

  /** What the model-measuring tool reads: one pick on its own, two together. */
  const measured: Measured | null = picks.length === 1 ? readOne(picks[0].geo) : picks.length === 2 ? relate(picks[0].geo, picks[1].geo) : null

  // Measurements: points, the lines between them, the model's picked faces and edges, drawn over everything.
  useEffect(() => {
    const w = world.current!
    const group = new THREE.Group()
    // The model's picks belong to its picture alone, when scan and model are shown apart.
    const own = new THREE.Group()
    own.userData.modelOnly = true
    const size = sceneRadius.current / 120
    const dot = (p: THREE.Vector3, color: string, to = group) => {
      const m = new THREE.Mesh(new THREE.SphereGeometry(size, 12, 8), new THREE.MeshBasicMaterial({ color, depthTest: false }))
      m.position.copy(p)
      m.renderOrder = 10
      to.add(m)
    }
    const line = (pts: THREE.Vector3[], color = '#ffffff', to = group) => {
      const l = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color, depthTest: false }))
      l.renderOrder = 10
      to.add(l)
    }
    points.forEach((p) => dot(p, '#ffffff'))
    if (points.length >= 2) line(points)
    if (probe) dot(probe.point, PICK_COLOR)
    const f = features.current
    const solid = model.current?.getObjectByName('solid') as THREE.Mesh | undefined
    const edges = model.current?.getObjectByName('edges') as THREE.LineSegments | undefined
    for (const p of picks) {
      if (p.lit?.kind === 'face' && f && solid) own.add(litFace(solid.geometry, f.faceOf, p.lit.index, PICK_COLOR))
      else if (p.lit?.kind === 'edge' && f && edges) own.add(thickEdge(edges.geometry, f.edgeOf, p.lit.index, PICK_COLOR))
      else dot(new THREE.Vector3(...p.at), PICK_COLOR, p.onScan ? group : own)
    }
    if (measured?.from && measured.to) {
      // Between a scan point and anything, the dimension is drawn in both pictures.
      const on = picks.some((p) => p.onScan) ? group : own
      const [a, b] = [new THREE.Vector3(...measured.from), new THREE.Vector3(...measured.to)]
      line([a, b], PICK_COLOR, on)
      dot(a, PICK_COLOR, on)
      dot(b, PICK_COLOR, on)
    }
    w.scene.add(group, own)
    w.render()
    return () => {
      w.scene.remove(group, own)
      disposeTree(group)
      disposeTree(own)
      w.render()
    }
  }, [points, probe, picks, modelReady])

  // The face or edge under the pointer, lit fainter than a pick.
  useEffect(() => {
    const w = world.current!
    const f = features.current
    if (!hoverLit || !f) return
    const own = new THREE.Group()
    own.userData.modelOnly = true
    const solid = model.current?.getObjectByName('solid') as THREE.Mesh | undefined
    const edges = model.current?.getObjectByName('edges') as THREE.LineSegments | undefined
    if (hoverLit.kind === 'face' && solid) {
      const m = litFace(solid.geometry, f.faceOf, hoverLit.index, HOVER_COLOR)
      ;(m.material as THREE.MeshBasicMaterial).opacity = 0.25
      own.add(m)
    } else if (hoverLit.kind === 'edge' && edges) own.add(thickEdge(edges.geometry, f.edgeOf, hoverLit.index, HOVER_COLOR))
    w.scene.add(own)
    w.render()
    return () => {
      w.scene.remove(own)
      disposeTree(own)
      w.render()
    }
  }, [hoverLit, modelReady])
  // Another tool, or another model: nothing is under the pointer any more.
  useEffect(() => setHoverLit(null), [tool, modelReady])

  // Note pins ride on the scan mesh, so its pose moves them with it.
  const pinKey = markers.map((m) => `${m.point}|${m.radius}|${m.status}`).join(';')
  const markersRef = useRef(markers)
  markersRef.current = markers
  useEffect(() => {
    const markers = markersRef.current
    const w = world.current!
    const mesh = scan.current
    if (!mesh) return
    const group = pinsGroup(markers.map((m) => ({ point: m.point, radius: m.radius, color: MARKER_COLOR[m.status] })))
    group.visible = shown.notes
    mesh.add(group)
    w.render()
    return () => {
      mesh.remove(group)
      disposeTree(group)
      w.render()
    }
  }, [pinKey, scanReady, shown.notes])

  useEffect(() => {
    const w = world.current!
    applyLighting(w.scene, w.lights.hemi, w.lights.key, appearance.lighting)
    w.render()
  }, [appearance.lighting])

  // The model's origin: X, Y, Z as arrows with their letters, and the three origin planes faintly, sized to the part.
  useEffect(() => {
    const w = world.current!
    if (!showOrigin) return
    const group = originGroup(sceneRadius.current * 0.6)
    w.scene.add(group)
    w.render()
    return () => {
      w.scene.remove(group)
      disposeTree(group)
      w.render()
    }
  }, [showOrigin, scanReady])

  // Fly to a place: the point looked at moves there, the camera comes closer.
  useEffect(() => {
    const w = world.current
    const mesh = scan.current
    if (!focus || !w || !mesh) return
    const cam = w.active()
    const to = new THREE.Vector3(...focus.point).applyMatrix4(mesh.matrix)
    const fromTarget = w.controls.target.clone()
    const dir = cam.position.clone().sub(fromTarget).normalize()
    const fromDist = cam.position.distanceTo(fromTarget)
    const toDist = Math.min(fromDist, sceneRadius.current * 1.4)
    const step = (k: number) => {
      const e = 1 - (1 - k) ** 3
      w.controls.target.lerpVectors(fromTarget, to, e)
      cam.position.copy(w.controls.target).add(dir.clone().multiplyScalar(THREE.MathUtils.lerp(fromDist, toDist, e)))
      w.controls.update()
      w.render()
    }
    if (reducedMotion()) return step(1)
    const start = performance.now()
    let raf = 0
    const tick = (now: number) => {
      const k = Math.min(1, (now - start) / 450)
      step(k)
      if (k < 1) raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [focus])

  // The two-picture modes, the curtain and the note labels are placed by the render loop: redraw on change.
  useEffect(() => world.current?.render(), [mode, split, shown, markers])

  /** The view with its legend and a caption, as a canvas. */
  const picture = (): HTMLCanvasElement | null => {
    const w = world.current
    if (!w) return null
    w.drawNow()
    const src = w.canvas
    const out = document.createElement('canvas')
    out.width = src.width
    out.height = src.height
    const g = out.getContext('2d')!
    g.drawImage(src, 0, 0)
    const k = window.devicePixelRatio || 1
    g.font = `${13 * k}px system-ui, sans-serif`
    g.fillStyle = 'rgba(10,12,14,0.75)'
    g.fillRect(0, 0, out.width, 28 * k)
    g.fillStyle = '#e4e6e8'
    g.fillText(caption, 12 * k, 19 * k)
    if (shown.deviation && snapshot?.hasModel) {
      const [bw, bh, x, y] = [220 * k, 12 * k, out.width - 240 * k, out.height - 36 * k]
      const grad = g.createLinearGradient(x, 0, x + bw, 0)
      for (const [s, c] of [[0, '#2f6fdb'], [0.5, '#2fb36b'], [1, '#e0473a']]) grad.addColorStop(s as number, c as string)
      g.fillStyle = 'rgba(10,12,14,0.75)'
      g.fillRect(x - 10 * k, y - 22 * k, bw + 20 * k, 46 * k)
      g.fillStyle = grad
      g.fillRect(x, y, bw, bh)
      g.fillStyle = '#e4e6e8'
      g.fillText(t.legend(range.toFixed(2)), x, y - 8 * k)
    }
    return out
  }
  const savePicture = () => {
    const out = picture()
    if (!out) return
    const a = document.createElement('a')
    a.href = out.toDataURL('image/png')
    a.download = `${jobId}-snapshot-${snapshot?.n ?? 0}.png`
    a.click()
  }

  if (captureRef)
    captureRef.current = () => {
      const src = picture()
      if (!src) return null
      // Held to 1600 px and JPEG: the agent reads no finer, and the request stays well under the server's limit.
      const k = Math.min(1, 1600 / Math.max(src.width, src.height))
      const out = document.createElement('canvas')
      out.width = Math.round(src.width * k)
      out.height = Math.round(src.height * k)
      out.getContext('2d')!.drawImage(src, 0, 0, out.width, out.height)
      return out.toDataURL('image/jpeg', 0.85)
    }

  const clearMeasures = () => {
    setPoints([])
    setProbe(null)
    setPicks([])
  }
  /** The mode the measuring button opens on: the last one used. */
  const [measureMode, setMeasureMode] = useSaved<MeasureMode>('eitri.view.measureMode', 'measure')
  const choose = (next: Tool) => {
    setTool(tool === next ? 'none' : next)
    if (next !== 'none') setMeasureMode(next)
    clearMeasures()
  }
  const toggleProfile = () => {
    if (!clip.on) setClip({ ...clip, on: true })
    setProfileOpen(!profileOpen || !clip.on)
  }
  const keys = useRef<(e: KeyboardEvent) => void>(() => {})
  keys.current = (e) => {
    if (typing(e) || !host.current?.offsetParent) return
    const view = VIEWS.find((v) => v.shortcut === e.key)
    if (view) return look(view.dir)
    const act: Record<string, () => void> = {
      f: () => frame(),
      o: () => setProjection(projection === 'ortho' ? 'perspective' : 'ortho'),
      d: () => choose(tool === 'none' ? measureMode : 'none'),
      r: () => choose('angle'),
      p: () => choose('probe'),
      c: () => setClip({ ...clip, on: !clip.on }),
      z: toggleProfile,
      g: () => setShowGrid(!showGrid),
      a: () => setShowOrigin(!showOrigin),
      k: () => setLookOpen(!lookOpen),
      w: () => setAppearance({ ...appearance, style: STYLES[(STYLES.indexOf(appearance.style) + 1) % STYLES.length] }),
      s: () => setShown({ ...shown, scan: !shown.scan }),
      m: () => setShown({ ...shown, model: !shown.model }),
      n: () => setShown({ ...shown, notes: !shown.notes }),
      e: () => setColor(color === 'deviation' ? 'none' : 'deviation'),
      t: () => setColor(color === 'thickness' ? 'none' : 'thickness'),
      u: () => jobRegions && setColor(color === 'regions' ? 'none' : 'regions'),
      h: () => setOutOnly(!outOnly),
      v: () => setMode(mode === 'overlay' ? 'curtain' : mode === 'curtain' ? 'side' : 'overlay'),
      i: savePicture,
      '?': () => setHelp(!help),
      Escape: () => {
        setTool('none')
        clearMeasures()
        setHelp(false)
        setLookOpen(false)
      },
    }
    const f = act[e.key.length === 1 ? e.key.toLowerCase() : e.key] ?? act[e.key]
    if (f) {
      e.preventDefault()
      f()
    }
  }
  useEffect(() => {
    const on = (e: KeyboardEvent) => keys.current(e)
    window.addEventListener('keydown', on)
    return () => window.removeEventListener('keydown', on)
  }, [])

  // Dragging the curtain.
  const stage = useRef<HTMLDivElement>(null)
  const dragCurtain = (e: ReactPointerEvent) => {
    e.preventDefault()
    const r = stage.current!.getBoundingClientRect()
    const move = (ev: PointerEvent) => setSplit(Math.max(0.05, Math.min(0.95, (ev.clientX - r.left) / r.width)))
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  const labels: { key: string; at: THREE.Vector3; text: string; onModel?: boolean }[] = []
  const angle = tool === 'angle' && points.length === 3 ? angleAt(...(points.map((p) => p.toArray()) as [Vec, Vec, Vec])) : null
  if (angle !== null) labels.push({ key: 'angle', at: points[1], text: `${angle.toFixed(2)}°`, onModel: pointsOnModel })
  if (probe) {
    const p = probe.point
    labels.push({ key: 'probe', at: p, text: t.tools.probeLabel(xyz(p), probe.d === null ? null : `${probe.d >= 0 ? '+' : ''}${mm(probe.d)}`, probe.on), onModel: probe.on === 'model' })
  }
  if (measured) {
    const names = picks.map((p) => geoName(p.geo)).join(' · ')
    const at = measured.from && measured.to ? new THREE.Vector3(...measured.from).lerp(new THREE.Vector3(...measured.to), 0.5) : new THREE.Vector3(...picks[picks.length - 1].at)
    labels.push({ key: 'feature', at, text: `${names}: ${sayReadings(measured.readings).join('  ')}`, onModel: !picks.some((p) => p.onScan) })
  }
  const toolHint: Record<MeasureMode, string> = {
    measure: picks.length === 1 ? t.tools.featureSecond : fromCad ? t.tools.featureFirst : t.tools.featureNoCad,
    angle: t.tools.anglePoint(points.length === 3 ? 1 : points.length + 1),
    probe: t.tools.probeHint,
  }
  /** What the measuring panel lists: what was picked, and each reading on its own line. */
  const readout: { names: string; lines: string[] } | null =
    tool === 'measure' && measured
      ? { names: picks.map((p) => geoName(p.geo)).join(' · '), lines: sayReadings(measured.readings) }
      : angle !== null
        ? { names: t.tools.name.angle, lines: [`${angle.toFixed(2)}°`] }
        : tool === 'probe' && probe
          ? { names: t.tools.name.probe, lines: [`(${xyz(probe.point)})`, ...(probe.d === null ? [] : [`${t.tools.reading.deviation} ${probe.d >= 0 ? '+' : ''}${mm(probe.d)} ${t.mm}`]), ...(color !== 'regions' || probe.region === undefined ? [] : [probe.region ? regionLine(probe.region) : t.regions.none])] }
          : null
  const two = mode !== 'overlay' && shown.scan && shown.model && snapshot?.hasModel
  return (
    <div ref={stage} className={`viewer${onPick || tool !== 'none' ? ' picking' : ''}${hoverLit ? ' hover-pick' : ''}`}>
      <div ref={host} className="viewer-canvas" />
      <div ref={cubeHost} className="view-cube" title={t.cubeHint} />
      <div ref={overlay} className="viewer-labels">
        {labels.map((l) => (
          // In side by side, a measure on the model is labelled in the model's half.
          <div key={l.key} className="measure-label" data-x={l.at.x} data-y={l.at.y} data-z={l.at.z} {...(l.onModel && two && mode === 'side' ? { 'data-half': '1' } : {})}>
            {l.text}
          </div>
        ))}
        {shown.notes &&
          shown.scan &&
          (two && mode === 'side' ? [false, true] : [false]).flatMap((onModel) =>
            markers
              .filter((m) => m.text !== undefined)
              .map((m) => (
                <button
                  key={onModel ? `${m.id}@model` : m.id}
                  {...(onModel ? { 'data-half': '1' } : {})}
                  className={`note-label note-${m.status}${m.id === selectedNote ? ' selected' : ''}`}
                  data-local="1"
                  data-x={m.point[0]}
                  data-y={m.point[1]}
                  data-z={m.point[2]}
                  {...(m.normal ? { 'data-nx': m.normal[0], 'data-ny': m.normal[1], 'data-nz': m.normal[2] } : {})}
                  onClick={() => onNote?.(m.id)}
                  title={m.status === 'draft' ? t.removePlace : m.text}
                >
                  {m.n !== undefined && <b>#{m.n}</b>}
                  {m.priority && <em>{m.priority}</em>}
                  {m.text ? <span>{m.text.length > 60 ? `${m.text.slice(0, 60)}…` : m.text}</span> : m.status === 'draft' ? <span>{t.draftNote}</span> : null}
                </button>
              )),
          )}
      </div>

      {/* What is shown, and how scan and model are compared. */}
      <div className="viewer-display">
        <div className="seg" role="group" aria-label={t.display.layers}>
          {(['scan', 'model', 'notes'] as const).map((k) => (
            <button key={k} className={shown[k] ? 'on' : ''} aria-pressed={shown[k]} onClick={() => setShown({ ...shown, [k]: !shown[k] })} title={`${t.show[k]} (${t.keys.layer[k]})`}>
              <span className={`swatch swatch-${k}`} />
              {t.show[k]}
            </button>
          ))}
          <ColorMenu color={color} last={lastColor} set={setColor} regions={Boolean(jobRegions)} />
        </div>
        <div className="seg" role="group" aria-label={t.display.compare}>
          {(['overlay', 'curtain', 'side'] as const).map((m) => (
            <button key={m} className={mode === m ? 'on' : ''} aria-pressed={mode === m} onClick={() => setMode(m)} title={t.display.modeHint[m]}>
              {t.display.mode[m]}
            </button>
          ))}
        </div>
        {blending && (
          <label className="opacity" title={t.display.blendHint}>
            {t.display.blendScan}
            <input type="range" min={0} max={1} step={0.05} value={blend} onChange={(e) => setBlend(Number(e.target.value))} aria-label={t.display.blendHint} />
            {t.display.blendModel}
          </label>
        )}
      </div>

      {two && mode === 'curtain' && (
        <div
          className="curtain"
          style={{ left: `${split * 100}%` }}
          onPointerDown={dragCurtain}
          role="separator"
          aria-orientation="vertical"
          aria-valuenow={Math.round(split * 100)}
          aria-valuemin={5}
          aria-valuemax={95}
          aria-label={t.display.curtainHint}
          tabIndex={0}
          onKeyDown={(e) => {
            const step = e.key === 'ArrowLeft' ? -0.05 : e.key === 'ArrowRight' ? 0.05 : 0
            if (!step) return
            // The arrows are the timeline's too: here they move the curtain only.
            e.preventDefault()
            e.stopPropagation()
            setSplit(Math.max(0.05, Math.min(0.95, split + step)))
          }}
          title={t.display.curtainHint}
        >
          <span className="curtain-grip" />
          <span className="curtain-tag left">{t.show.scan}</span>
          <span className="curtain-tag right">{t.show.model}</span>
        </div>
      )}
      {two && mode === 'side' && (
        <>
          <div className="side-divider" />
          <span className="side-tag" style={{ left: 12 }}>
            {t.show.scan}
          </span>
          <span className="side-tag" style={{ left: 'calc(50% + 12px)' }}>
            {t.show.model}
          </span>
        </>
      )}

      {busy && <div className="viewer-busy">{busy}</div>}
      {!busy && snapshot?.hasModel && (modelOf !== snapshot.n || paintOf !== snapshot.n) && (
        // Scrubbed to a snapshot not drawn yet: say so, and which one is still on show.
        <div className="viewer-busy loading-snap" role="status">
          <span className="spinner" aria-hidden="true" />
          {t.snapLoading(snapshot.n, modelOf !== snapshot.n ? (snapshot.hasStep ? 'step' : 'mesh') : 'map', modelOf)}
        </div>
      )}
      <div className="viewer-tools">
        <button className="icon-btn" onClick={() => frame()} title={`${t.fitView} (F)`} aria-label={t.fitView}>
          <Icon name="frame" />
        </button>
        <button className={`icon-btn${projection === 'ortho' ? ' active' : ''}`} onClick={() => setProjection(projection === 'ortho' ? 'perspective' : 'ortho')} title={`${t.tools.projectionHint} (O)`} aria-label={t.tools.projectionHint}>
          <Icon name={projection === 'ortho' ? 'ortho' : 'persp'} />
        </button>
        <span className="sep" />
        <button className={`icon-btn${tool !== 'none' ? ' active' : ''}`} onClick={() => choose(tool === 'none' ? measureMode : 'none')} title={`${t.tools.measureTitle} (D)`} aria-label={t.tools.measureTitle} aria-pressed={tool !== 'none'}>
          <Icon name="ruler" />
        </button>
        <button className={`icon-btn${clip.on ? ' active' : ''}`} onClick={() => setClip({ ...clip, on: !clip.on })} title={`${t.tools.sectionHint} (C)`} aria-label={t.tools.section}>
          <Icon name="section" />
        </button>
        {(points.length > 0 || probe || picks.length > 0) && (
          <button className="icon-btn" onClick={clearMeasures} title={`${t.tools.clear} (${t.keys.esc})`} aria-label={t.tools.clear}>
            <Icon name="close" />
          </button>
        )}
        <span className="sep" />
        <LookMenu look={appearance} set={setAppearance} open={lookOpen} setOpen={setLookOpen} />
        <span className="sep" />
        <button className={`icon-btn${showOrigin ? ' active' : ''}`} onClick={() => setShowOrigin(!showOrigin)} title={`${t.tools.origin} (A)`} aria-label={t.tools.origin} aria-pressed={showOrigin}>
          <Icon name="origin" />
        </button>
        <button className={`icon-btn${showGrid ? ' active' : ''}`} onClick={() => setShowGrid(!showGrid)} title={`${t.tools.grid} (G)`} aria-label={t.tools.grid}>
          <Icon name="grid" />
        </button>
        <button className="icon-btn" onClick={savePicture} title={`${t.tools.picture} (I)`} aria-label={t.tools.picture}>
          <Icon name="camera" />
        </button>
        <button className={`icon-btn${help ? ' active' : ''}`} onClick={() => setHelp(!help)} title={`${t.keys.title} (?)`} aria-label={t.keys.title}>
          <Icon name="keyboard" />
        </button>
      </div>

      {/* The right-hand panels, stacked: the section, the measuring tool, the profile. */}
      <div className="viewer-right">
        {clip.on && <SectionBar clip={clip} set={setClip} profile={profileOpen} setProfile={setProfileOpen} />}
        {tool !== 'none' && !onPick && <MeasurePanel mode={tool} choose={choose} hint={toolHint[tool]} readout={readout} clear={clearMeasures} close={() => choose('none')} />}
        {clip.on && profileOpen && profile && <SectionProfile profile={profile} onClose={() => setProfileOpen(false)} />}
      </div>
      {help && <KeysHelp />}

      {onPick && <div className="viewer-hint tool-hint">{t.pickHint}</div>}
      {snapshot && !snapshot.hasModel && <div className="viewer-hint">{t.noModel}</div>}
      {snapshot?.hasModel && shown.model && (
        <div className={`model-source${fromCad ? ' cad' : ''}${modelOf !== snapshot.n ? ' stale' : ''}`} title={fromCad ? t.cad.fromStepHint : t.cad.fromMeshHint}>
          {modelOf !== null && `#${modelOf} · `}
          {fromCad ? t.cad.fromStep : t.cad.fromMesh}
        </div>
      )}
      {color === 'regions' && jobRegions && <RegionsLegend regions={jobRegions.list} failed={jobRegions.failed} />}
      {shown.thickness && <ThicknessLegend stats={thickStats} failed={thick?.of === scanReady && !thick.t} minWall={minWall} setMinWall={setMinWall} />}
      {shown.deviation && snapshot?.hasModel && (
        <Legend hist={hist} outOnly={outOnly} setOutOnly={setOutOnly} tol={tol} range={range} rangeSet={rangeSet !== null} setRange={setRangeSet} />
      )}
    </div>
  )
})
