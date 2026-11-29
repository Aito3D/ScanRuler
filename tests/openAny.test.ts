// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, describe, expect, it } from 'vitest'
import { MANIFEST_NAME } from '../src/core/project/manifest'
import { openAnyFile, type OpenHandlers } from '../src/app/openAny'
import { useDeviation } from '../src/state/deviationStore'
import { useShell } from '../src/state/shellStore'
import { useStore } from '../src/state/store'

/** Which handler a file went to. */
async function slotOf(name: string, bytes: BlobPart = 'solid x'): Promise<string> {
  let slot = ''
  const to = (s: string) => async () => {
    slot = s
  }
  const handlers: OpenHandlers = { openFile: to('scan'), openNominal: to('nominal'), openImage: to('image'), openProject: to('project') }
  await openAnyFile(new File([bytes], name), handlers)
  return slot
}

describe('openAnyFile', () => {
  afterEach(() => {
    useShell.setState({ workspace: 'elements' })
    useDeviation.setState({ source: 'reference', nominalName: null })
    useStore.setState({ fileName: null })
  })

  it('sends projects and images to their own slots from anywhere', async () => {
    expect(await slotOf('part.scanruler')).toBe('project')
    expect(await slotOf('part.scanruler (2)')).toBe('project')
    expect(await slotOf('plate.PNG')).toBe('image')
  })

  it('opens a model as the scan outside the deviation workspace', async () => {
    expect(await slotOf('part.stl')).toBe('scan')
    expect(await slotOf('part.step')).toBe('scan')
  })

  it('fills the empty reference slot while comparing against a reference', async () => {
    useShell.setState({ workspace: 'deviation' })
    expect(await slotOf('scan.stl')).toBe('scan')
    useStore.setState({ fileName: 'scan.stl' })
    expect(await slotOf('cad.stl')).toBe('nominal')
    useDeviation.setState({ nominalName: 'cad.stl' })
    expect(await slotOf('scan2.stl')).toBe('scan')
  })

  it('sends a STEP file to the reference however full the slots are', async () => {
    useShell.setState({ workspace: 'deviation' })
    useStore.setState({ fileName: 'scan.stl' })
    useDeviation.setState({ nominalName: 'cad.stl' })
    expect(await slotOf('cad.stp')).toBe('nominal')
  })

  it('opens a model as the scan when measuring against an element', async () => {
    useShell.setState({ workspace: 'deviation' })
    useDeviation.setState({ source: 'element' })
    expect(await slotOf('part.step')).toBe('scan')
  })

  it('opens a file of unknown name as the scan unless it holds a project', async () => {
    expect(await slotOf('download')).toBe('scan')
    // A zip whose first member is the manifest, as a project starts.
    const head = new Uint8Array(30 + MANIFEST_NAME.length)
    head.set([0x50, 0x4b, 0x03, 0x04])
    head[26] = MANIFEST_NAME.length
    for (let i = 0; i < MANIFEST_NAME.length; i++) head[30 + i] = MANIFEST_NAME.charCodeAt(i)
    expect(await slotOf('download', head)).toBe('project')
    // A model's name is trusted over its bytes.
    expect(await slotOf('part.stl', head)).toBe('scan')
  })
})
