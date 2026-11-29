// SPDX-License-Identifier: AGPL-3.0-only
// node --test pilot/src/ViewCube.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as THREE from 'three'
import { directionAt, regionBox, type FaceLabels } from './ViewCube.ts'

const LABELS: FaceLabels = { px: 'RIGHT', nx: 'LEFT', py: 'BACK', ny: 'FRONT', pz: 'TOP', nz: 'BOTTOM' }
const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z)
const key = (d: THREE.Vector3) => d.toArray().join(',')

/** The cube as createViewCube builds it: a y-up box turned so its y is the world's z, labels in its order. */
function cube(): { mesh: THREE.Mesh; labels: string[] } {
  const labels = [LABELS.px, LABELS.nx, LABELS.pz, LABELS.nz, LABELS.ny, LABELS.py]
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), labels.map(() => new THREE.MeshBasicMaterial()))
  const body = new THREE.Group().add(mesh)
  body.rotation.x = Math.PI / 2
  body.updateMatrixWorld(true)
  return { mesh, labels }
}

/** The cube's camera, seen from `dir` with Z up, as its render() places it. */
function cameraFrom(dir: THREE.Vector3, up = v(0, 0, 1)): THREE.OrthographicCamera {
  const c = new THREE.OrthographicCamera(-1.12, 1.12, 1.12, -1.12, 0.1, 20)
  c.position.copy(dir.clone().normalize().multiplyScalar(6))
  c.up.copy(up)
  c.lookAt(0, 0, 0)
  c.updateMatrixWorld(true)
  return c
}

function hitAt(mesh: THREE.Mesh, cam: THREE.Camera, x: number, y: number) {
  const ray = new THREE.Raycaster()
  ray.setFromCamera(new THREE.Vector2(x, y), cam)
  return ray.intersectObject(mesh, false)[0]
}

test('a point on the surface snaps to a face, an edge or a corner', () => {
  assert.equal(key(directionAt(v(0.5, 0, 0))), '1,0,0')
  assert.equal(key(directionAt(v(0.1, -0.2, -0.5))), '0,0,-1')
  assert.equal(key(directionAt(v(0.5, 0.45, 0.1))), '1,1,0')
  assert.equal(key(directionAt(v(-0.5, -0.4, 0.31))), '-1,-1,1')
  // The band edge: 0.3 itself still belongs to the face's middle.
  assert.equal(key(directionAt(v(0.5, 0.3, -0.3))), '1,0,0')
  assert.equal(key(directionAt(v(0.5, 0.3001, 0))), '1,1,0')
})

test('the lit box of each region covers it and stays a hair outside the surface', () => {
  const face = regionBox(v(0, 0, 1))
  assert.deepEqual(face.center.toArray(), [0, 0, 0.405])
  assert.deepEqual(face.size.toArray(), [0.6, 0.6, 0.21])
  const edge = regionBox(v(-1, 1, 0))
  assert.deepEqual(edge.center.toArray(), [-0.405, 0.405, 0])
  assert.deepEqual(edge.size.toArray(), [0.21, 0.21, 0.6])
  const corner = regionBox(v(1, -1, -1))
  assert.deepEqual(corner.center.toArray(), [0.405, -0.405, -0.405])
  // Out along each named axis the box reaches past ±0.5, and inward to the 0.3 band where the next region starts.
  for (const c of corner.center.toArray()) {
    assert.ok(Math.abs(c) + 0.21 / 2 > 0.5)
    assert.ok(Math.abs(Math.abs(c) - 0.21 / 2 - 0.3) < 1e-12)
  }
})

test('seen straight on, the middle of each face is the face it is labelled as', () => {
  const { mesh, labels } = cube()
  const sides: [THREE.Vector3, string, THREE.Vector3?][] = [
    [v(1, 0, 0), LABELS.px],
    [v(-1, 0, 0), LABELS.nx],
    [v(0, 1, 0), LABELS.py],
    [v(0, -1, 0), LABELS.ny],
    // Looking straight down or up, Z cannot be the camera's up: Y is.
    [v(0, 0, 1), LABELS.pz, v(0, 1, 0)],
    [v(0, 0, -1), LABELS.nz, v(0, 1, 0)],
  ]
  for (const [dir, label, up] of sides) {
    const hit = hitAt(mesh, cameraFrom(dir, up), 0, 0)
    assert.ok(hit, `a hit from ${key(dir)}`)
    assert.equal(key(directionAt(hit.point)), key(dir), `direction from ${key(dir)}`)
    assert.equal(labels[hit.face!.materialIndex], label, `label seen from ${key(dir)}`)
  }
})

test('from the front-right-top corner, the middle of the picture is that corner', () => {
  const { mesh } = cube()
  const hit = hitAt(mesh, cameraFrom(v(1, -1, 1)), 0.01, 0.01)
  assert.equal(key(directionAt(hit.point)), '1,-1,1')
})

test('swept from a corner, the cube shows three faces, nine edges and seven corners, each hit inside its lit box', () => {
  const { mesh } = cube()
  const cam = cameraFrom(v(1, -1, 1))
  const seen = new Set<string>()
  const N = 160
  for (let i = 0; i <= N; i++)
    for (let j = 0; j <= N; j++) {
      const hit = hitAt(mesh, cam, (i / N) * 2 - 1, (j / N) * 2 - 1)
      if (!hit) continue
      const d = directionAt(hit.point)
      seen.add(key(d))
      // Only the faces turned to the camera can be hit.
      assert.ok(d.x > 0 || d.y < 0 || d.z > 0, `hidden region ${key(d)}`)
      const { center, size } = regionBox(d)
      const box = new THREE.Box3().setFromCenterAndSize(center, size).expandByScalar(1e-6)
      assert.ok(box.containsPoint(hit.point), `${hit.point.toArray()} outside the box of ${key(d)}`)
    }
  const count = (n: number) => [...seen].filter((s) => s.split(',').filter((c) => c !== '0').length === n).length
  assert.deepEqual([count(1), count(2), count(3)], [3, 9, 7])
  assert.ok(!seen.has('-1,1,-1'), 'the far corner is hidden')
})
