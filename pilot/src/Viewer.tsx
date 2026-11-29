// SPDX-License-Identifier: AGPL-3.0-only
// The 3D view: the scan (grey, or coloured by its deviation from the model),
// and the selected snapshot's model. Its camera is the person's own: loading a
// new snapshot never moves it. Renders only when something changed.
import { useEffect, useRef, useState } from 'react'
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js'
import { t } from './locale.ts'
import { createViewCube } from './ViewCube.ts'

export interface ViewSnapshot {
  n: number
  hasModel: boolean
  scanPose: { r: number[]; t: number[] } | null
  tolerance: number
}

/** A note's pin, in the scan file's own coordinates. */
export interface Marker {
  id: string
  point: [number, number, number]
  radius: number
  status: 'draft' | 'pending' | 'read' | 'applied' | 'declined'
}

const MARKER_COLOR: Record<Marker['status'], string> = { draft: '#ffffff', pending: '#e0a43a', read: '#5b8def', applied: '#2fb36b', declined: '#8b939c' }

export interface Shown {
  scan: boolean
  model: boolean
  deviation: boolean
}

const GREY = new THREE.Color(0.6, 0.62, 0.65)
const NO_READING = new THREE.Color(0.32, 0.33, 0.36)
const LOW = new THREE.Color('#2f6fdb')
const ZERO = new THREE.Color('#2fb36b')
const HIGH = new THREE.Color('#e0473a')

/** Blue (into the model) through green to red (out of it), over ±range mm. */
export function deviationColor(d: number, range: number, out: THREE.Color): THREE.Color {
  if (!Number.isFinite(d)) return out.copy(NO_READING)
  const s = Math.max(-1, Math.min(1, d / range))
  return s < 0 ? out.copy(ZERO).lerp(LOW, -s) : out.copy(ZERO).lerp(HIGH, s)
}

const FOV = 40
const ISO = new THREE.Vector3(1, -1.4, 0.9)
/** Standard views, as the direction the camera looks from; z is up. Straight down
 *  is a hair off the axis: the orbit controls cannot turn about a pole. */
const VIEWS = [
  { key: 'top', dir: new THREE.Vector3(0, -1e-4, 1) },
  { key: 'front', dir: new THREE.Vector3(0, -1, 0) },
  { key: 'right', dir: new THREE.Vector3(1, 0, 0) },
  { key: 'iso', dir: new THREE.Vector3(1, -1, 1) },
] as const

interface World {
  render: () => void
  scene: THREE.Scene
  persp: THREE.PerspectiveCamera
  ortho: THREE.OrthographicCamera
  active: () => THREE.PerspectiveCamera | THREE.OrthographicCamera
  controls: OrbitControls
  project: (mode: 'perspective' | 'ortho') => void
  setOrthoHeight: (h: number) => void
}

const poseMatrix = (p: ViewSnapshot['scanPose']) =>
  p ? new THREE.Matrix4().set(p.r[0], p.r[1], p.r[2], p.t[0], p.r[3], p.r[4], p.r[5], p.t[1], p.r[6], p.r[7], p.r[8], p.t[2], 0, 0, 0, 1) : new THREE.Matrix4()

