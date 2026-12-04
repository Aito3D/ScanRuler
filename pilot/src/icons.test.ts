// SPDX-License-Identifier: AGPL-3.0-only
// node --test pilot/src/icons.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement as h } from 'react'
import { render } from './testRender.ts'

const { Icon } = await import('./icons.tsx')

test('an icon is a decorative 24-unit svg at the asked size, 16 by default', () => {
  const html = render(h(Icon, { name: 'plus' }))
  assert.match(html, /^<svg class="icon" width="16" height="16" viewBox="0 0 24 24"/)
  assert.match(html, /aria-hidden="true"/)
  assert.match(html, /stroke="currentColor"/)
  assert.match(html, /<path d="M12 5v14M5 12h14"><\/path>/)
  assert.match(render(h(Icon, { name: 'upload', size: 34 })), /width="34" height="34"/)
})

test('every icon name draws a non-empty path', () => {
  for (const name of ['frame', 'ortho', 'persp', 'ruler', 'probe', 'section', 'grid', 'camera', 'keyboard', 'close', 'bell', 'bellOff', 'flip', 'target', 'pin', 'chevron', 'chevronLeft', 'plus', 'origin', 'upload', 'angle', 'feature', 'profile', 'restart', 'play', 'pause', 'stop', 'check', 'download', 'list', 'gear', 'more', 'trash', 'mic'] as const) {
    assert.match(render(h(Icon, { name })), /<path d="M[^"]+"><\/path>/, name)
  }
})
