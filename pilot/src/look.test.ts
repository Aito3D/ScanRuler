// SPDX-License-Identifier: AGPL-3.0-only
// node --test pilot/src/look.test.ts
// makeEnvironment needs a WebGLRenderer, so it is left to the browser checks.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as THREE from 'three'
import { modelGroup } from './layers.ts'
import { applyLighting, applyLook, COLORS, DEFAULT_LOOK, LIGHTINGS, MATERIALS, STYLES, type Look } from './look.ts'

function model() {
  const faces = new THREE.BoxGeometry(10, 10, 10)
  const lines = new THREE.EdgesGeometry(faces)
  const m = modelGroup(faces, lines)
  return {
    m,
    solid: m.getObjectByName('solid') as THREE.Mesh<THREE.BufferGeometry, THREE.MeshPhysicalMaterial>,
    edges: m.getObjectByName('edges') as THREE.LineSegments<THREE.BufferGeometry, THREE.LineBasicMaterial>,
    hidden: m.getObjectByName('hiddenEdges') as THREE.LineSegments<THREE.BufferGeometry, THREE.LineDashedMaterial>,
  }
}
const look = (o: Partial<Look>): Look => ({ ...DEFAULT_LOOK, ...o })
const shown = (x: ReturnType<typeof model>) => [x.solid.visible, x.edges.visible, x.hidden.visible]

test('each visual style shows the faces, the edges and the hidden edges it names', () => {
  const want: Record<string, boolean[]> = {
    shaded: [true, false, false],
    shadedEdges: [true, true, false],
    shadedHidden: [true, true, true],
    transparent: [true, true, true],
    wireframe: [false, true, false],
  }
  assert.deepEqual(Object.keys(want).sort(), [...STYLES].sort())
  for (const style of STYLES) {
    const x = model()
    applyLook(x.m, look({ style }), true)
    assert.deepEqual(shown(x), want[style], style)
  }
})

test('over the scan only the edges show, bright, whatever the style', () => {
  for (const style of STYLES) {
    const x = model()
    applyLook(x.m, look({ style }), false)
    assert.deepEqual(shown(x), [false, true, false], style)
    assert.equal(x.edges.material.color.getHexString(), 'ffcf6b', style)
  }
})

test('see-through faces neither hide nor write depth; solid ones do', () => {
  const x = model()
  applyLook(x.m, look({ style: 'transparent' }), true)
  assert.deepEqual([x.solid.material.transparent, x.solid.material.opacity, x.solid.material.depthWrite], [true, 0.35, false])
  assert.equal(x.hidden.material.color.getHexString(), 'ffcf6b')
  applyLook(x.m, look({ style: 'shadedHidden' }), true)
  assert.deepEqual([x.solid.material.transparent, x.solid.material.opacity, x.solid.material.depthWrite], [false, 1, true])
  assert.equal(x.hidden.material.color.getHexString(), 'c9ced4')
})

test('the model opacity fades the faces, on top of the see-through style', () => {
  const x = model()
  applyLook(x.m, look({ style: 'shaded' }), true, 0.5)
  assert.deepEqual([x.solid.material.transparent, x.solid.material.opacity, x.solid.material.depthWrite], [true, 0.5, false])
  applyLook(x.m, look({ style: 'transparent' }), true, 0.5)
  assert.equal(x.solid.material.opacity, 0.175)
})

test('a material preset sets its physical values; a colour paints over its own and darkens the edge', () => {
  for (const [name, p] of Object.entries(MATERIALS)) {
    const x = model()
    applyLook(x.m, look({ material: name as Look['material'] }), true)
    const mat = x.solid.material
    assert.deepEqual([mat.metalness, mat.roughness, mat.clearcoat], [p.metalness, p.roughness, p.clearcoat], name)
    assert.equal(mat.color.getHexString(), new THREE.Color(p.color).getHexString(), name)
    assert.equal(x.edges.material.color.getHexString(), new THREE.Color(p.edge).getHexString(), `${name} edge`)
  }
  const x = model()
  applyLook(x.m, look({ material: 'steel', color: 'red' }), true)
  assert.equal(x.solid.material.color.getHexString(), new THREE.Color(COLORS.red).getHexString())
  assert.equal(x.solid.material.metalness, MATERIALS.steel.metalness, 'paint keeps the finish')
  assert.equal(x.edges.material.color.getHexString(), new THREE.Color(COLORS.red).multiplyScalar(0.3).getHexString())
  // On a dark paint the edge goes light instead, or it would vanish.
  applyLook(x.m, look({ color: 'black' }), true)
  assert.equal(x.edges.material.color.getHexString(), '9aa1a8')
  // A colour this build no longer knows (from an older saved look) falls back to the material's own.
  applyLook(x.m, look({ material: 'clay', color: 'purple' as Look['color'] }), true)
  assert.equal(x.solid.material.color.getHexString(), new THREE.Color(MATERIALS.clay.color).getHexString())
})

test('a group without its solid or edges is left alone', () => {
  const g = new THREE.Group()
  applyLook(g, DEFAULT_LOOK, true)
  assert.equal(g.children.length, 0)
})

test('each lighting preset sets the environment, the sky and the key light', () => {
  const scene = new THREE.Scene()
  const hemi = new THREE.HemisphereLight()
  const key = new THREE.DirectionalLight()
  const seen = new Set<string>()
  for (const p of LIGHTINGS) {
    applyLighting(scene, hemi, key, p)
    for (const v of [scene.environmentIntensity, hemi.intensity, key.intensity]) assert.ok(Number.isFinite(v) && v > 0, p)
    seen.add([scene.environmentIntensity, hemi.intensity, key.intensity].join())
  }
  assert.equal(seen.size, LIGHTINGS.length, 'every preset differs')
  applyLighting(scene, hemi, key, 'contrast')
  assert.ok(key.intensity > hemi.intensity * 5, 'contrast is a strong key over a dim sky')
})
