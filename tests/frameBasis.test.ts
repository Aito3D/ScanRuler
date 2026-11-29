// SPDX-License-Identifier: AGPL-3.0-only
import * as THREE from 'three'
import { describe, expect, it } from 'vitest'
import { frameMatrix, frameQuaternion, onFramePlane, planeSheet } from '../src/viewer/frameBasis'
import type { Vec3 } from '../src/core/types'

const s = Math.SQRT1_2
// A plane tilted 45° about X: U along X, V and the normal in the YZ plane.
const tilted = { basisU: [1, 0, 0] as Vec3, basisV: [0, s, s] as Vec3, normal: [0, -s, s] as Vec3, origin: [1, 2, 3] as Vec3 }

const close = (v: THREE.Vector3, want: Vec3) => {
  expect(v.x).toBeCloseTo(want[0], 9)
  expect(v.y).toBeCloseTo(want[1], 9)
  expect(v.z).toBeCloseTo(want[2], 9)
}

describe('frameBasis', () => {
  it('turns x, y and z onto the frame’s axes', () => {
    const q = frameQuaternion(tilted)
    close(new THREE.Vector3(1, 0, 0).applyQuaternion(q), tilted.basisU)
    close(new THREE.Vector3(0, 1, 0).applyQuaternion(q), tilted.basisV)
    close(new THREE.Vector3(0, 0, 1).applyQuaternion(q), tilted.normal)
  })

  it('is the identity for the world frame', () => {
    const q = frameQuaternion({ basisU: [1, 0, 0], basisV: [0, 1, 0], normal: [0, 0, 1] })
    expect(q.angleTo(new THREE.Quaternion())).toBeCloseTo(0, 9)
  })

  it('moves the rotation to the origin', () => {
    const m = frameMatrix(tilted)
    close(new THREE.Vector3(0, 0, 0).applyMatrix4(m), tilted.origin)
    close(new THREE.Vector3(0, 0, 2).applyMatrix4(m), [1, 2 - 2 * s, 3 + 2 * s])
  })

  it('drops a point onto the plane along its normal', () => {
    const p = onFramePlane(tilted, [5, 2, 3 + 2 * s])
    // 2·s above the origin along Z is 1 along the normal, taken off.
    close(p, [5, 2 + s, 3 + s])
    expect(p.clone().sub(new THREE.Vector3(...tilted.origin)).dot(new THREE.Vector3(...tilted.normal))).toBeCloseTo(0, 9)
    close(onFramePlane(tilted, tilted.origin), tilted.origin)
  })

  it('stands a sheet at the centre, 2·half across', () => {
    const sheet = planeSheet(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial(), tilted, new THREE.Vector3(1, 2, 3), 10)
    close(sheet.position, [1, 2, 3])
    close(sheet.scale, [20, 20, 1])
    expect(sheet.quaternion.angleTo(frameQuaternion(tilted))).toBeCloseTo(0, 9)
  })
})
