// SPDX-License-Identifier: AGPL-3.0-only
// The scan picked to be sent, in 3D before it is queued: turn it to see what to say in the brief. Or, from `url`, a job's
// scan as the server meshes it for the viewer (scan.bin), for its restart.
import { useEffect, useRef, useState } from 'react'
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { t } from './locale.ts'
import { navigate } from './navigation.ts'
import { readStl } from './scanCheck.ts'

export function ScanPreview({ file, url }: { file?: File; url?: string }) {
  const host = useRef<HTMLDivElement>(null)
  const [state, setState] = useState<'loading' | 'shown' | 'none'>('loading')
  useEffect(() => {
    const el = host.current!
    let gone = false
    setState('loading')
    const renderer = new THREE.WebGLRenderer({ antialias: true })
    renderer.setPixelRatio(window.devicePixelRatio)
    el.appendChild(renderer.domElement)
    const scene = new THREE.Scene()
    scene.background = new THREE.Color('#1a1d22')
    const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 1e5)
    camera.up.set(0, 0, 1)
    // The key light rides on the camera, as in the job's view.
    const key = new THREE.DirectionalLight(0xffffff, 1.6)
    key.position.set(1, 1, 2)
    camera.add(key)
    scene.add(camera, new THREE.HemisphereLight(0xffffff, 0x30343a, 1.4))
    const controls = new OrbitControls(camera, renderer.domElement)
    const leaveNavigation = navigate(controls, renderer.domElement, (dx, dy) => {
      // shortcut: internals of three r180, as in navigation.ts.
      const own = controls as unknown as { _rotateLeft(angle: number): void; _rotateUp(angle: number): void }
      const k = (2 * Math.PI) / Math.max(1, el.clientHeight)
      own._rotateLeft(dx * k)
      own._rotateUp(dy * k)
      controls.update()
    })
    const draw = () => renderer.render(scene, camera)
    controls.addEventListener('change', draw)
    const fit = () => {
      const w = el.clientWidth
      const h = el.clientHeight
      if (!w || !h) return
      renderer.setSize(w, h)
      camera.aspect = w / h
      camera.updateProjectionMatrix()
      draw()
    }
    const resized = new ResizeObserver(fit)
    resized.observe(el)
    const geometry = new THREE.BufferGeometry()
    const material = new THREE.MeshStandardMaterial({ color: '#4a90b0', roughness: 0.6, metalness: 0.1 })
    // shortcut: read on the main thread (a 75 MB STL holds it a fraction of a second) and STL only, as the scan check; move to the check's worker if it stutters.
    const read: Promise<boolean> = url
      ? fetch(url)
          .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(String(r.status)))))
          .then((buf) => {
            // scan.bin: vertex and index counts, then the positions, then the indices (as scanWorker reads it).
            const [vertices, indices] = new Uint32Array(buf, 0, 2)
            if (!vertices || !indices) return false
            geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(buf, 8, vertices * 3), 3))
            geometry.setIndex(new THREE.BufferAttribute(new Uint32Array(buf, 8 + vertices * 12, indices), 1))
            return true
          })
      : file!.arrayBuffer().then((buf) => {
          const tri = file!.name.toLowerCase().endsWith('.stl') ? readStl(buf) : null
          if (!tri?.length) return false
          geometry.setAttribute('position', new THREE.BufferAttribute(tri, 3))
          return true
        })
    read.then((ok) => {
      if (gone) return
      if (!ok) return setState('none')
      geometry.computeVertexNormals()
      geometry.computeBoundingSphere()
      const { center, radius } = geometry.boundingSphere!
      scene.add(new THREE.Mesh(geometry, material))
      controls.target.copy(center)
      camera.position.copy(center).add(new THREE.Vector3(1, -1.4, 0.9).normalize().multiplyScalar(radius * 2.8))
      camera.near = radius / 100
      camera.far = radius * 100
      camera.updateProjectionMatrix()
      controls.update()
      setState('shown')
      draw()
    }, () => !gone && setState('none'))
    return () => {
      gone = true
      resized.disconnect()
      leaveNavigation()
      controls.dispose()
      geometry.dispose()
      material.dispose()
      renderer.dispose()
      renderer.domElement.remove()
    }
  }, [file, url])
  return (
    <div className="scan-preview" ref={host} title={t.addScan.previewHint}>
      {state !== 'shown' && <span className="muted small">{state === 'loading' ? t.addScan.previewLoading : t.addScan.previewNone}</span>}
    </div>
  )
}
