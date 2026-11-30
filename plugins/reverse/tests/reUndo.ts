// SPDX-License-Identifier: AGPL-3.0-only
// The app's undo history around each test of a file, as the app runs it —
// the workspace's one undo (plugin.ts registerHistory). Call at the top of
// a file, before its own beforeEach: a beforeEach that puts the store back
// whole (setState(…, true)) would drop the wrapped actions.

import { afterEach, beforeAll, beforeEach } from 'vitest'
import { clearHistory, configureHistory, installHistory, useHistory } from '../../../src/state/historyStore'
import reversePlugin from '../plugin'

export { redo, undo } from '../../../src/state/historyStore'
export const history = () => useHistory.getState()

export function appHistory(): void {
  let stop = () => {}
  beforeAll(() => reversePlugin.install?.())
  beforeEach(() => {
    clearHistory()
    const unconfigure = configureHistory({})
    const uninstall = installHistory()
    stop = () => {
      uninstall()
      unconfigure()
    }
  })
  afterEach(() => stop())
}
