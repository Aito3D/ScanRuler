// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, describe, expect, it } from 'vitest'
import { buildFlatCsvFile, drawnSummary, flatExportStem, flatReportInput } from '../src/app/flatReport'
import type { FlatDrawingInput } from '../src/core/flat/drawing'
import type { FlatFit } from '../src/core/flat/types'
import { useFlat } from '../src/state/flatStore'
import { useStore } from '../src/state/store'

const input = (extra: Partial<FlatDrawingInput>): FlatDrawingInput =>
  ({ bounds: { min: [0, 0], max: [1, 1] }, chains: null, chainUnit: { x: 1, y: 1 }, elements: [], alignDir: null, ...extra }) as FlatDrawingInput

const chains = (n: number) => ({ points: new Float32Array(2 * n), offsets: new Uint32Array(Array.from({ length: n + 1 }, (_, i) => i)) })

describe('drawnSummary', () => {
  it('counts chains and elements, singular and plural', () => {
    expect(drawnSummary(input({ chains: chains(1) }))).toBe('1 edge chain and 0 elements')
    expect(drawnSummary(input({ chains: chains(1234), elements: [{}] as unknown as FlatDrawingInput['elements'] }))).toBe('1,234 edge chains and 1 element')
  })

  it('adds the edge note to chains only', () => {
    expect(drawnSummary(input({ chains: chains(2) }), '(simplified)')).toBe('2 edge chains (simplified) and 0 elements')
  })

  it('prefers outline pieces over chains', () => {
    const pieces = [{ kind: 'circle' }] as unknown as FlatFit[]
    expect(drawnSummary(input({ chains: chains(5), edgePieces: pieces }))).toBe('1 outline piece (lines and arcs) and 0 elements')
  })

  it('says why there are no edges', () => {
    expect(drawnSummary(input({}), '', true)).toBe('no edges and 0 elements')
    expect(drawnSummary(input({}), '', false)).toBe('the edges hidden and 0 elements')
    expect(drawnSummary(input({ chains: chains(0) }), '', true)).toBe('no edges and 0 elements')
  })
})

describe('flatExportStem', () => {
  afterEach(() => {
    useStore.getState().setProjectName(null)
    useFlat.setState({ imageName: null })
  })

  it('falls back to the image name without its extension, then to scan', () => {
    expect(flatExportStem()).toBe('scan')
    useFlat.setState({ imageName: 'plate.scan.png' })
    expect(flatExportStem()).toBe('plate.scan')
  })

  it('takes the project name, made file safe', () => {
    useFlat.setState({ imageName: 'plate.png' })
    useStore.getState().setProjectName('Bracket: rev/2')
    expect(flatExportStem()).toBe('Bracket- rev-2')
  })

  it('names the CSV on the stem', () => {
    useFlat.setState({ imageName: 'plate.png' })
    const f = buildFlatCsvFile()
    expect(f.name).toBe('plate-measurements.csv')
    expect(f.mimeType).toBe('text/csv')
    expect(f.bytes.length).toBeGreaterThan(0)
  })
})

describe('flatReportInput', () => {
  it('reports pixels until the sheet is calibrated', () => {
    useFlat.setState({ pxPerMm: null })
    expect(flatReportInput().unit).toBe('px')
    expect(flatReportInput().section).toBeUndefined()
    expect(flatReportInput().imageName).toBe('image')
  })
})
