// SPDX-License-Identifier: AGPL-3.0-only
// node --test pilot/src/navigation.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { wheelGesture } from './navigation.ts'

test('a wheel or a pinch zooms, two fingers move the view and turn it with Shift', () => {
  const ev = { ctrlKey: false, shiftKey: false, deltaMode: 0, wheelDeltaX: 0 }
  assert.equal(wheelGesture({ ...ev, wheelDeltaY: -120 }), 'zoom')
  assert.equal(wheelGesture({ ...ev, deltaMode: 1, wheelDeltaY: -7 }), 'zoom')
  assert.equal(wheelGesture({ ...ev, wheelDeltaX: undefined }), 'zoom')
  assert.equal(wheelGesture({ ...ev, wheelDeltaY: -7 }), 'pan')
  assert.equal(wheelGesture({ ...ev, wheelDeltaY: -7, shiftKey: true }), 'turn')
  assert.equal(wheelGesture({ ...ev, wheelDeltaY: -7, ctrlKey: true }), 'zoom')
})
