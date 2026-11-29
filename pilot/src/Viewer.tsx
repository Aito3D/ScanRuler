// SPDX-License-Identifier: AGPL-3.0-only
// The 3D view: the scan (grey, or coloured by its deviation from the model),
// and the selected snapshot's model, shown over each other, either side of a
// curtain, or side by side. Its camera is the person's own: loading a new
// snapshot never moves it. Renders only when something changed.
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js'
import { toCreasedNormals } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { acceleratedRaycast, computeBoundsTree, disposeBoundsTree } from 'three-mesh-bvh'
import { change, histogram, hotspots, type Histogram, type Hotspot } from './deviation.ts'
import { Icon } from './icons.tsx'
import { t } from './locale.ts'
import { applyLighting, applyLook, COLORS, DEFAULT_LOOK, LIGHTINGS, makeEnvironment, MATERIALS, STYLES, type ColorPreset, type Look } from './look.ts'
import { changeColor, deviationColor, disposeTree, GREY, meshStep, niceStep, QUIET } from './scene.ts'
import { sectionSegments } from './section.ts'
import { typing, useSaved } from './util.ts'
import { createViewCube } from './ViewCube.ts'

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
}

export type CompareMode = 'overlay' | 'curtain' | 'side'
type Axis = 'x' | 'y' | 'z'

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

const FOV = 40
/** Faces meeting at more than this are an edge of the part; less, the facets of one curved face. */
const CREASE_DEG = 30
const ISO = new THREE.Vector3(1, -1.4, 0.9)
/** Standard views, as the direction the camera looks from; z is up. Straight down
 *  is a hair off the axis: the orbit controls cannot turn about a pole. */
const VIEWS = [
  { key: 'top', dir: new THREE.Vector3(0, -1e-4, 1), shortcut: '7' },
  { key: 'front', dir: new THREE.Vector3(0, -1, 0), shortcut: '1' },
  { key: 'right', dir: new THREE.Vector3(1, 0, 0), shortcut: '3' },
  { key: 'iso', dir: new THREE.Vector3(1, -1, 1), shortcut: '0' },
] as const

interface World {
  render: () => void
  /** Draws now, in this task, so the canvas can be read. */
  drawNow: () => void
  canvas: HTMLCanvasElement
  scene: THREE.Scene
  persp: THREE.PerspectiveCamera
  ortho: THREE.OrthographicCamera
  active: () => THREE.PerspectiveCamera | THREE.OrthographicCamera
  controls: OrbitControls
  project: (mode: 'perspective' | 'ortho') => void
  setOrthoHeight: (h: number) => void
  clipPlane: THREE.Plane
  lights: { hemi: THREE.HemisphereLight; key: THREE.DirectionalLight }
}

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
const hotCache = new WeakMap<Float32Array, { tol: number; h: Hotspot[] }>()

const reducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false

