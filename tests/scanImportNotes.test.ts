// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, describe, expect, it } from 'vitest'
import { creaseNote, creaseStillDue, scanFileNote } from '../src/app/scanImport'
import type { LoadedScan } from '../src/core/workerClient'
import { usePrefs } from '../src/state/prefsStore'

const scan = (extra: Partial<LoadedScan>) => extra as LoadedScan

describe('creaseNote', () => {
  const auto = { mode: 'auto' as const, angleDeg: 30 }
  const on = { mode: 'on' as const, angleDeg: 30 }

  it('says why no split was made', () => {
    expect(creaseNote({ added: 0, skipped: 'budget' }, auto)).toContain('from 30° on sharp would add more vertices')
    expect(creaseNote({ added: 0, skipped: 'scan' }, auto)).toContain('reads as a scan')
    expect(creaseNote({ added: 0, skipped: 'off' }, auto)).toBe('Sharp edges shaded smooth.')
  })

  it('tells a forced split that found nothing from an automatic one', () => {
    expect(creaseNote({ added: 0, skipped: null }, on)).toBe('No edges of 30° or more to split on this mesh.')
    expect(creaseNote({ added: 0, skipped: null }, auto)).toBe('Sharp edges drawn sharp.')
  })

  it('counts the split vertices with thousands separators', () => {
    expect(creaseNote({ added: 12345, skipped: null }, auto)).toBe('Edges from 30° on drawn sharp — 12,345 vertices split.')
  })
})

describe('creaseStillDue', () => {
  it('lays a change made during a load onto the scan that load brings', () => {
    expect(creaseStillDue(true, 3, 4)).toBe(true)
  })

  it('leaves a scan loaded after the change alone: it read the new setting', () => {
    expect(creaseStillDue(false, 3, 4)).toBe(false)
  })

  it('lays the change on when the app was busy with something other than a load', () => {
    expect(creaseStillDue(false, 3, 3)).toBe(true)
    expect(creaseStillDue(true, 3, 3)).toBe(true)
  })
})

describe('scanFileNote', () => {
  afterEach(() => usePrefs.getState().setUnits('mm'))

  it('is empty for a plain mesh', () => {
    expect(scanFileNote(scan({}))).toBe('')
  })

  it('names the texture applied or missing', () => {
    expect(scanFileNote(scan({ texture: { kind: 'applied', images: ['a.png', 'b.png'] } }))).toBe('Coloured from a.png, b.png. ')
    expect(scanFileNote(scan({ texture: { kind: 'missing', files: ['skin.jpg'] } }))).toContain('This OBJ has a texture (skin.jpg)')
  })

  it('gives a STEP conversion tolerance in the display units', () => {
    const step = { surfaceDeviation: 0.0254, units: 'mm', warning: null, unsound: false }
    usePrefs.getState().setUnits('mm')
    expect(scanFileNote(scan({ step }))).toBe('Cut from STEP to 0.0254 mm. ')
    usePrefs.getState().setUnits('in')
    expect(scanFileNote(scan({ step }))).toBe('Cut from STEP to 0.001 in. ')
  })

  it('says how an unsound STEP part is broken', () => {
    const base = { surfaceDeviation: 0.1, units: 'mm', warning: null, unsound: true }
    expect(scanFileNote(scan({ step: base }))).toBe('Cut from STEP to 0.1 mm. The conversion is incomplete. ')
    const one = { ...base, faces: [{ id: 7, problem: 'x' }], gaps: [{}] } as unknown as LoadedScan['step']
    expect(scanFileNote(scan({ step: one }))).toBe('Cut from STEP to 0.1 mm. 1 surface did not convert — the part is open at one place. ')
    const many = { ...base, faces: [{ id: 7, problem: 'x' }, { id: 9, problem: 'y' }], gaps: [{}, {}, {}] } as unknown as LoadedScan['step']
    expect(scanFileNote(scan({ step: many }))).toBe('Cut from STEP to 0.1 mm. 2 surfaces did not convert — the part is open at 3 places. ')
  })
})
