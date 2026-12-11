// SPDX-License-Identifier: AGPL-3.0-only
// The 3D view's world, made once per view and outside React: the renderer, the
// two cameras, the lights, the orbit controls, the draw (one picture, either side
// of a curtain, or two side by side), labels that follow their 3D points, and
// clicks that did not move the view. Draws only when asked.
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { t } from './locale.ts'
import { makeEnvironment } from './look.ts'
import { navigate } from './navigation.ts'
import { createViewCube } from './ViewCube.ts'

export const FOV = 40

export type CompareMode = 'overlay' | 'curtain' | 'side'

/** The ray through a point of the view, in the picture it falls in. */
export interface Cast {
  ray: THREE.Raycaster
  /** Which picture of two was clicked, or null when one is shown. */
  side: 'scan' | 'model' | null
  /** The size of a screen pixel at the point looked at, in model units. */
  perPixel: number
}

/** A click that did not move the view. */
export interface Click extends Cast {
  event: PointerEvent
}

export interface World {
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
  /** Brings the active camera to `pos` looking at `target` (and to `zoom`) over `ms`, swinging about the
   *  point looked at so it never cuts through the part. Instant when `ms` is 0 or reduced motion is asked. */
  glide: (pos: THREE.Vector3, target: THREE.Vector3, ms: number, zoom?: number) => void
  dispose: () => void
}

/** What the world reads from the view each time it draws or is clicked. */
export interface WorldHooks {
  scan: () => THREE.Mesh | null
  model: () => THREE.Group | null
  pass: () => { mode: CompareMode; split: number; both: boolean }
  /** The labels' layer: each child carries its 3D point in data-x/y/z (data-local: on the scan's pose). */
  overlay: () => HTMLElement | null
  /** Shows the model as a solid (true) or as the view wants it (false), for the model's own picture. */
  solid: (m: THREE.Group, on: boolean) => void
  /** The view cube asks to look from `dir`. */
  look: (dir: THREE.Vector3) => void
  click: (c: Click) => void
  /** The pointer moved over the view, no button down (null: it left), at most once a frame. */
  hover?: (c: Cast | null) => void
}