export function Viewer({
  jobId,
  snapshot,
  compareTo,
  onPick,
  markers,
  focus,
  onStats,
  caption,
  onNote,
  onContextNote,
  selectedNote = null,
}: {
  jobId: string
  snapshot: ViewSnapshot | null
  /** A snapshot to compare against: the scan shows where the model came closer or went away since. */
  compareTo: number | null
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
}) {
  const host = useRef<HTMLDivElement>(null)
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
  const grid = useRef<THREE.GridHelper | null>(null)
  const deviations = useRef(new Map<number, Float32Array>())
  const models = useRef(new Map<number, Promise<{ faces: THREE.BufferGeometry; lines: THREE.BufferGeometry; cad: boolean }>>())
  const [scanReady, setScanReady] = useState(0)
  const [modelReady, setModelReady] = useState(0)
  /** The model on show was drawn from its STEP (else from its mesh). */
  const [fromCad, setFromCad] = useState(false)

  const [shown, setShown] = useSaved<Shown>('eitri.view.shown', { scan: true, model: true, deviation: true, notes: true })
  const [mode, setMode] = useSaved<CompareMode>('eitri.view.mode', 'overlay')
  const [split, setSplit] = useSaved('eitri.view.split', 0.5)
  const [scanOpacity, setScanOpacity] = useSaved('eitri.view.scanOpacity', 1)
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
  const [clip, setClip] = useSaved<{ on: boolean; axis: Axis; at: number; flip: boolean }>('eitri.view.section', { on: false, axis: 'z', at: 0.5, flip: false })
  const [help, setHelp] = useState(false)
  const [hist, setHist] = useState<Histogram | null>(null)
  /** Read by the draw loop, which lives outside React. */
  const pass = useRef({ mode, split, both: false })
  pass.current = { mode, split, both: shown.scan && shown.model && Boolean(snapshot?.hasModel) }

  /** The scan's pose the camera was last framed on: an alignment moves the scan, and the view follows it once. */
  const framedPose = useRef<string | null>(null)
  const sceneRadius = useRef(50)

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
  const showGridRef = useRef(showGrid)
  showGridRef.current = showGrid

  const gliding = useRef(0)
  /** Brings the active camera to `pos` looking at `target` (and to `zoom`) over `ms`, swinging about the
   *  point looked at so it never cuts through the part. Instant when `ms` is 0 or reduced motion is asked. */
  const glide = (pos: THREE.Vector3, target: THREE.Vector3, ms: number, zoom?: number) => {
    const w = world.current!
    const cam = w.active()
    cancelAnimationFrame(gliding.current)
    const t0 = w.controls.target.clone()
    const o0 = cam.position.clone().sub(t0)
    const o1 = pos.clone().sub(target)
    const z0 = cam.zoom
    const z1 = zoom ?? z0
    const turn = new THREE.Quaternion().setFromUnitVectors(o0.clone().normalize(), o1.clone().normalize())
    const instant = !ms || matchMedia('(prefers-reduced-motion: reduce)').matches
    const start = performance.now()
    const step = () => {
      const k = instant ? 1 : Math.min(1, (performance.now() - start) / ms)
      // A strong ease-out, close to the CSS --ease-out curve: quick to answer, gentle to land.
      const e = 1 - (1 - k) ** 4
      w.controls.target.lerpVectors(t0, target, e)
      const dir = o0.clone().normalize().applyQuaternion(new THREE.Quaternion().slerp(turn, e))
      cam.position.copy(w.controls.target).addScaledVector(dir, THREE.MathUtils.lerp(o0.length(), o1.length(), e))
      cam.zoom = THREE.MathUtils.lerp(z0, z1, e)
      cam.updateProjectionMatrix()
      w.controls.update()
      w.render()
      if (k < 1) gliding.current = requestAnimationFrame(step)
    }
    step()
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
    glide(pos, center, ms, 1)
  }
  /** Turns the view to look from `dir`, keeping the distance and the point looked at. */
  const look = (dir: THREE.Vector3, ms = 0) => {
    const w = world.current
    if (!w) return
    const cam = w.active()
    const d = cam.position.distanceTo(w.controls.target)
    const v = dir.clone().normalize()
    // Straight down or up is a hair off the axis: the orbit controls cannot turn about a pole.
    if (Math.abs(v.z) > 0.9999) v.set(0, -1e-4, Math.sign(v.z)).normalize()
    glide(w.controls.target.clone().add(v.multiplyScalar(d)), w.controls.target.clone(), ms)
  }
  const lookRef = useRef(look)
  lookRef.current = look
  const cubeHost = useRef<HTMLDivElement>(null)
  const [projection, setProjection] = useSaved<'perspective' | 'ortho'>('eitri.view.projection', 'perspective')
  const [tool, setTool] = useState<'none' | 'distance' | 'probe'>('none')
  const toolRef = useRef(tool)
  toolRef.current = tool
  const [measure, setMeasure] = useState<THREE.Vector3[]>([])
  const [probe, setProbe] = useState<{ point: THREE.Vector3; d: number | null; on: 'scan' | 'model' } | null>(null)
  const overlay = useRef<HTMLDivElement>(null)
  const snapshotN = useRef<number | null>(null)
  snapshotN.current = snapshot?.n ?? null
  const [busy, setBusy] = useState<string | null>(null)

  // The scene, once.
  useEffect(() => {
    const el = host.current!
    const renderer = new THREE.WebGLRenderer({ antialias: true })
    renderer.setPixelRatio(window.devicePixelRatio)
    renderer.localClippingEnabled = true
    el.appendChild(renderer.domElement)
    const scene = new THREE.Scene()
    {
      // A dark vertical gradient: depth without a distracting horizon.
      const c = document.createElement('canvas')
      c.width = 2
      c.height = 256
      const g = c.getContext('2d')!
      const grad = g.createLinearGradient(0, 0, 0, 256)
      grad.addColorStop(0, '#2b3038')
      grad.addColorStop(1, '#0d0f12')
      g.fillStyle = grad
      g.fillRect(0, 0, 2, 256)
      const tex = new THREE.CanvasTexture(c)
      tex.colorSpace = THREE.SRGBColorSpace
      scene.background = tex
    }
    const persp = new THREE.PerspectiveCamera(FOV, 1, 0.1, 10_000)
    const ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.01, 10_000)
    for (const cam of [persp, ortho]) {
      cam.up.set(0, 0, 1)
      cam.position.set(100, -140, 90)
      scene.add(cam)
    }
    let camera: THREE.PerspectiveCamera | THREE.OrthographicCamera = persp
    const hemi = new THREE.HemisphereLight(0xffffff, 0x30343a, 1.6)
    scene.add(hemi)
    // A studio room to reflect: what makes metal read as metal.
    scene.environment = makeEnvironment(renderer)
    // The key light rides on whichever camera is looking.
    const key = new THREE.DirectionalLight(0xffffff, 1.6)
    key.position.set(1, 1, 2)
    persp.add(key)
    const controls = new OrbitControls(camera, renderer.domElement)
    let aspect = 1
    let orthoHeight = 50
    const setOrthoHeight = (h: number) => {
      orthoHeight = h
      Object.assign(ortho, { top: h, bottom: -h, left: -h * aspect, right: h * aspect })
      ortho.updateProjectionMatrix()
    }
    /** Sets both cameras to a viewport of this width-to-height ratio. */
    const setAspect = (a: number) => {
      persp.aspect = a
      persp.updateProjectionMatrix()
      Object.assign(ortho, { left: -orthoHeight * a, right: orthoHeight * a })
      ortho.updateProjectionMatrix()
    }
    /** Labels follow their 3D points on screen, within the first `width` pixels. A note's point is in
     *  the scan file's coordinates, so it rides on the scan's pose; facing away from the camera, it fades. */
    const placeLabels = (width: number, height: number) => {
      const toCamera = camera.getWorldDirection(new THREE.Vector3()).negate()
      for (const el of Array.from(overlay.current?.children ?? []) as HTMLElement[]) {
        const world = new THREE.Vector3(Number(el.dataset.x), Number(el.dataset.y), Number(el.dataset.z))
        const mesh = scan.current
        if (el.dataset.local && mesh) world.applyMatrix4(mesh.matrix)
        if (el.dataset.nx && mesh) {
          const n = new THREE.Vector3(Number(el.dataset.nx), Number(el.dataset.ny), Number(el.dataset.nz)).transformDirection(mesh.matrix)
          el.classList.toggle('behind', n.dot(toCamera) < 0)
        }
        const p = world.project(camera)
        // A label repeated for the model's half of side by side sits one half further right.
        el.style.transform = `translate(${((p.x + 1) / 2) * width + (el.dataset.half ? width : 0)}px, ${((1 - p.y) / 2) * height}px)`
        el.style.visibility = p.z < 1 ? 'visible' : 'hidden'
      }
    }
    /** Turns the camera about the point looked at: across, about the world's Z; up and down, about the screen's horizontal. */
    const orbit = (dx: number, dy: number) => {
      cancelAnimationFrame(gliding.current)
      const target = controls.target
      const offset = camera.position.clone().sub(target)
      offset.applyAxisAngle(new THREE.Vector3(0, 0, 1), -dx * 0.012)
      const right = new THREE.Vector3().crossVectors(offset, new THREE.Vector3(0, 0, 1)).normalize()
      const tilted = offset.clone().applyAxisAngle(right, dy * 0.012)
      // Stop short of the poles, where the orbit controls cannot turn.
      const fromUp = tilted.angleTo(new THREE.Vector3(0, 0, 1))
      if (fromUp > 0.01 && fromUp < Math.PI - 0.01) offset.copy(tilted)
      camera.position.copy(target).add(offset)
      controls.update()
      render()
    }
    const cube = createViewCube(cubeHost.current!, t.cube, (dir) => lookRef.current(dir, 250), orbit, () => render())
    /** Shows only the scan, only the model (as a solid), or puts back what was shown. */
    const only = (which: 'scan' | 'model') => {
      const s = scan.current!
      const m = model.current!
      const mat = s.material as THREE.Material
      const was = [s.visible, m.visible, mat.visible] as const
      // The model's side hides the scan's surface, not the scan: the note pins it carries stay shown.
      s.visible = which === 'scan' || s.visible
      mat.visible = which === 'scan'
      m.visible = which === 'model'
      applyLook(m, appearanceRef.current, true)
      return () => {
        ;[s.visible, m.visible, mat.visible] = was
        applyLook(m, appearanceRef.current, solidWanted.current)
      }
    }
    const drawNow = () => {
      const { clientWidth: w, clientHeight: h } = el
      const p = pass.current
      const two = p.mode !== 'overlay' && p.both && scan.current && model.current
      if (!two) {
        renderer.setScissorTest(false)
        renderer.setViewport(0, 0, w, h)
        renderer.render(scene, camera)
        placeLabels(w, h)
      } else if (p.mode === 'curtain') {
        // The scan left of the curtain, the model right of it, one camera.
        const x = Math.round(w * p.split)
        renderer.setViewport(0, 0, w, h)
        renderer.setScissorTest(true)
        let back = only('scan')
        renderer.setScissor(0, 0, x, h)
        renderer.render(scene, camera)
        back()
        back = only('model')
        renderer.setScissor(x, 0, w - x, h)
        renderer.render(scene, camera)
        back()
        renderer.setScissorTest(false)
        placeLabels(w, h)
      } else {
        // Side by side: each half its own viewport, the same camera.
        const half = Math.floor(w / 2)
        setAspect(half / Math.max(1, h))
        renderer.setScissorTest(true)
        let back = only('scan')
        renderer.setViewport(0, 0, half, h)
        renderer.setScissor(0, 0, half, h)
        renderer.render(scene, camera)
        placeLabels(half, h)
        back()
        back = only('model')
        renderer.setViewport(half, 0, w - half, h)
        renderer.setScissor(half, 0, w - half, h)
        renderer.render(scene, camera)
        back()
        renderer.setScissorTest(false)
        setAspect(aspect)
      }
      cube.render(camera, controls.target)
    }
    let queued = false
    const render = () => {
      if (queued) return
      queued = true
      requestAnimationFrame(() => {
        queued = false
        drawNow()
      })
    }
    controls.addEventListener('change', render)
    // A hand on the view takes over from any glide under way.
    controls.addEventListener('start', () => cancelAnimationFrame(gliding.current))
    /** Switches projection keeping what is in view the same size. */
    const project = (mode: 'perspective' | 'ortho') => {
      const target = controls.target
      const half = Math.tan(THREE.MathUtils.degToRad(FOV / 2))
      if (mode === 'ortho' && camera !== ortho) {
        const d = persp.position.distanceTo(target)
        ortho.position.copy(persp.position)
        ortho.quaternion.copy(persp.quaternion)
        ortho.zoom = 1
        setOrthoHeight(d * half)
        camera = ortho
      } else if (mode === 'perspective' && camera !== persp) {
        const d = orthoHeight / ortho.zoom / half
        persp.position.copy(target).add(ortho.position.clone().sub(target).normalize().multiplyScalar(d))
        camera = persp
      } else return
      camera.add(key)
      controls.object = camera
      controls.update()
      render()
    }
    // A click that did not move the view picks a point on the scan.
    let down: { x: number; y: number } | null = null
    const onDown = (e: PointerEvent) => (down = { x: e.clientX, y: e.clientY })
    const onUp = (e: PointerEvent) => {
      const mesh = scan.current
      if (!down || !mesh || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4) return
      const menu = e.button === 2 ? contextNote.current : undefined
      if (e.button === 2 && !menu) return
      if (!menu && !pick.current && toolRef.current === 'none') return
      const r = renderer.domElement.getBoundingClientRect()
      const p = pass.current
      const solid = model.current?.getObjectByName('solid')
      // Which picture was clicked, and where in it.
      let x0 = r.left
      let width = r.width
      let side: 'scan' | 'model' | null = null
      if (p.both && model.current && p.mode === 'side') {
        width = r.width / 2
        side = e.clientX - r.left < width ? 'scan' : 'model'
        if (side === 'model') x0 += width
        setAspect(width / Math.max(1, r.height))
      } else if (p.both && model.current && p.mode === 'curtain') side = e.clientX - r.left < r.width * p.split ? 'scan' : 'model'
      const ray = new THREE.Raycaster()
      // Only the nearest hit is used, unless the section may have cut it away.
      ray.firstHitOnly = !clipOn.current
      ray.setFromCamera(new THREE.Vector2(((e.clientX - x0) / width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera)
      if (p.mode === 'side') setAspect(aspect)
      const clipped = (h: THREE.Intersection) => !clipOn.current || world.current!.clipPlane.distanceToPoint(h.point) >= 0
      // Measuring and right clicks: on what is shown there, scan or model.
      const targets: THREE.Object3D[] =
        side === 'scan' ? [mesh] : side === 'model' && solid ? [solid] : [mesh.visible ? mesh : null, solid?.visible || (solid && model.current?.visible && !mesh.visible) ? solid : null].filter((o): o is THREE.Object3D => Boolean(o))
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
      if (toolRef.current === 'distance') setMeasure((m) => (m.length >= 2 ? [hit.point.clone()] : [...m, hit.point.clone()]))
      else {
        let d: number | null = null
        if (hit.object === mesh && hit.face && snapshotN.current !== null) {
          // The reading of the scan vertex nearest the click, where the map has been made.
          const local = mesh.worldToLocal(hit.point.clone())
          const pos = mesh.geometry.getAttribute('position')
          const nearest = [hit.face.a, hit.face.b, hit.face.c].reduce((best, i) => (new THREE.Vector3().fromBufferAttribute(pos, i).distanceTo(local) < new THREE.Vector3().fromBufferAttribute(pos, best).distanceTo(local) ? i : best))
          const map = deviations.current.get(snapshotN.current)
          d = map && Number.isFinite(map[nearest]) ? map[nearest] : null
        }
        setProbe({ point: hit.point.clone(), d, on: hit.object === mesh ? 'scan' : 'model' })
      }
    }
    renderer.domElement.addEventListener('pointerdown', onDown)
    renderer.domElement.addEventListener('pointerup', onUp)
    const resize = () => {
      const { clientWidth: w, clientHeight: h } = el
      renderer.setSize(w, h)
      aspect = w / Math.max(1, h)
      persp.aspect = aspect
      persp.updateProjectionMatrix()
      setOrthoHeight(orthoHeight)
      render()
    }
    const observer = new ResizeObserver(resize)
    observer.observe(el)
    world.current = { render, drawNow, canvas: renderer.domElement, scene, persp, ortho, active: () => camera, controls, project, setOrthoHeight, clipPlane: new THREE.Plane(), lights: { hemi, key } }
    return () => {
      observer.disconnect()
      cube.dispose()
      controls.dispose()
      renderer.dispose()
      renderer.forceContextLoss()
      el.removeChild(renderer.domElement)
      world.current = null
    }
  }, [])
  const clipOn = useRef(false)
  clipOn.current = clip.on

  // The scan, once per job; the camera framed on it then, and never again.
  useEffect(() => {
    const w = world.current!
    let stopped = false
    // A new map per job: a deviation still arriving for the previous job lands in the old one.
    deviations.current = new Map()
    models.current = new Map()
    if (scan.current) {
      w.scene.remove(scan.current)
      disposeTree(scan.current)
      scan.current = null
      setScanReady((n) => n + 1)
    }
    setBusy(t.loading)
    fetch(`/api/jobs/${encodeURIComponent(jobId)}/scan.bin`)
      .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(String(r.status)))))
      .then((buf) => {
        if (stopped) return
        const head = new Uint32Array(buf, 0, 2)
        const positions = new Float32Array(buf, 8, head[0] * 3)
        const index = new Uint32Array(buf, 8 + head[0] * 12, head[1])
        const g = new THREE.BufferGeometry()
        g.setAttribute('position', new THREE.BufferAttribute(positions, 3))
        g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(positions.length), 3))
        g.setIndex(new THREE.BufferAttribute(index, 1))
        g.computeVertexNormals()
        // The scan stays a matte measurement surface: little of the studio room on it.
        const mesh = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, metalness: 0, side: THREE.DoubleSide, envMapIntensity: 0.25 }))
        mesh.matrixAutoUpdate = false
        scan.current = mesh
        w.scene.add(mesh)
        g.computeBoundingSphere()
        g.computeBoundingBox()
        // Built after the first picture, so the scan shows before the tree is ready.
        setTimeout(() => scan.current === mesh && g.computeBoundsTree())
        framedPose.current = null
        frame()
        setBusy(null)
        setScanReady((n) => n + 1)
      })
      .catch(() => !stopped && setBusy(null))
    return () => {
      stopped = true
    }
  }, [jobId])

  // The snapshot's model.
  useEffect(() => {
    const w = world.current!
    let stopped = false
    const drop = () => {
      if (model.current) {
        w.scene.remove(model.current)
        disposeTree(model.current)
        model.current = null
      }
    }
    if (!snapshot?.hasModel) {
      drop()
      setModelReady((n) => n + 1)
      return
    }
    const get = (file: string) =>
      fetch(`/api/jobs/${encodeURIComponent(jobId)}/snapshots/${snapshot.n}/${file}`).then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(String(r.status)))))
    /** From the STEP: faces meshed off the exact surfaces, edges off the B-rep's curves. */
    const fromStep = async () => {
      const m = await meshStep(await get('model.step'))
      const faces = new THREE.BufferGeometry()
      faces.setAttribute('position', new THREE.BufferAttribute(m.positions, 3))
      faces.setAttribute('normal', new THREE.BufferAttribute(m.normals, 3))
      faces.setIndex(new THREE.BufferAttribute(m.indices, 1))
      const lines = new THREE.BufferGeometry()
      lines.setAttribute('position', new THREE.BufferAttribute(m.edges, 3))
      return { faces, lines, cad: true }
    }
    /** From the STL: smooth across a curved face's triangles, sharp where faces meet. */
    const fromStl = async () => {
      const g = new STLLoader().parse(await get('model.stl'))
      const faces = toCreasedNormals(g, THREE.MathUtils.degToRad(CREASE_DEG))
      g.dispose()
      return { faces, lines: new THREE.EdgesGeometry(faces, CREASE_DEG), cad: false }
    }
    const kept = models.current
    let made = kept.get(snapshot.n)
    if (!made) {
      if (snapshot.hasStep) setBusy(t.cadBusy)
      made = snapshot.hasStep ? fromStep().catch(fromStl) : fromStl()
      kept.set(snapshot.n, made)
      made.catch(() => kept.get(snapshot.n) === made && kept.delete(snapshot.n))
      // Dropping a kept model only forgets it: if it is on show, its own drop frees it.
      while (kept.size > MODELS_KEPT) kept.delete(kept.keys().next().value!)
    }
    made
      .then(({ faces, lines, cad }) => {
        if (stopped) return
        drop()
        if (!faces.boundsTree) faces.computeBoundsTree()
        const solid = new THREE.Mesh(faces, new THREE.MeshPhysicalMaterial({ side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }))
        solid.name = 'solid'
        const edges = new THREE.LineSegments(lines, new THREE.LineBasicMaterial({ color: '#ffcf6b' }))
        edges.name = 'edges'
        // The same edges through the faces, dashed: hidden lines, drawn when the style asks.
        lines.computeBoundingSphere()
        const dash = (lines.boundingSphere?.radius ?? 50) / 90
        const hidden = new THREE.LineSegments(lines, new THREE.LineDashedMaterial({ dashSize: dash, gapSize: dash, transparent: true, opacity: 0.45, depthTest: false }))
        hidden.computeLineDistances()
        hidden.name = 'hiddenEdges'
        hidden.renderOrder = 2
        model.current = new THREE.Group().add(solid, edges, hidden)
        w.scene.add(model.current)
        setFromCad(cad)
        setModelReady((n) => n + 1)
      })
      .catch(() => {})
      .finally(() => !stopped && snapshot.hasStep && setBusy(null))
    return () => {
      stopped = true
    }
  }, [jobId, snapshot?.n, snapshot?.hasModel, snapshot?.hasStep])

  // Visibility, pose, section and the see-through scan.
  useEffect(() => {
    const w = world.current!
    const mesh = scan.current
    const seeThrough = mode === 'overlay' && scanOpacity < 1
    if (model.current) {
      model.current.visible = shown.model
      solidWanted.current = !shown.scan || seeThrough
      applyLook(model.current, appearance, solidWanted.current)
    }
    if (grid.current) grid.current.visible = showGrid
    if (!mesh) return w.render()
    mesh.visible = shown.scan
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
  }, [snapshot, shown, mode, scanOpacity, clip, showGrid, scanReady, modelReady, appearance])

  // The section's outline in its plane: the scan's and the model's, drawn over everything.
  useEffect(() => {
    const w = world.current!
    if (!clip.on) return
    const drawn: THREE.LineSegments[] = []
    const outline = (on: THREE.Mesh | undefined, parent: THREE.Object3D | null, color: string) => {
      if (!on || !parent) return
      const g = on.geometry
      // The cut is made in the mesh's own frame, so the outline rides on its pose like the note pins.
      on.updateWorldMatrix(true, false)
      const plane = w.clipPlane.clone().applyMatrix4(on.matrixWorld.clone().invert())
      const segs = sectionSegments(g.getAttribute('position').array, g.getIndex()?.array ?? null, plane.normal.toArray(), plane.constant)
      if (!segs.length) return
      const line = new THREE.LineSegments(new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(segs, 3)), new THREE.LineBasicMaterial({ color, depthTest: false }))
      line.renderOrder = 8
      parent.add(line)
      drawn.push(line)
    }
    if (shown.scan) outline(scan.current ?? undefined, scan.current, '#5bd0ff')
    const solid = model.current?.getObjectByName('solid') as THREE.Mesh | undefined
    if (shown.model) outline(solid, model.current, '#ff8a3d')
    w.render()
    return () => {
      for (const l of drawn) {
        l.removeFromParent()
        disposeTree(l)
      }
      w.render()
    }
  }, [clip, snapshot?.scanPose, shown.scan, shown.model, scanReady, modelReady])

  // Colours: the deviation map, or its change since the compared snapshot.
  const tol = snapshot?.tolerance ?? 0.1
  const autoRange = Math.max(0.05, 3 * tol)
  const range = rangeSet ?? autoRange
  const comparing = compareTo !== null && compareTo !== snapshot?.n
  useEffect(() => {
    const w = world.current!
    const mesh = scan.current
    if (!mesh) return
    const colors = mesh.geometry.getAttribute('color') as THREE.BufferAttribute
    const paint = (d: Float32Array | null, ref: Float32Array | null, h: Histogram | null) => {
      const c = new THREE.Color()
      if (!d) {
        for (let i = 0; i < colors.count; i++) GREY.toArray(colors.array, i * 3)
        setHist(null)
      } else if (ref) {
        const ch = change(d, ref)
        for (let i = 0; i < colors.count; i++) changeColor(ch[i], range, tol / 10, c).toArray(colors.array, i * 3)
        setHist(histogram(ch, range, tol / 10))
      } else {
        for (let i = 0; i < colors.count; i++) (outOnly && Math.abs(d[i]) <= tol ? c.copy(QUIET) : deviationColor(d[i], range, c)).toArray(colors.array, i * 3)
        setHist(h ?? histogram(d, range, tol))
      }
      colors.needsUpdate = true
      w.render()
    }
    const pos = mesh.geometry.getAttribute('position').array
    const hot = (d: Float32Array) => {
      const had = hotCache.get(d)
      if (had?.tol === tol) return had.h
      const h = hotspots(d, pos, tol, sceneRadius.current / 6)
      hotCache.set(d, { tol, h })
      return h
    }
    if (!snapshot?.hasModel) {
      statsOut.current(null)
      return paint(null, null, null)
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
          for (const k of cache.keys()) if (cache.size > DEVIATIONS_KEPT && k !== snapshot.n && k !== compareTo) cache.delete(k)
          return d
        })
    }
    let stopped = false
    const ready = cache.has(snapshot.n) && (!comparing || cache.has(compareTo!))
    if (!ready) setBusy(t.deviationBusy)
    Promise.all([get(snapshot.n), comparing ? get(compareTo!).catch(() => null) : null])
      .then(([d, ref]) => {
        if (stopped) return
        const h = histogram(d, range, tol)
        statsOut.current({ hist: h, hotspots: hot(d), tolerance: tol })
        paint(shown.deviation ? d : null, shown.deviation ? ref : null, h)
      })
      .catch(() => {
        if (stopped) return
        statsOut.current(null)
        paint(null, null, null)
      })
      .finally(() => !stopped && setBusy(null))
    return () => {
      // Scrubbed away before the map came: its label goes with it.
      stopped = true
      setBusy(null)
    }
  }, [jobId, snapshot?.n, snapshot?.hasModel, compareTo, comparing, shown.deviation, outOnly, range, tol, scanReady])

  useEffect(() => world.current?.project(projection), [projection])

  // Measurements: points, the line between two, drawn over everything.
  useEffect(() => {
    const w = world.current!
    const group = new THREE.Group()
    const size = sceneRadius.current / 120
    const dot = (p: THREE.Vector3, color: string) => {
      const m = new THREE.Mesh(new THREE.SphereGeometry(size, 12, 8), new THREE.MeshBasicMaterial({ color, depthTest: false }))
      m.position.copy(p)
      m.renderOrder = 10
      group.add(m)
    }
    measure.forEach((p) => dot(p, '#ffffff'))
    if (measure.length === 2) {
      const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(measure), new THREE.LineBasicMaterial({ color: '#ffffff', depthTest: false }))
      line.renderOrder = 10
      group.add(line)
    }
    if (probe) dot(probe.point, '#5bd0ff')
    w.scene.add(group)
    w.render()
    return () => {
      w.scene.remove(group)
      disposeTree(group)
      w.render()
    }
  }, [measure, probe])

  // Note pins ride on the scan mesh, so its pose moves them with it.
  const pinKey = markers.map((m) => `${m.point}|${m.radius}|${m.status}`).join(';')
  const markersRef = useRef(markers)
  markersRef.current = markers
  useEffect(() => {
    const markers = markersRef.current
    const w = world.current!
    const mesh = scan.current
    if (!mesh) return
    const group = new THREE.Group()
    for (const m of markers) {
      const color = MARKER_COLOR[m.status]
      const halo = new THREE.Mesh(new THREE.SphereGeometry(m.radius, 24, 16), new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.22, depthWrite: false }))
      const dot = new THREE.Mesh(new THREE.SphereGeometry(Math.max(0.3, m.radius / 8), 12, 8), new THREE.MeshBasicMaterial({ color }))
      halo.position.set(...m.point)
      dot.position.set(...m.point)
      group.add(halo, dot)
    }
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
    const L = sceneRadius.current * 0.6
    const group = new THREE.Group()
    const axes: [THREE.Vector3, string, string][] = [
      [new THREE.Vector3(1, 0, 0), '#e5523f', 'X'],
      [new THREE.Vector3(0, 1, 0), '#34b874', 'Y'],
      [new THREE.Vector3(0, 0, 1), '#4f86f7', 'Z'],
    ]
    for (const [dir, color, name] of axes) {
      const arrow = new THREE.ArrowHelper(dir, new THREE.Vector3(), L, color, L * 0.08, L * 0.04)
      arrow.traverse((o) => {
        const m = (o as THREE.Mesh).material as THREE.Material | undefined
        if (m) Object.assign(m, { depthTest: false, transparent: true })
        o.renderOrder = 5
      })
      group.add(arrow)
      const c = document.createElement('canvas')
      c.width = c.height = 64
      const g = c.getContext('2d')!
      g.font = 'bold 44px system-ui, sans-serif'
      g.textAlign = 'center'
      g.textBaseline = 'middle'
      g.fillStyle = color
      g.fillText(name, 32, 34)
      const tex = new THREE.CanvasTexture(c)
      tex.colorSpace = THREE.SRGBColorSpace
      const label = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false }))
      label.scale.setScalar(L * 0.14)
      label.position.copy(dir).multiplyScalar(L * 1.12)
      label.renderOrder = 6
      group.add(label)
    }
    // Origin planes: XY, XZ, YZ, each a faint square in its colour's blend.
    const planes: [THREE.Euler, string][] = [
      [new THREE.Euler(0, 0, 0), '#4f86f7'],
      [new THREE.Euler(Math.PI / 2, 0, 0), '#34b874'],
      [new THREE.Euler(0, Math.PI / 2, 0), '#e5523f'],
    ]
    for (const [rot, color] of planes) {
      const quad = new THREE.Mesh(new THREE.PlaneGeometry(L, L).translate(L / 2, L / 2, 0), new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.07, side: THREE.DoubleSide, depthWrite: false }))
      quad.rotation.copy(rot)
      // Turned about X, the square already lies on +X +Z; turned about Y it lands on -Z, so it is mirrored back.
      if (rot.y) quad.scale.x = -1
      group.add(quad)
    }
    const dot = new THREE.Mesh(new THREE.SphereGeometry(L * 0.025, 16, 12), new THREE.MeshBasicMaterial({ color: '#ffffff', depthTest: false }))
    dot.renderOrder = 6
    group.add(dot)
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

  /** The view as a PNG, with its legend and a caption. */
  const savePicture = () => {
    const w = world.current
    if (!w) return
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
      for (const [s, c] of comparing ? [[0, '#2fb36b'], [0.5, '#b3b8bd'], [1, '#e0473a']] : [[0, '#2f6fdb'], [0.5, '#2fb36b'], [1, '#e0473a']]) grad.addColorStop(s as number, c as string)
      g.fillStyle = 'rgba(10,12,14,0.75)'
      g.fillRect(x - 10 * k, y - 22 * k, bw + 20 * k, 46 * k)
      g.fillStyle = grad
      g.fillRect(x, y, bw, bh)
      g.fillStyle = '#e4e6e8'
      g.fillText(comparing ? t.legendChange(range.toFixed(2)) : t.legend(range.toFixed(2)), x, y - 8 * k)
    }
    const a = document.createElement('a')
    a.href = out.toDataURL('image/png')
    a.download = `${jobId}-snapshot-${snapshot?.n ?? 0}.png`
    a.click()
  }

  const choose = (next: typeof tool) => {
    setTool(tool === next ? 'none' : next)
    if (next !== 'distance') setMeasure([])
    if (next !== 'probe') setProbe(null)
  }
  const keys = useRef<(e: KeyboardEvent) => void>(() => {})
  keys.current = (e) => {
    if (typing(e) || !host.current?.offsetParent) return
    const view = VIEWS.find((v) => v.shortcut === e.key)
    if (view) return look(view.dir)
    const act: Record<string, () => void> = {
      f: () => frame(),
      o: () => setProjection(projection === 'ortho' ? 'perspective' : 'ortho'),
      d: () => choose('distance'),
      p: () => choose('probe'),
      c: () => setClip({ ...clip, on: !clip.on }),
      g: () => setShowGrid(!showGrid),
      a: () => setShowOrigin(!showOrigin),
      k: () => setLookOpen(!lookOpen),
      w: () => setAppearance({ ...appearance, style: STYLES[(STYLES.indexOf(appearance.style) + 1) % STYLES.length] }),
      s: () => setShown({ ...shown, scan: !shown.scan }),
      m: () => setShown({ ...shown, model: !shown.model }),
      n: () => setShown({ ...shown, notes: !shown.notes }),
      e: () => setShown({ ...shown, deviation: !shown.deviation }),
      h: () => setOutOnly(!outOnly),
      v: () => setMode(mode === 'overlay' ? 'curtain' : mode === 'curtain' ? 'side' : 'overlay'),
      i: savePicture,
      '?': () => setHelp(!help),
      Escape: () => {
        setTool('none')
        setMeasure([])
        setProbe(null)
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

  const mm = (v: number) => v.toFixed(3)
  const labels: { key: string; at: THREE.Vector3; text: string }[] = []
  if (measure.length === 2) {
    const [a, b] = measure
    const d = b.clone().sub(a)
    labels.push({ key: 'distance', at: a.clone().lerp(b, 0.5), text: t.tools.distanceLabel(mm(d.length()), mm(Math.abs(d.x)), mm(Math.abs(d.y)), mm(Math.abs(d.z))) })
  }
  if (probe) {
    const p = probe.point
    labels.push({ key: 'probe', at: p, text: t.tools.probeLabel(`${mm(p.x)}, ${mm(p.y)}, ${mm(p.z)}`, probe.d === null ? null : `${probe.d >= 0 ? '+' : ''}${mm(probe.d)}`, probe.on) })
  }
  const two = mode !== 'overlay' && shown.scan && shown.model && snapshot?.hasModel
  const hb = hist ? Math.max(1, ...hist.bins) : 1
  return (
    <div ref={stage} className={`viewer${onPick || tool !== 'none' ? ' picking' : ''}`}>
      <div ref={host} className="viewer-canvas" />
      <div ref={cubeHost} className="view-cube" title={t.cubeHint} />
      <div ref={overlay} className="viewer-labels">
        {labels.map((l) => (
          <div key={l.key} className="measure-label" data-x={l.at.x} data-y={l.at.y} data-z={l.at.z}>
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
                title={m.text}
              >
                {m.n !== undefined && <b>#{m.n}</b>}
                {m.priority && <em>{m.priority}</em>}
                {m.text ? <span>{m.text.length > 60 ? `${m.text.slice(0, 60)}…` : m.text}</span> : m.status === 'draft' ? <span>{t.draftNote}</span> : null}
              </button>
            )))}
      </div>

      {/* What is shown, and how scan and model are compared. */}
      <div className="viewer-display">
        <div className="seg" role="group" aria-label={t.display.layers}>
          {(Object.keys(shown) as (keyof Shown)[]).map((k) => (
            <button key={k} className={shown[k] ? 'on' : ''} aria-pressed={shown[k]} onClick={() => setShown({ ...shown, [k]: !shown[k] })} title={`${t.show[k]} (${t.keys.layer[k]})`}>
              <span className={`swatch swatch-${k}`} />
              {t.show[k]}
            </button>
          ))}
        </div>
        <div className="seg" role="group" aria-label={t.display.compare}>
          {(['overlay', 'curtain', 'side'] as const).map((m) => (
            <button key={m} className={mode === m ? 'on' : ''} aria-pressed={mode === m} onClick={() => setMode(m)} title={t.display.modeHint[m]}>
              {t.display.mode[m]}
            </button>
          ))}
        </div>
        {mode === 'overlay' && shown.scan && shown.model && snapshot?.hasModel && (
          <label className="opacity" title={t.display.opacityHint}>
            {t.display.opacity}
            <input type="range" min={0.15} max={1} step={0.05} value={scanOpacity} onChange={(e) => setScanOpacity(Number(e.target.value))} />
          </label>
        )}
      </div>

      {two && mode === 'curtain' && (
        <div className="curtain" style={{ left: `${split * 100}%` }} onPointerDown={dragCurtain} role="separator" aria-orientation="vertical" aria-valuenow={Math.round(split * 100)} title={t.display.curtainHint}>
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
      <div className="viewer-tools">
        <button className="icon-btn" onClick={() => frame()} title={`${t.fitView} (F)`} aria-label={t.fitView}>
          <Icon name="frame" />
        </button>
        <button className={`icon-btn${projection === 'ortho' ? ' active' : ''}`} onClick={() => setProjection(projection === 'ortho' ? 'perspective' : 'ortho')} title={`${t.tools.projectionHint} (O)`} aria-label={t.tools.projectionHint}>
          <Icon name={projection === 'ortho' ? 'ortho' : 'persp'} />
        </button>
        <span className="sep" />
        <button className={`icon-btn${tool === 'distance' ? ' active' : ''}`} onClick={() => choose('distance')} title={`${t.tools.distanceHint} (D)`} aria-label={t.tools.distance}>
          <Icon name="ruler" />
        </button>
        <button className={`icon-btn${tool === 'probe' ? ' active' : ''}`} onClick={() => choose('probe')} title={`${t.tools.probeHint} (P)`} aria-label={t.tools.probe}>
          <Icon name="probe" />
        </button>
        <button className={`icon-btn${clip.on ? ' active' : ''}`} onClick={() => setClip({ ...clip, on: !clip.on })} title={`${t.tools.sectionHint} (C)`} aria-label={t.tools.section}>
          <Icon name="section" />
        </button>
        {(measure.length > 0 || probe) && (
          <button
            className="icon-btn"
            onClick={() => {
              setMeasure([])
              setProbe(null)
            }}
            title={`${t.tools.clear} (${t.keys.esc})`}
            aria-label={t.tools.clear}
          >
            <Icon name="close" />
          </button>
        )}
        <span className="sep" />
        <div className="look-menu">
          <button className={`look-btn${lookOpen ? ' active' : ''}`} onClick={() => setLookOpen(!lookOpen)} aria-expanded={lookOpen} aria-haspopup="true" title={`${t.look.title} (K)`}>
            <span className={`look-swatch mat-${appearance.material}`} style={appearance.color ? { background: COLORS[appearance.color] } : undefined} />
            {t.look.style[appearance.style]}
            <span className={`caret${lookOpen ? ' open' : ''}`}>▾</span>
          </button>
          {lookOpen && (
            <div className="look-pop" role="dialog" aria-label={t.look.title}>
              <h4>{t.look.styleTitle}</h4>
              <div className="look-styles">
                {STYLES.map((st) => (
                  <button key={st} className={appearance.style === st ? 'on' : ''} aria-pressed={appearance.style === st} onClick={() => setAppearance({ ...appearance, style: st })}>
                    <span className={`style-ico style-${st}`} aria-hidden="true" />
                    {t.look.style[st]}
                  </button>
                ))}
              </div>
              <h4>{t.look.materialTitle}</h4>
              <div className="look-materials">
                {(Object.keys(MATERIALS) as (keyof typeof MATERIALS)[]).map((m) => (
                  <button key={m} className={appearance.material === m ? 'on' : ''} aria-pressed={appearance.material === m} onClick={() => setAppearance({ ...appearance, material: m })} title={t.look.material[m]}>
                    <span className={`look-swatch big mat-${m}`} />
                    <small>{t.look.material[m]}</small>
                  </button>
                ))}
              </div>
              <h4>{t.look.colorTitle}</h4>
              <div className="look-colors">
                <button className={appearance.color === null ? 'on' : ''} aria-pressed={appearance.color === null} onClick={() => setAppearance({ ...appearance, color: null })} title={t.look.colorOwn}>
                  <span className={`look-swatch mat-${appearance.material}`} />
                </button>
                {(Object.keys(COLORS) as ColorPreset[]).map((c) => (
                  <button key={c} className={appearance.color === c ? 'on' : ''} aria-pressed={appearance.color === c} onClick={() => setAppearance({ ...appearance, color: c })} title={t.look.color[c]} aria-label={t.look.color[c]}>
                    <span className="look-swatch" style={{ background: COLORS[c] }} />
                  </button>
                ))}
              </div>
              <h4>{t.look.lightingTitle}</h4>
              <div className="seg small">
                {LIGHTINGS.map((l) => (
                  <button key={l} className={appearance.lighting === l ? 'on' : ''} aria-pressed={appearance.lighting === l} onClick={() => setAppearance({ ...appearance, lighting: l })}>
                    {t.look.lighting[l]}
                  </button>
                ))}
              </div>
              <p className="muted small">{t.look.note}</p>
            </div>
          )}
        </div>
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

      {clip.on && (
        <div className="viewer-section">
          <span className="muted">{t.tools.section}</span>
          <div className="seg small">
            {(['x', 'y', 'z'] as const).map((a) => (
              <button key={a} className={clip.axis === a ? 'on' : ''} onClick={() => setClip({ ...clip, axis: a })}>
                {a.toUpperCase()}
              </button>
            ))}
          </div>
          <input type="range" min={0} max={1} step={0.002} value={clip.at} onChange={(e) => setClip({ ...clip, at: Number(e.target.value) })} aria-label={t.tools.sectionAt} />
          <button className="icon-btn" onClick={() => setClip({ ...clip, flip: !clip.flip })} title={t.tools.sectionFlip} aria-label={t.tools.sectionFlip}>
            <Icon name="flip" />
          </button>
        </div>
      )}

      {help && (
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
      )}

      {onPick && <div className="viewer-hint tool-hint">{t.pickHint}</div>}
      {tool !== 'none' && !onPick && <div className="viewer-hint tool-hint">{tool === 'distance' ? (measure.length === 1 ? t.tools.secondPoint : t.tools.firstPoint) : t.tools.probeHint}</div>}
      {snapshot && !snapshot.hasModel && <div className="viewer-hint">{t.noModel}</div>}
      {snapshot?.hasModel && shown.model && (
        <div className={`model-source${fromCad ? ' cad' : ''}`} title={fromCad ? t.cad.fromStepHint : t.cad.fromMeshHint}>
          {fromCad ? t.cad.fromStep : t.cad.fromMesh}
        </div>
      )}
      {shown.deviation && snapshot?.hasModel && (
        <div className="legend">
          {hist && (
            <svg className="legend-hist" viewBox={`0 0 ${hist.bins.length} 20`} preserveAspectRatio="none" aria-hidden="true">
              {hist.bins.map((b, i) => (
                <rect key={i} x={i + 0.1} width={0.8} y={20 - (20 * b) / hb} height={(20 * b) / hb} />
              ))}
              {!comparing && (
                <>
                  <line x1={(hist.bins.length * (1 - tol / range)) / 2} x2={(hist.bins.length * (1 - tol / range)) / 2} y1={0} y2={20} className="tol" />
                  <line x1={(hist.bins.length * (1 + tol / range)) / 2} x2={(hist.bins.length * (1 + tol / range)) / 2} y1={0} y2={20} className="tol" />
                </>
              )}
            </svg>
          )}
          <div className={`legend-bar${comparing ? ' change' : ''}${outOnly && !comparing ? ' out-only' : ''}`} style={{ ['--tol' as string]: `${(tol / range) * 50}%` }} />
          <div className="legend-ends">
            <span>−{range.toFixed(2)}</span>
            <small>{comparing ? t.legendChange(range.toFixed(2)) : hist ? t.legendWithin(((100 * hist.within) / Math.max(1, hist.total)).toFixed(1), tol.toFixed(2)) : t.legend(range.toFixed(2))}</small>
            <span>+{range.toFixed(2)}</span>
          </div>
          <div className="legend-controls">
            <label title={t.display.rangeHint}>
              ±
              <input type="number" min={0.01} step={0.05} value={Number(range.toFixed(3))} onChange={(e) => setRangeSet(Math.max(0.01, Number(e.target.value) || autoRange))} />
              mm
            </label>
            {rangeSet !== null && (
              <button className="link" onClick={() => setRangeSet(null)}>
                {t.display.auto}
              </button>
            )}
            {!comparing && (
              <label className="out-toggle" title={`${t.display.outOnlyHint} (H)`}>
                <input type="checkbox" checked={outOnly} onChange={(e) => setOutOnly(e.target.checked)} /> {t.display.outOnly}
              </label>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
