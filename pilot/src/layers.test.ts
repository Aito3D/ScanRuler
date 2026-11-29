// SPDX-License-Identifier: AGPL-3.0-only
// node --test pilot/src/layers.test.ts
// originGroup draws its letters on a canvas, so it is left to the browser checks.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as THREE from 'three'
import { litEdge, litFace, modelGroup, pinsGroup } from './layers.ts'

/** Two triangles of face 0 (a square at z=0) and one of face 1 (at z=5). */
function faces() {
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 5, 1, 0, 5, 0, 1, 5], 3))
  g.setIndex([0, 1, 2, 0, 2, 3, 4, 5, 6])
  return { g, faceOf: new Uint32Array([0, 0, 1]) }
}
/** Three segments: two of edge 0, one of edge 1. */
const lines = () => new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 1, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 90], 3))

test('the model is a solid, its edges, and the same edges dashed as hidden lines drawn through it', () => {
  const { g } = faces()
  const l = lines()
  const m = modelGroup(g, l)
  const solid = m.getObjectByName('solid') as THREE.Mesh
  const edges = m.getObjectByName('edges') as THREE.LineSegments
  const hidden = m.getObjectByName('hiddenEdges') as THREE.LineSegments
  assert.equal(solid.geometry, g)
  assert.equal(edges.geometry, l)
  assert.equal(hidden.geometry, l, 'the hidden lines share the edges’ geometry')
  const dashed = hidden.material as THREE.LineDashedMaterial
  assert.equal(dashed.depthTest, false)
  // Dashes scale with the part: a ninetieth of its bounding radius.
  assert.ok(Math.abs(dashed.dashSize - l.boundingSphere!.radius / 90) < 1e-9)
  assert.ok(l.getAttribute('lineDistance'), 'line distances computed for the dashes')
  assert.ok(hidden.renderOrder > edges.renderOrder)
  assert.ok((solid.material as THREE.MeshPhysicalMaterial).polygonOffset, 'faces pushed back so the edges are not buried')
})

test('each pin is a halo of its radius and a dot at its point, never smaller than 0.3', () => {
  const g = pinsGroup([
    { point: [1, 2, 3], radius: 8, color: '#ff0000' },
    { point: [0, 0, 0], radius: 1, color: '#00ff00' },
  ])
  assert.equal(g.children.length, 4)
  const [halo, dot, , smallDot] = g.children as THREE.Mesh<THREE.SphereGeometry, THREE.MeshBasicMaterial>[]
  assert.deepEqual(halo.position.toArray(), [1, 2, 3])
  assert.deepEqual(dot.position.toArray(), [1, 2, 3])
  assert.equal(halo.geometry.parameters.radius, 8)
  assert.equal(dot.geometry.parameters.radius, 1)
  assert.equal(smallDot.geometry.parameters.radius, 0.3)
  assert.ok(halo.material.transparent && halo.material.opacity < 1 && !halo.material.depthWrite)
  assert.equal(dot.material.color.getHexString(), 'ff0000')
  assert.equal(pinsGroup([]).children.length, 0)
})

test('a lit face copies only its own triangles', () => {
  const { g, faceOf } = faces()
  const square = litFace(g, faceOf, 0, '#ffffff')
  const p = square.geometry.getAttribute('position')
  assert.equal(p.count, 6, 'two triangles, unindexed')
  for (let i = 0; i < p.count; i++) assert.equal(p.getZ(i), 0)
  assert.deepEqual(Array.from(p.array.slice(9, 18)), [0, 0, 0, 1, 1, 0, 0, 1, 0], 'second triangle in index order')
  const top = litFace(g, faceOf, 1, '#ffffff').geometry.getAttribute('position')
  assert.deepEqual(Array.from(top.array), [0, 0, 5, 1, 0, 5, 0, 1, 5])
  assert.equal(litFace(g, faceOf, 7, '#ffffff').geometry.getAttribute('position').count, 0, 'an unknown face lights nothing')
  assert.equal((square.material as THREE.Material).depthTest, false)
})

test('a lit edge copies only its own segments, drawn over the lit face', () => {
  const l = lines()
  const e = litEdge(l, new Uint32Array([0, 0, 1]), 0, '#ffffff')
  assert.deepEqual(Array.from(e.geometry.getAttribute('position').array), [0, 0, 0, 1, 0, 0, 1, 0, 0, 2, 0, 0])
  assert.deepEqual(Array.from(litEdge(l, new Uint32Array([0, 0, 1]), 1, '#fff').geometry.getAttribute('position').array), [0, 0, 0, 0, 0, 90])
  const { g, faceOf } = faces()
  assert.ok(e.renderOrder > litFace(g, faceOf, 0, '#fff').renderOrder)
})
