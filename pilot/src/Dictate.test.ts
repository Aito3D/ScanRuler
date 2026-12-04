// SPDX-License-Identifier: AGPL-3.0-only
// node --test pilot/src/Dictate.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement as h } from 'react'
import { render } from './testRender.ts'

const { Dictate, spoken } = await import('./Dictate.tsx')

test('what is said goes after the text already there, one space between, within the field length', () => {
  assert.equal(spoken('', ' a bracket '), 'a bracket')
  assert.equal(spoken('Worn hinge.', ' rebuild the pin'), 'Worn hinge. rebuild the pin')
  assert.equal(spoken('Worn hinge.\n', 'rebuild'), 'Worn hinge.\nrebuild')
  assert.equal(spoken('kept', '  '), 'kept')
  assert.equal(spoken('abc', 'defgh', 5), 'abc d')
})

test('no microphone where the browser has no speech recognition, a labelled one where it has', () => {
  const props = { value: '', onText: () => {} }
  assert.equal(render(h(Dictate, props)), '')
  const g = globalThis as { webkitSpeechRecognition?: unknown }
  g.webkitSpeechRecognition = class {}
  try {
    const html = render(h(Dictate, props))
    assert.match(html, /^<button type="button" class="dictate" title="Dictate" aria-label="Dictate" aria-pressed="false">/)
    assert.match(render(h(Dictate, { ...props, disabled: true })), / disabled=""/)
  } finally {
    delete g.webkitSpeechRecognition
  }
})
