// SPDX-License-Identifier: AGPL-3.0-only
// The view cube in the 3D view's corner: it turns with the camera, shows the
// X, Y and Z axes, and a click on it turns the camera to look from there — a
// face straight on, an edge between two faces, a corner from three. Its own
// small renderer and scene; it only reads the main camera.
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

export function createViewCube(host: HTMLElement, labels: FaceLabels, onLook: (dir: THREE.Vector3) => void) {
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

  const onClick = (e: MouseEvent) => {
    const r = renderer.domElement.getBoundingClientRect()
    const ray = new THREE.Raycaster()
    ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera)
    const hit = ray.intersectObject(cube, false)[0]
    if (hit) onLook(directionAt(hit.point))
  }
  renderer.domElement.addEventListener('click', onClick)

  return {
    render,
    dispose: () => {
      renderer.domElement.removeEventListener('click', onClick)
      renderer.dispose()
      host.removeChild(renderer.domElement)
    },
  }
}
