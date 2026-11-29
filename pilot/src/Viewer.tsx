// SPDX-License-Identifier: AGPL-3.0-only
// The 3D view: the scan (grey, or coloured by its deviation from the model),
// and the selected snapshot's model. Its camera is the person's own: loading a
// new snapshot never moves it. Renders only when something changed.
import { useEffect, useRef, useState } from 'react'
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js'
import { t } from './locale.ts'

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
  const world = useRef<{ render: () => void; scene: THREE.Scene; camera: THREE.PerspectiveCamera; controls: OrbitControls } | null>(null)
  const scan = useRef<THREE.Mesh | null>(null)
  // The model as its CAD edges over the scan, and as a solid when the scan is
  // hidden: a solid lying on the scan's surface z-fights with it.
  const model = useRef<THREE.Group | null>(null)
  const deviations = useRef(new Map<string, Float32Array>())
  const [scanReady, setScanReady] = useState(0)
  /** The scan's pose the camera was last framed on: an alignment moves the scan, and the view follows it once. */
  const framedPose = useRef<string | null>(null)
  const frame = () => {
    const w = world.current
    const mesh = scan.current
    if (!w || !mesh?.geometry.boundingSphere) return
    const { center, radius } = mesh.geometry.boundingSphere.clone().applyMatrix4(mesh.matrix)
    w.controls.target.copy(center)
    w.camera.position.copy(center).add(new THREE.Vector3(1, -1.4, 0.9).normalize().multiplyScalar(radius * 3.2))
    w.camera.near = radius / 100
    w.camera.far = radius * 100
    w.camera.updateProjectionMatrix()
    w.controls.update()
    w.render()
  }
  const [busy, setBusy] = useState<string | null>(null)

  // The scene, once.
  useEffect(() => {
    const el = host.current!
    const renderer = new THREE.WebGLRenderer({ antialias: true })
    renderer.setPixelRatio(window.devicePixelRatio)
    el.appendChild(renderer.domElement)
    const scene = new THREE.Scene()
    scene.background = new THREE.Color('#15171a')
    const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 10_000)
    camera.up.set(0, 0, 1)
    camera.position.set(100, -140, 90)
    scene.add(new THREE.HemisphereLight(0xffffff, 0x30343a, 1.6))
    const key = new THREE.DirectionalLight(0xffffff, 1.6)
    camera.add(key)
    key.position.set(1, 1, 2)
    scene.add(camera)
    const controls = new OrbitControls(camera, renderer.domElement)
    let queued = false
    const render = () => {
      if (queued) return
      queued = true
      requestAnimationFrame(() => {
        queued = false
        renderer.render(scene, camera)
      })
    }
    controls.addEventListener('change', render)
    // A click that did not move the view picks a point on the scan.
    let down: { x: number; y: number } | null = null
    const onDown = (e: PointerEvent) => (down = { x: e.clientX, y: e.clientY })
    const onUp = (e: PointerEvent) => {
      const mesh = scan.current
      if (!pick.current || !down || !mesh || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4) return
      const r = renderer.domElement.getBoundingClientRect()
      const ray = new THREE.Raycaster()
      ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera)
      const hit = ray.intersectObject(mesh, false)[0]
      if (!hit?.face) return
      const p = mesh.worldToLocal(hit.point.clone())
      pick.current([p.x, p.y, p.z], [hit.face.normal.x, hit.face.normal.y, hit.face.normal.z])
    }
    renderer.domElement.addEventListener('pointerdown', onDown)
    renderer.domElement.addEventListener('pointerup', onUp)
    const resize = () => {
      const { clientWidth: w, clientHeight: h } = el
      renderer.setSize(w, h)
      camera.aspect = w / Math.max(1, h)
      camera.updateProjectionMatrix()
      render()
    }
    const observer = new ResizeObserver(resize)
    observer.observe(el)
    world.current = { render, scene, camera, controls }
    return () => {
      observer.disconnect()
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
  return (
    <div className={`viewer${onPick ? ' picking' : ''}`}>
      <div ref={host} className="viewer-canvas" />
      {busy && <div className="viewer-busy">{busy}</div>}
      <button className="viewer-fit" onClick={frame}>
        {t.fitView}
      </button>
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
