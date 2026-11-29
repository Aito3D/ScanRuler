// SPDX-License-Identifier: AGPL-3.0-only
// node --test pilot/src/Billing.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement as h } from 'react'
import { render, text } from './testRender.ts'
import { updateBilling, type BillingInfo } from './server.ts'

const { BillingChip } = await import('./Billing.tsx')

/** Puts `b` in the page's shared billing, as the server's answer to a change would. */
async function serverSays(b: BillingInfo) {
  globalThis.fetch = (async () => new Response(JSON.stringify(b), { status: 200 })) as typeof fetch
  assert.equal(await updateBilling({}), null)
}
const credits = (balanceUsd: number, leftUsd: number) => ({ balanceUsd, asOf: '2026-01-01T10:00:00Z', spentUsd: balanceUsd - leftUsd, leftUsd })

test('nothing shows before the server has said who pays', () => {
  assert.equal(render(h(BillingChip)), '')
})

test('the chip says who pays for new jobs and the credit left, closed', async () => {
  await serverSays({ defaultAuth: 'api_key', chosen: 'api_key', apiKey: true, credits: credits(200, 42.5) })
  const html = render(h(BillingChip))
  assert.match(html, /<button class="chip-btn auth-api_key" aria-expanded="false" title="The default for jobs added from now on/)
  assert.equal(text(html), 'New jobs: API credits≈ $42.50 left')
  assert.doesNotMatch(html, /role="dialog"/)
})

test('little credit left marks the chip low; an overdraft shows as nothing left', async () => {
  await serverSays({ defaultAuth: 'api_key', chosen: null, apiKey: true, credits: credits(50, 9.99) })
  assert.match(render(h(BillingChip)), /class="chip-btn auth-api_key low"/)
  // Under 10 % of a large balance is low too, even above $10.
  await serverSays({ defaultAuth: 'api_key', chosen: null, apiKey: true, credits: credits(1000, 99) })
  assert.match(render(h(BillingChip)), /class="chip-btn auth-api_key low"/)
  await serverSays({ defaultAuth: 'api_key', chosen: null, apiKey: true, credits: credits(1000, 101) })
  assert.match(render(h(BillingChip)), /class="chip-btn auth-api_key"/)
  await serverSays({ defaultAuth: 'api_key', chosen: null, apiKey: true, credits: credits(20, -3) })
  assert.match(text(render(h(BillingChip))), /≈ \$0\.00 left$/)
})

test('on the subscription with no balance entered, the chip shows no credit', async () => {
  await serverSays({ defaultAuth: 'subscription', chosen: null, apiKey: false, credits: null })
  const html = render(h(BillingChip))
  assert.match(html, /class="chip-btn auth-subscription"/)
  assert.equal(text(html), 'New jobs: Claude subscription')
  assert.doesNotMatch(html, /<b>/)
})
