// SPDX-License-Identifier: AGPL-3.0-only
// node --test pilot/src/scene.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as THREE from 'three'
import { BETTER, changeColor, deviationColor, disposeTree, HIGH, LOW, niceStep, NO_READING, QUIET, WORSE, ZERO } from './scene.ts'

const same = (a: THREE.Color, b: THREE.Color, what: string) => assert.ok(Math.abs(a.r - b.r) + Math.abs(a.g - b.g) + Math.abs(a.b - b.b) < 1e-9, `${what}: ${a.getHexString()} ≠ ${b.getHexString()}`)

test('deviation runs blue (into the model) through green to red (out of it), clamped at ±range', () => {
  const out = new THREE.Color()
  assert.equal(deviationColor(0, 0.5, out), out, 'writes into the colour given')
  same(out, ZERO, 'zero')
  same(deviationColor(0.5, 0.5, out), HIGH, '+range')
  same(deviationColor(-0.5, 0.5, out), LOW, '-range')
  same(deviationColor(7, 0.5, out), HIGH, 'beyond +range')
  same(deviationColor(-7, 0.5, out), LOW, 'beyond -range')
  same(deviationColor(0.25, 0.5, out), ZERO.clone().lerp(HIGH, 0.5), 'halfway out')
  same(deviationColor(NaN, 0.5, out), NO_READING, 'no reading')
  same(deviationColor(Infinity, 0.5, out), NO_READING, 'infinite is no reading')
})

test('change: grey where nothing moved, green closer, red further, never fainter than a third', () => {
  const out = new THREE.Color()
  same(changeColor(0.009, 0.2, 0.01, out), QUIET, 'under quiet')
  same(changeColor(-0.009, 0.2, 0.01, out), QUIET, 'under quiet, closer')
  same(changeColor(NaN, 0.2, 0.01, out), NO_READING, 'no reading')
  same(changeColor(-0.2, 0.2, 0.01, out), BETTER, 'full closer')
  same(changeColor(0.5, 0.2, 0.01, out), WORSE, 'beyond range further')
  // Just past quiet the colour already leans 35 % of the way.
  same(changeColor(0.01, 0.2, 0.01, out), QUIET.clone().lerp(WORSE, 0.35 + 0.65 * 0.05), 'at quiet')
})

test('the grid step is 1, 2 or 5 times a power of ten, at or above the value', () => {
  const cases: [number, number][] = [
    [1, 1],
    [1.01, 2],
    [2, 2],
    [3, 5],
    [5.5, 10],
    [9.99, 10],
    [10, 10],
    [12, 20],
    [0.03, 0.05],
    [0.2, 0.2],
    [470, 500],
    [1000, 1000],
  ]
  for (const [v, want] of cases) assert.ok(Math.abs(niceStep(v) - want) < want * 1e-9, `niceStep(${v}) = ${niceStep(v)}, want ${want}`)
})

test('disposeTree frees every geometry, material, texture and picking tree below it', () => {
  const freed: string[] = []
  const track = (o: { addEventListener: (t: 'dispose', f: () => void) => void }, name: string) => (o.addEventListener('dispose', () => freed.push(name)), o)
  const g = track(new THREE.BoxGeometry(), 'geometry') as THREE.BoxGeometry
  ;(g as unknown as { disposeBoundsTree: () => void }).disposeBoundsTree = () => freed.push('bvh')
  const map = track(new THREE.Texture(), 'map') as THREE.Texture
  const mats = [track(new THREE.MeshBasicMaterial({ map }), 'mat0'), track(new THREE.MeshBasicMaterial(), 'mat1')] as THREE.Material[]
  const sprite = new THREE.Sprite(track(new THREE.SpriteMaterial(), 'sprite') as THREE.SpriteMaterial)
  const root = new THREE.Group().add(new THREE.Mesh(g, mats), new THREE.Group().add(sprite))
  disposeTree(root)
  for (const n of ['bvh', 'geometry', 'map', 'mat0', 'mat1', 'sprite']) assert.ok(freed.includes(n), `${n} freed`)
  // A plain group (no geometry, no material) is passed over without fuss.
  disposeTree(new THREE.Group())
})

test('a scan worker that dies rejects the requests waiting on it, and the next request starts a new one', async () => {
  const made: EventTarget[] = []
  const saved = (globalThis as { Worker?: unknown }).Worker
  ;(globalThis as { Worker?: unknown }).Worker = class extends EventTarget {
    constructor() {
      super()
      made.push(this)
    }
    postMessage() {}
  }
  try {
    const { findThickness } = await import('./scene.ts')
    const waiting = findThickness(4)
    made[0].dispatchEvent(Object.assign(new Event('error'), { message: 'boom' }))
    await assert.rejects(waiting, /boom/)
    void findThickness(4).catch(() => {})
    assert.equal(made.length, 2)
  } finally {
    ;(globalThis as { Worker?: unknown }).Worker = saved
  }
})
