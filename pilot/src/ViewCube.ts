// SPDX-License-Identifier: AGPL-3.0-only
// The view cube in the 3D view's corner: it turns with the camera, shows the
// X, Y and Z axes, lights up the face, edge or corner under the mouse, and a
// click there turns the camera to look from it — a face straight on, an edge
// between two faces, a corner from three. Dragging it orbits the camera. Its
// own small renderer and scene; it only reads the main camera.
import * as THREE from 'three'

export interface FaceLabels {
  px: string
  nx: string
  py: string
  ny: string
  pz: string
  nz: string
}

function labelTexture(text: string): THREE.CanvasTexture {
  const c = document.createElement('canvas')
  c.width = c.height = 128
  const g = c.getContext('2d')!
  g.fillStyle = '#2a2f36'
  g.fillRect(0, 0, 128, 128)
  g.strokeStyle = '#4a515a'
  g.lineWidth = 6
  g.strokeRect(3, 3, 122, 122)
  g.fillStyle = '#d6dade'
  g.font = `bold ${text.length > 6 ? 21 : 26}px system-ui, sans-serif`
  g.textAlign = 'center'
  g.textBaseline = 'middle'
  g.fillText(text, 64, 64)
  const t = new THREE.CanvasTexture(c)
  t.colorSpace = THREE.SRGBColorSpace
  return t
}

function axisLabel(text: string, color: string): THREE.Sprite {
  const c = document.createElement('canvas')
  c.width = c.height = 64
  const g = c.getContext('2d')!
  g.fillStyle = color
  g.font = 'bold 44px system-ui, sans-serif'
  g.textAlign = 'center'
  g.textBaseline = 'middle'
  g.fillText(text, 32, 34)
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), depthTest: false }))
  s.scale.setScalar(0.32)
  return s
}

/** The direction a click on the cube's surface (in its own coordinates, ±0.5) asks for. */
export function directionAt(p: THREE.Vector3): THREE.Vector3 {
  const snap = (v: number) => (v > 0.3 ? 1 : v < -0.3 ? -1 : 0)
  return new THREE.Vector3(snap(p.x), snap(p.y), snap(p.z))
}

/** The part of the cube's surface a direction names, as a box to light up: a face's
 *  middle, an edge's strip or a corner's block, a hair outside the surface. */
export function regionBox(d: THREE.Vector3): { center: THREE.Vector3; size: THREE.Vector3 } {
  const axis = (v: number) => (v === 0 ? { c: 0, s: 0.6 } : { c: v * 0.405, s: 0.21 })
  const [x, y, z] = [axis(d.x), axis(d.y), axis(d.z)]
  return { center: new THREE.Vector3(x.c, y.c, z.c), size: new THREE.Vector3(x.s, y.s, z.s) }
}

/** A drag of this many pixels is a turn, not a click. */
const DRAG_PX = 4