export function createWorld(el: HTMLElement, cubeEl: HTMLElement, hooks: WorldHooks): World {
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
  // The controls pan and zoom; turning is ours (orbit below), since theirs stops at the poles.
  controls.enableRotate = false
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
    const mesh = hooks.scan()
    for (const el of Array.from(hooks.overlay()?.children ?? []) as HTMLElement[]) {
      const world = new THREE.Vector3(Number(el.dataset.x), Number(el.dataset.y), Number(el.dataset.z))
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
  let gliding = 0
  /** Turns the camera about the point looked at, about the screen's own axes: no fixed up, so no pole
   *  to stop at. The camera's up turns with it, so the controls' lookAt keeps the same tilt. */
  const orbit = (dx: number, dy: number, perPixel = 0.012) => {
    cancelAnimationFrame(gliding)
    camera.updateMatrixWorld()
    const right = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0)
    const up = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 1)
    const q = new THREE.Quaternion().setFromAxisAngle(up, -dx * perPixel).premultiply(new THREE.Quaternion().setFromAxisAngle(right, -dy * perPixel))
    camera.position.sub(controls.target).applyQuaternion(q).add(controls.target)
    camera.up.applyQuaternion(q)
    controls.update()
    render()
  }
  /** The hand's turn, in pixels dragged: the view's height is one full turn, as the orbit controls had it. */
  const turn = (dx: number, dy: number) => orbit(dx, dy, (2 * Math.PI) / Math.max(1, renderer.domElement.clientHeight))
  const leaveNavigation = navigate(controls, renderer.domElement, turn)
  const cube = createViewCube(cubeEl, t.cube, (dir) => hooks.look(dir), orbit, () => render())
  /** Shows only the scan, only the model (as a solid), or puts back what was shown. */
  const only = (which: 'scan' | 'model') => {
    const s = hooks.scan()!
    const m = hooks.model()!
    const mat = s.material as THREE.Material
    const was = [s.visible, m.visible, mat.visible] as const
    // The model's side hides the scan's surface, not the scan: the note pins it carries stay shown.
    s.visible = which === 'scan' || s.visible
    mat.visible = which === 'scan'
    m.visible = which === 'model'
    // What is drawn on the model alone (a picked face, its measure) stays out of the scan's picture.
    const own = scene.children.filter((o) => o.userData.modelOnly && o.visible)
    for (const o of own) o.visible = which === 'model'
    hooks.solid(m, true)
    return () => {
      ;[s.visible, m.visible, mat.visible] = was
      for (const o of own) o.visible = true
      hooks.solid(m, false)
    }
  }
  const drawNow = () => {
    const { clientWidth: w, clientHeight: h } = el
    const p = hooks.pass()
    const two = p.mode !== 'overlay' && p.both && hooks.scan() && hooks.model()
    // Side by side, the pointer's place in the canvas is not its place in the picture: zoom at the middle.
    controls.zoomToCursor = !(two && p.mode === 'side')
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
  // Frames still queued when the view goes would draw into a disposed renderer.
  let disposed = false
  let renderFrame = 0
  let hoverFrame = 0
  const render = () => {
    if (queued || disposed) return
    queued = true
    renderFrame = requestAnimationFrame(() => {
      queued = false
      drawNow()
    })
  }
  controls.addEventListener('change', render)
  // A hand on the view takes over from any glide under way.
  controls.addEventListener('start', () => cancelAnimationFrame(gliding))
  /** Switches projection keeping what is in view the same size. */
  const project = (mode: 'perspective' | 'ortho') => {
    const target = controls.target
    const half = Math.tan(THREE.MathUtils.degToRad(FOV / 2))
    if (mode === 'ortho' && camera !== ortho) {
      const d = persp.position.distanceTo(target)
      ortho.position.copy(persp.position)
      ortho.quaternion.copy(persp.quaternion)
      ortho.up.copy(persp.up)
      ortho.zoom = 1
      setOrthoHeight(d * half)
      camera = ortho
    } else if (mode === 'perspective' && camera !== persp) {
      const d = orthoHeight / ortho.zoom / half
      persp.position.copy(target).add(ortho.position.clone().sub(target).normalize().multiplyScalar(d))
      persp.up.copy(ortho.up)
      camera = persp
    } else return
    camera.add(key)
    controls.object = camera
    controls.update()
    render()
  }
  /** Glides to look at `target` from `pos`, ending upright: z up, or y up when looking along z. */
  const glide = (pos: THREE.Vector3, target: THREE.Vector3, ms: number, zoom?: number) => {
    const cam = camera
    cancelAnimationFrame(gliding)
    const t0 = controls.target.clone()
    const d0 = cam.position.distanceTo(t0)
    const d1 = pos.distanceTo(target)
    const z0 = cam.zoom
    const z1 = zoom ?? z0
    const along = pos.clone().sub(target).normalize().z
    const up1 = Math.abs(along) > 0.9999 ? new THREE.Vector3(0, Math.sign(along), 0) : new THREE.Vector3(0, 0, 1)
    const q0 = cam.quaternion.clone()
    const q1 = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().lookAt(pos, target, up1))
    const instant = !ms || matchMedia('(prefers-reduced-motion: reduce)').matches
    const start = performance.now()
    const step = () => {
      const k = instant ? 1 : Math.min(1, (performance.now() - start) / ms)
      // A strong ease-out, close to the CSS --ease-out curve: quick to answer, gentle to land.
      const e = 1 - (1 - k) ** 4
      const q = q0.clone().slerp(q1, e)
      controls.target.lerpVectors(t0, target, e)
      cam.up.set(0, 1, 0).applyQuaternion(q)
      cam.position.copy(controls.target).addScaledVector(new THREE.Vector3(0, 0, 1).applyQuaternion(q), THREE.MathUtils.lerp(d0, d1, e))
      cam.zoom = THREE.MathUtils.lerp(z0, z1, e)
      cam.updateProjectionMatrix()
      controls.update()
      render()
      if (k < 1) gliding = requestAnimationFrame(step)
    }
    step()
  }
  // A click that did not move the view.
  let down: { x: number; y: number } | null = null
  let turning: { x: number; y: number } | null = null
  const onDown = (e: PointerEvent) => {
    down = { x: e.clientX, y: e.clientY }
    // Shift and the middle button, or one finger on a touch screen; the middle button alone pans (navigation.ts).
    const turns = e.pointerType === 'touch' ? e.button === 0 : e.button === 1 && e.shiftKey
    turning = turns ? { ...down } : null
  }
  const onTurn = (e: PointerEvent) => {
    if (!turning || e.buttons === 0) {
      turning = null
      return
    }
    turn(e.clientX - turning.x, e.clientY - turning.y)
    turning = { x: e.clientX, y: e.clientY }
  }
  const onUp = (e: PointerEvent) => {
    // The middle button is the view's: it never picks.
    if (e.button === 1 || !down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4) return
    hooks.click({ event: e, ...cast(e) })
  }
  const cast = (e: PointerEvent): Cast => {
    const r = renderer.domElement.getBoundingClientRect()
    const p = hooks.pass()
    const two = p.both && hooks.model()
    // Which picture the point is in, and where in it.
    let x0 = r.left
    let width = r.width
    let side: Click['side'] = null
    if (two && p.mode === 'side') {
      width = r.width / 2
      side = e.clientX - r.left < width ? 'scan' : 'model'
      if (side === 'model') x0 += width
      setAspect(width / Math.max(1, r.height))
    } else if (two && p.mode === 'curtain') side = e.clientX - r.left < r.width * p.split ? 'scan' : 'model'
    const ray = new THREE.Raycaster()
    ray.setFromCamera(new THREE.Vector2(((e.clientX - x0) / width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera)
    if (two && p.mode === 'side') setAspect(aspect)
    const perPixel =
      camera === persp ? (2 * camera.position.distanceTo(controls.target) * Math.tan(THREE.MathUtils.degToRad(FOV / 2))) / r.height : (ortho.top - ortho.bottom) / ortho.zoom / r.height
    return { ray, side, perPixel }
  }
  let hoverQueued = false
  const onMove = (e: PointerEvent) => {
    // Orbiting or panning is not hovering.
    if (!hooks.hover || e.buttons !== 0 || hoverQueued) return
    hoverQueued = true
    hoverFrame = requestAnimationFrame(() => {
      hoverQueued = false
      hooks.hover?.(cast(e))
    })
  }
  const onLeave = () => hooks.hover?.(null)
  renderer.domElement.addEventListener('pointerdown', onDown)
  renderer.domElement.addEventListener('pointerup', onUp)
  renderer.domElement.addEventListener('pointermove', onMove)
  renderer.domElement.addEventListener('pointermove', onTurn)
  renderer.domElement.addEventListener('pointerleave', onLeave)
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
  return {
    render,
    drawNow,
    canvas: renderer.domElement,
    scene,
    persp,
    ortho,
    active: () => camera,
    controls,
    project,
    setOrthoHeight,
    clipPlane: new THREE.Plane(),
    lights: { hemi, key },
    glide,
    dispose: () => {
      disposed = true
      cancelAnimationFrame(gliding)
      cancelAnimationFrame(renderFrame)
      cancelAnimationFrame(hoverFrame)
      observer.disconnect()
      cube.dispose()
      leaveNavigation()
      controls.dispose()
      renderer.dispose()
      renderer.forceContextLoss()
      el.removeChild(renderer.domElement)
    },
  }
}
