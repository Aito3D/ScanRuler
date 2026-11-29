// SPDX-License-Identifier: AGPL-3.0-only
// Why Scale part refuses: no scan, work in progress, or work built on the
// scan at its present size that would not scale with it.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { scaleRefusal } from '../src/app/partScale'
import { emptySources, type SourceFiles } from '../src/app/project'
import { registerProjectSection } from '../src/app/projectSections'
import { useStore } from '../src/state/store'

const withScan = (): SourceFiles => ({ ...emptySources(), scan: { name: 'part.stl', file: new Blob([]) } })

describe('scaleRefusal', () => {
  const stops: (() => void)[] = []
  const section = (s: Parameters<typeof registerProjectSection>[0]) => stops.push(registerProjectSection(s))

  beforeEach(() => useStore.setState({ fileName: 'part.stl', busy: false, draft: null, dimDraft: null, alignDraft: null, sectionDraft: null }))
  afterEach(() => {
    while (stops.length) stops.pop()!()
    useStore.setState({ fileName: null })
  })

  it('wants a scan, both in the store and as a file', () => {
    expect(scaleRefusal(emptySources())).toBe('Open a scan first.')
    useStore.setState({ fileName: null })
    expect(scaleRefusal(withScan())).toBe('Open a scan first.')
  })

  it('waits for work in progress', () => {
    useStore.setState({ busy: true })
    expect(scaleRefusal(withScan())).toBe('Wait for the work in progress to finish.')
  })

  it('lets a clean session scale', () => {
    expect(scaleRefusal(withScan())).toBeNull()
  })

  it('refuses while another workspace has a draft open', () => {
    section({ key: 'testDraft', collect: () => undefined, prepare: () => () => {}, hasDraft: () => true })
    expect(scaleRefusal(withScan())).toBe('Finish or cancel what is open in the other workspaces first.')
  })

  it('lists what would stay behind at the old size', () => {
    section({ key: 'testA', collect: () => undefined, prepare: () => () => {}, scaleHolds: () => ['3 features'] })
    section({ key: 'testB', collect: () => undefined, prepare: () => () => {}, holds: () => ({ sketchCurves: 1, empties: 0 }) })
    section({ key: 'testC', collect: () => undefined, prepare: () => () => {}, holdsWork: () => true })
    const why = scaleRefusal(withScan())!
    expect(why.startsWith('The session holds 3 features, 1 sketch curve and testC, made on the scan')).toBe(true)
  })

  it('lets a section whose work scales stand aside', () => {
    section({ key: 'testA', collect: () => undefined, prepare: () => () => {}, scaleHolds: () => [], holdsWork: () => true })
    expect(scaleRefusal(withScan())).toBeNull()
  })
})
