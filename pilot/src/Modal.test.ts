// SPDX-License-Identifier: AGPL-3.0-only
// node --test pilot/src/Modal.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement as h } from 'react'
import { render } from './testRender.ts'

const { Modal } = await import('./Modal.tsx')

test('a modal: a veil around a focusable dialog named by its title', () => {
  assert.equal(
    render(h(Modal, { labelledBy: 'x-title', onClose: null, children: h('h2', { id: 'x-title' }, 'Title') })),
    '<div class="modal-veil"><div class="modal" role="dialog" aria-modal="true" aria-labelledby="x-title" tabindex="-1"><h2 id="x-title">Title</h2></div></div>',
  )
})
