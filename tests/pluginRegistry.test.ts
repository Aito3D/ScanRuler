// SPDX-License-Identifier: AGPL-3.0-only
// Which plugins installPlugins puts in use: only the enabled ones are checked
// for a shared id, and one whose install() throws is left out of the list.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { listCommands } from '../src/commands/registry'
import { obj } from '../src/commands/schema'
import { registerCommands, type ScanRulerPlugin } from '../src/plugins/api'
import { installEnabled } from '../src/plugins/registry'
import { projectSections, registerProjectSection } from '../src/app/projectSections'
import { registerHistory } from '../src/state/historyStore'

const plugin = (id: string, install?: () => void) => ({ id, name: id, install }) as unknown as ScanRulerPlugin

afterEach(() => vi.unstubAllGlobals())

describe('installing plugins', () => {
  it('lets ?plugins=none open a build whose plugins share an id', () => {
    vi.stubGlobal('location', { search: '?plugins=none' })
    expect(installEnabled([plugin('twin'), plugin('twin')])).toEqual([])
  })

  it('leaves a plugin whose install throws out of the list', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const good = plugin('good', () => {})
    const bad = plugin('bad', () => { throw new Error('broken') })
    expect(installEnabled([good, bad])).toEqual([good])
  })

  it('takes out what a plugin whose install throws had registered', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const command = { name: 'go', title: 'Go', description: 'Goes.', input: obj({}), run: async () => null }
    const kept = plugin('kept', () => void registerCommands('kept', [command]))
    const half = plugin('half', () => {
      registerCommands('half', [command])
      throw new Error('broken')
    })
    expect(installEnabled([half, kept])).toEqual([kept])
    const names = listCommands().map((c) => c.name)
    expect(names).toContain('kept.go')
    expect(names).not.toContain('half.go')
    // Registered outside an install, a command is not taken out by one failing.
    expect(installEnabled([half])).toEqual([])
    expect(listCommands().map((c) => c.name)).toContain('kept.go')
  })

  it('takes out the project section and history a failing install registered', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const section = { key: 'halfSection', save: () => null, load: () => {} } as unknown as Parameters<typeof registerProjectSection>[0]
    const half = plugin('half2', () => {
      registerProjectSection(section)
      registerHistory({ sections: [{ key: 'halfHistory', capture: () => null, apply: () => {} }] } as unknown as Parameters<typeof registerHistory>[0])
      throw new Error('broken')
    })
    expect(installEnabled([half])).toEqual([])
    expect(projectSections().map((s) => s.key)).not.toContain('halfSection')
    // Both keys are free again: registering them now does not throw.
    registerProjectSection(section)()
    registerHistory({ sections: [{ key: 'halfHistory', capture: () => null, apply: () => {} }] } as unknown as Parameters<typeof registerHistory>[0])()
  })
})
