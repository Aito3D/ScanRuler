// SPDX-License-Identifier: AGPL-3.0-only
// A checkpoint leaves storage only once its project is open in this page.
import { describe, expect, it, vi } from 'vitest'
import { restoreCheckpoint } from '../src/app/useRecovery'
import { blankManifest } from '../src/app/project'

const storage = () => ({
  read: vi.fn(async () => ({ manifest: blankManifest('test'), members: [] })),
  remove: vi.fn(async () => {}),
})
const pack = async () => new Uint8Array([1, 2, 3])

describe('restoring a checkpoint', () => {
  it('keeps it when the open was declined or failed', async () => {
    const db = storage()
    expect(await restoreCheckpoint(db, 'a', pack, async () => false)).toBe(false)
    expect(db.remove).not.toHaveBeenCalled()
  })

  it('removes it once the project is open', async () => {
    const db = storage()
    const open = vi.fn(async (file: File) => file.size === 3)
    expect(await restoreCheckpoint(db, 'a', pack, open)).toBe(true)
    expect(db.remove).toHaveBeenCalledWith('a')
  })
})