export function Viewer({
  jobId,
  snapshot,
  shown,
  onPick,
  markers,
}: {
  jobId: string
  snapshot: ViewSnapshot | null
  shown: Shown
  /** While set, a click (not a drag) on the scan picks a point, in scan coordinates. */
  onPick?: ((point: [number, number, number], normal: [number, number, number]) => void) | null
  markers: Marker[]
}) {
  const host = useRef<HTMLDivElement>(null)
  const pick = useRef(onPick)
  pick.current = onPick
  const world = useRef<World | null>(null)
  const scan = useRef<THREE.Mesh | null>(null)
  // The model as its CAD edges over the scan, and as a solid when the scan is
  // hidden: a solid lying on the scan's surface z-fights with it.
  const model = useRef<THREE.Group | null>(null)
  const deviations = useRef(new Map<string, Float32Array>())
  const [scanReady, setScanReady] = useState(0)
  /** The scan's pose the camera was last framed on: an alignment moves the scan, and the view follows it once. */
  const framedPose = useRef<string | null>(null)
  /** Looks at the scan from `dir` (the iso view by default), the whole part in view. */
  const frame = (dir = ISO) => {
    const w = world.current
    const mesh = scan.current
    if (!w || !mesh?.geometry.boundingSphere) return
    const { center, radius } = mesh.geometry.boundingSphere.clone().applyMatrix4(mesh.matrix)
    sceneRadius.current = radius
    w.controls.target.copy(center)
    for (const cam of [w.persp, w.ortho]) {
      cam.position.copy(center).add(dir.clone().normalize().multiplyScalar(radius * 3.2))
      cam.near = w.active() === w.ortho ? 0.01 : radius / 100
      cam.far = radius * 100
    }
    w.persp.near = radius / 100
    w.ortho.near = 0.01
    w.ortho.zoom = 1
    w.setOrthoHeight(radius * 1.15)
    w.persp.updateProjectionMatrix()
    w.controls.update()
    w.render()
  }
  /** Turns the view to look from `dir`, keeping the distance and the point looked at. */
  const look = (dir: THREE.Vector3) => {
    const w = world.current
    if (!w) return
    const cam = w.active()
    const d = cam.position.distanceTo(w.controls.target)
    const v = dir.clone().normalize()
    // Straight down or up is a hair off the axis: the orbit controls cannot turn about a pole.
    if (Math.abs(v.z) > 0.9999) v.set(0, -1e-4, Math.sign(v.z)).normalize()
    cam.position.copy(w.controls.target).add(v.multiplyScalar(d))
    w.controls.update()
    w.render()
  }
  const lookRef = useRef(look)
  lookRef.current = look
  const cubeHost = useRef<HTMLDivElement>(null)
  const sceneRadius = useRef(50)
  const [projection, setProjection] = useState<'perspective' | 'ortho'>('perspective')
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
    el.appendChild(renderer.domElement)
    const scene = new THREE.Scene()
    scene.background = new THREE.Color('#15171a')
    const persp = new THREE.PerspectiveCamera(FOV, 1, 0.1, 10_000)
    const ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.01, 10_000)
    for (const cam of [persp, ortho]) {
      cam.up.set(0, 0, 1)
      cam.position.set(100, -140, 90)
      scene.add(cam)
    }
    let camera: THREE.PerspectiveCamera | THREE.OrthographicCamera = persp
    scene.add(new THREE.HemisphereLight(0xffffff, 0x30343a, 1.6))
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
    /** Measurement labels follow their 3D points on screen. */
    const placeLabels = () => {
      const r = renderer.domElement.getBoundingClientRect()
      for (const el of Array.from(overlay.current?.children ?? []) as HTMLElement[]) {
        const p = new THREE.Vector3(Number(el.dataset.x), Number(el.dataset.y), Number(el.dataset.z)).project(camera)
        el.style.transform = `translate(${((p.x + 1) / 2) * r.width}px, ${((1 - p.y) / 2) * r.height}px)`
        el.style.visibility = p.z < 1 ? 'visible' : 'hidden'
      }
    }
    /** Turns the camera about the point looked at: across, about the world's Z; up and down, about the screen's horizontal. */
    const orbit = (dx: number, dy: number) => {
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
    const cube = createViewCube(cubeHost.current!, t.cube, (dir) => lookRef.current(dir), orbit, () => render())
    let queued = false
    const render = () => {
      if (queued) return
      queued = true
      requestAnimationFrame(() => {
        queued = false
        renderer.render(scene, camera)
        cube.render(camera, controls.target)
        placeLabels()
      })
    }
    controls.addEventListener('change', render)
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
      if (!pick.current && toolRef.current === 'none') return
      const r = renderer.domElement.getBoundingClientRect()
      const ray = new THREE.Raycaster()
      ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera)
      if (pick.current) {
        // A note is anchored on the scan, in its own coordinates.
        const hit = ray.intersectObject(mesh, false)[0]
        if (!hit?.face) return
        const p = mesh.worldToLocal(hit.point.clone())
        pick.current([p.x, p.y, p.z], [hit.face.normal.x, hit.face.normal.y, hit.face.normal.z])
        return
      }
      // Measuring: on what is shown, scan or model, in the model's frame.
      const solid = model.current?.visible ? model.current.getObjectByName('solid') : undefined
      const targets = [mesh.visible ? mesh : null, solid?.visible || (solid && !mesh.visible) ? solid : null].filter((o): o is THREE.Object3D => Boolean(o))
      const hit = ray.intersectObjects(targets, false)[0]
      if (!hit) return
      if (toolRef.current === 'distance') setMeasure((m) => (m.length >= 2 ? [hit.point.clone()] : [...m, hit.point.clone()]))
      else {
        let d: number | null = null
        if (hit.object === mesh && hit.face && snapshotN.current !== null) {
          // The reading of the scan vertex nearest the click, where the map has been made.
          const local = mesh.worldToLocal(hit.point.clone())
          const pos = mesh.geometry.getAttribute('position')
          const nearest = [hit.face.a, hit.face.b, hit.face.c].reduce((best, i) => (new THREE.Vector3().fromBufferAttribute(pos, i).distanceTo(local) < new THREE.Vector3().fromBufferAttribute(pos, best).distanceTo(local) ? i : best))
          const map = deviations.current.get(String(snapshotN.current))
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
    world.current = { render, scene, persp, ortho, active: () => camera, controls, project, setOrthoHeight }
    return () => {
      observer.disconnect()
      cube.dispose()
      controls.dispose()
      renderer.dispose()
      el.removeChild(renderer.domElement)
      world.current = null
    }
  }, [])

  // The scan, once per job; the camera framed on it then, and never again.
  useEffect(() => {
    const w = world.current!
    let stopped = false
    deviations.current.clear()
    setBusy(t.loading)
    fetch(`/api/jobs/${encodeURIComponent(jobId)}/scan.bin`)
      .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(String(r.status)))))
      .then((buf) => {
        if (stopped) return
        const head = new Uint32Array(buf, 0, 2)
        const positions = new Float32Array(buf.slice(8, 8 + head[0] * 12))
        const index = new Uint32Array(buf.slice(8 + head[0] * 12, 8 + head[0] * 12 + head[1] * 4))
        const g = new THREE.BufferGeometry()
        g.setAttribute('position', new THREE.BufferAttribute(positions, 3))
        g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(positions.length), 3))
        g.setIndex(new THREE.BufferAttribute(index, 1))
        g.computeVertexNormals()
        const mesh = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, metalness: 0, side: THREE.DoubleSide }))
        mesh.matrixAutoUpdate = false
        if (scan.current) w.scene.remove(scan.current)
        scan.current = mesh
        w.scene.add(mesh)
        g.computeBoundingSphere()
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
        model.current.traverse((o) => (o as THREE.Mesh).geometry?.dispose())
        model.current = null
      }
    }
    if (!snapshot?.hasModel) {
      drop()
      w.render()
      return
    }
    fetch(`/api/jobs/${encodeURIComponent(jobId)}/snapshots/${snapshot.n}/model.stl`)
      .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(String(r.status)))))
      .then((buf) => {
        if (stopped) return
        const g = new STLLoader().parse(buf)
        drop()
        const solid = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: '#d9a441', roughness: 0.5, metalness: 0.1 }))
        solid.name = 'solid'
        const edges = new THREE.LineSegments(new THREE.EdgesGeometry(g, 25), new THREE.LineBasicMaterial({ color: '#ffcf6b' }))
        model.current = new THREE.Group().add(solid, edges)
        model.current.visible = shown.model
        solid.visible = !shown.scan
        w.scene.add(model.current)
        w.render()
      })
      .catch(() => {})
    return () => {
      stopped = true
    }
    // shown.model is applied by the effect below; reloading on a toggle would refetch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jobId, snapshot?.n, snapshot?.hasModel])

  // Visibility, pose and colours.
  useEffect(() => {
    const w = world.current!
    const mesh = scan.current
    if (model.current) {
      model.current.visible = shown.model
      model.current.getObjectByName('solid')!.visible = !shown.scan
    }
    if (!mesh) return w.render()
    mesh.visible = shown.scan
    mesh.matrix.copy(poseMatrix(snapshot?.scanPose ?? null))
    const pose = JSON.stringify(snapshot?.scanPose ?? null)
    if (pose !== framedPose.current) {
      framedPose.current = pose
      frame()
    }
    const colors = mesh.geometry.getAttribute('color') as THREE.BufferAttribute
    const paint = (d: Float32Array | null) => {
      const c = new THREE.Color()
      const range = Math.max(0.05, 3 * (snapshot?.tolerance ?? 0.1))
      for (let i = 0; i < colors.count; i++) (d ? deviationColor(d[i], range, c) : c.copy(GREY)).toArray(colors.array, i * 3)
      colors.needsUpdate = true
      w.render()
    }
    if (!shown.deviation || !snapshot?.hasModel) return paint(null)
    const key = String(snapshot.n)
    const cached = deviations.current.get(key)
    if (cached) return paint(cached)
    let stopped = false
    setBusy(t.deviationBusy)
    fetch(`/api/jobs/${encodeURIComponent(jobId)}/snapshots/${snapshot.n}/deviation.bin`)
      .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(String(r.status)))))
      .then((buf) => {
        const d = new Float32Array(buf)
        if (d.length !== colors.count) throw new Error('deviation does not match the scan')
        deviations.current.set(key, d)
        if (!stopped) paint(d)
      })
      .catch(() => !stopped && paint(null))
      .finally(() => !stopped && setBusy(null))
    return () => {
      // Scrubbed away before the map came: its label goes with it.
      stopped = true
      setBusy(null)
    }
  }, [jobId, snapshot, shown, scanReady])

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
      group.traverse((o) => (o as THREE.Mesh).geometry?.dispose())
      w.render()
    }
  }, [measure, probe])

  // Note pins ride on the scan mesh, so its pose moves them with it.
  useEffect(() => {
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
    mesh.add(group)
    w.render()
    return () => {
      mesh.remove(group)
      group.traverse((o) => (o as THREE.Mesh).geometry?.dispose())
      w.render()
    }
  }, [markers, scanReady])

  const range = Math.max(0.05, 3 * (snapshot?.tolerance ?? 0.1))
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
  const choose = (next: typeof tool) => {
    setTool(tool === next ? 'none' : next)
    if (next !== 'distance') setMeasure([])
    if (next !== 'probe') setProbe(null)
  }
  return (
    <div className={`viewer${onPick || tool !== 'none' ? ' picking' : ''}`}>
      <div ref={host} className="viewer-canvas" />
      <div ref={cubeHost} className="view-cube" title={t.cubeHint} />
      <div ref={overlay} className="viewer-labels">
        {labels.map((l) => (
          <div key={l.key} className="measure-label" data-x={l.at.x} data-y={l.at.y} data-z={l.at.z}>
            {l.text}
          </div>
        ))}
      </div>
      {busy && <div className="viewer-busy">{busy}</div>}
      <div className="viewer-tools">
        <button onClick={() => frame()}>{t.fitView}</button>
        <button className={projection === 'ortho' ? 'active' : ''} onClick={() => setProjection(projection === 'ortho' ? 'perspective' : 'ortho')} title={t.tools.projectionHint}>
          {projection === 'ortho' ? t.tools.ortho : t.tools.perspective}
        </button>
        {VIEWS.map((v) => (
          <button key={v.key} onClick={() => look(v.dir)}>
            {t.tools.views[v.key]}
          </button>
        ))}
        <span className="sep" />
        <button className={tool === 'distance' ? 'active' : ''} onClick={() => choose('distance')} title={t.tools.distanceHint}>
          {t.tools.distance}
        </button>
        <button className={tool === 'probe' ? 'active' : ''} onClick={() => choose('probe')} title={t.tools.probeHint}>
          {t.tools.probe}
        </button>
        {(measure.length > 0 || probe) && (
          <button
            onClick={() => {
              setMeasure([])
              setProbe(null)
            }}
          >
            {t.tools.clear}
          </button>
        )}
      </div>
      {tool !== 'none' && !onPick && <div className="viewer-hint tool-hint">{tool === 'distance' ? (measure.length === 1 ? t.tools.secondPoint : t.tools.firstPoint) : t.tools.probeHint}</div>}
      {snapshot && !snapshot.hasModel && <div className="viewer-hint">{t.noModel}</div>}
      {shown.deviation && snapshot?.hasModel && (
        <div className="legend">
          <span>−{range.toFixed(2)}</span>
          <div className="legend-bar" />
          <span>+{range.toFixed(2)}</span>
          <small>{t.legend(range.toFixed(2))}</small>
        </div>
      )}
    </div>
  )
}