export function createViewCube(
  host: HTMLElement,
  labels: FaceLabels,
  onLook: (dir: THREE.Vector3) => void,
  onOrbit: (dx: number, dy: number) => void,
  requestRender: () => void,
) {
  const size = host.clientWidth || 140
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true })
  renderer.setPixelRatio(window.devicePixelRatio)
  renderer.setSize(size, size)
  host.appendChild(renderer.domElement)
  const scene = new THREE.Scene()
  const camera = new THREE.OrthographicCamera(-1.12, 1.12, 1.12, -1.12, 0.1, 20)

  // Built y-up, as BoxGeometry lays its labels, then turned so its y is the world's z:
  // every side label then reads upright. BoxGeometry's faces are +x, −x, +y, −y, +z, −z
  // in its own frame, i.e. world +x, −x, +z, −z, −y, +y once turned.
  const faces = [labels.px, labels.nx, labels.pz, labels.nz, labels.ny, labels.py].map((l) => new THREE.MeshBasicMaterial({ map: labelTexture(l) }))
  const cube = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), faces)
  const body = new THREE.Group().add(cube, new THREE.LineSegments(new THREE.EdgesGeometry(cube.geometry), new THREE.LineBasicMaterial({ color: '#5c646e' })))
  body.rotation.x = Math.PI / 2
  scene.add(body)
  // The axes from the cube's front-left-bottom corner, as a CAD's triad.
  const o = new THREE.Vector3(-0.5, -0.5, -0.5)
  const axes: [THREE.Vector3, string, string][] = [
    [new THREE.Vector3(1, 0, 0), '#e0473a', 'X'],
    [new THREE.Vector3(0, 1, 0), '#2fb36b', 'Y'],
    [new THREE.Vector3(0, 0, 1), '#4f8ff7', 'Z'],
  ]
  for (const [dir, color, name] of axes) {
    const arrow = new THREE.ArrowHelper(dir, o, 0.98, color, 0.16, 0.09)
    ;(arrow.line.material as THREE.Material).depthTest = false
    ;(arrow.cone.material as THREE.Material).depthTest = false
    arrow.renderOrder = 5
    scene.add(arrow)
    const label = axisLabel(name, color)
    label.position.copy(o).addScaledVector(dir, 1.14)
    label.renderOrder = 6
    scene.add(label)
  }

  /** Turns with the main camera: seen from the same direction, the same way up. */
  const render = (main: THREE.Camera, target: THREE.Vector3) => {
    const dir = main.position.clone().sub(target).normalize()
    camera.position.copy(dir.multiplyScalar(6))
    camera.up.copy(main.up)
    camera.lookAt(0, 0, 0)
    renderer.render(scene, camera)
  }

  // The region under the mouse, lit; drawn over the cube (only the faces in front can be under the mouse).
  const glow = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial({ color: '#d9a441', transparent: true, opacity: 0.6, depthTest: false, depthWrite: false }))
  glow.visible = false
  glow.renderOrder = 2
  scene.add(glow)
  let lit = ''
  const under = (e: PointerEvent) => {
    const r = renderer.domElement.getBoundingClientRect()
    const ray = new THREE.Raycaster()
    ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera)
    const hit = ray.intersectObject(cube, false)[0]
    return hit ? directionAt(hit.point) : null
  }
  const light = (d: THREE.Vector3 | null) => {
    const key = d ? d.toArray().join(',') : ''
    if (key === lit) return
    lit = key
    glow.visible = Boolean(d)
    if (d) {
      const { center, size } = regionBox(d)
      glow.position.copy(center)
      glow.scale.copy(size)
    }
    requestRender()
  }

  // A press then a release in place is a click; a press then a move turns the camera.
  const el = renderer.domElement
  let press: { x: number; y: number; last: { x: number; y: number }; dragging: boolean } | null = null
  const onDown = (e: PointerEvent) => {
    press = { x: e.clientX, y: e.clientY, last: { x: e.clientX, y: e.clientY }, dragging: false }
    el.setPointerCapture(e.pointerId)
  }
  const onMove = (e: PointerEvent) => {
    if (!press) return light(under(e))
    if (!press.dragging && Math.hypot(e.clientX - press.x, e.clientY - press.y) > DRAG_PX) {
      press.dragging = true
      el.style.cursor = 'grabbing'
      light(null)
    }
    if (press.dragging) {
      onOrbit(e.clientX - press.last.x, e.clientY - press.last.y)
      press.last = { x: e.clientX, y: e.clientY }
    }
  }
  const onUp = (e: PointerEvent) => {
    if (press && !press.dragging) {
      const d = under(e)
      if (d) onLook(d)
    }
    press = null
    el.style.cursor = ''
    el.releasePointerCapture(e.pointerId)
    light(under(e))
  }
  const onLeave = () => {
    if (!press) light(null)
  }
  el.addEventListener('pointerdown', onDown)
  el.addEventListener('pointermove', onMove)
  el.addEventListener('pointerup', onUp)
  el.addEventListener('pointerleave', onLeave)

  return {
    render,
    dispose: () => {
      el.removeEventListener('pointerdown', onDown)
      el.removeEventListener('pointermove', onMove)
      el.removeEventListener('pointerup', onUp)
      el.removeEventListener('pointerleave', onLeave)
      renderer.dispose()
      // Its own WebGL context: let it go now, the browser keeps only a few.
      renderer.forceContextLoss()
      host.removeChild(renderer.domElement)
    },
  }
}
