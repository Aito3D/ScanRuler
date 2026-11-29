// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest'
import { regionOut, volumeOut } from '../src/commands/volumeAnswer'
import type { VolumeDeviation, VolumeRegion } from '../src/core/deviation/volume'

const region = (r: Partial<VolumeRegion>): VolumeRegion => ({
  kind: 'excess',
  cells: 100,
  volume: 12.345,
  maxDepth: 0.4567,
  thickness: 0.3,
  box: { min: [0.12345, 0, 0], max: [1, 1, 1.00049] },
  centroid: [0.5, 0.5, 0.5],
  deepest: [0.1, 0.2, 0.3],
  referenceTriangle: 7,
  evidence: 0.987,
  confidence: 0.5,
  ...r,
})

const total = (volume: number, share: number) => ({ volume, share }) as VolumeDeviation['totals']['excess']

const measurement = (v: Partial<VolumeDeviation>): VolumeDeviation =>
  ({
    cell: 0.25,
    smallestSeen: 0.5,
    modelVolume: 1000.04,
    referenceOpen: null,
    totals: { excess: total(1.234, 0.0012), missing: total(0, 0), unsure: total(5.55, 0.555) },
    regions: [],
    timings: { total: 1234 },
    ...v,
  }) as VolumeDeviation

describe('regionOut', () => {
  it('rounds to what each figure is worth', () => {
    const out = regionOut(region({}), 0.25)
    expect(out.volume).toBe(12.3)
    expect(out.maxDepth).toBe(0.46)
    expect(out.box.min).toEqual([0.123, 0, 0])
    expect(out.box.max).toEqual([1, 1, 1])
    expect(out.evidence).toBe(0.99)
  })

  it('calls a region under three cells thick a layer, else a lump', () => {
    expect(regionOut(region({ thickness: 0.74 }), 0.25).shape).toBe('layer')
    expect(regionOut(region({ thickness: 0.75 }), 0.25).shape).toBe('lump')
  })
})

describe('volumeOut', () => {
  it('names the largest regions, small unsure ones left out', () => {
    const regions = [
      region({ kind: 'excess', volume: 30 }),
      region({ kind: 'unsure', cells: 63, volume: 20 }),
      region({ kind: 'missing', volume: 10 }),
      region({ kind: 'unsure', cells: 64, volume: 5 }),
    ]
    const out = volumeOut(measurement({ regions }), 0.1, 8)
    expect(out.found).toBe(4)
    expect(out.regions.map((r) => [r.kind, r.volume])).toEqual([
      ['excess', 30],
      ['missing', 10],
      ['unsure', 5],
    ])
    expect(volumeOut(measurement({ regions }), 0.1, 1).regions).toHaveLength(1)
    expect(volumeOut(measurement({ regions }), 0.1, 8, ['missing']).regions.map((r) => r.kind)).toEqual(['missing'])
  })

  it('rounds the totals and the time, and warns of nothing on a closed reference', () => {
    const out = volumeOut(measurement({}), 0.1, 8)
    expect(out.totals.excess).toEqual({ volume: 1.2, share: 0 })
    expect(out.totals.unsure).toEqual({ volume: 5.6, share: 0.56 })
    expect(out.modelVolume).toBe(1000)
    expect(out.seconds).toBe(1.2)
    expect(out.tolerance).toBe(0.1)
    expect('warnings' in out).toBe(false)
  })

  it('warns where the reference is open, in the singular for one column', () => {
    const open = (columns: number) => volumeOut(measurement({ referenceOpen: { columns, box: { min: [0, 0, 0], max: [1.23456, 2, 3] } } }), 0.1, 8)
    const one = open(1)
    expect(one.referenceOpen).toEqual({ columns: 1, box: { min: [0, 0, 0], max: [1.235, 2, 3] } })
    expect(one.warnings![0]).toContain('a hole over 1 column of cells, in (0, 0, 0)–(1.235, 2, 3)')
    expect(open(4).warnings![0]).toContain('over 4 columns of cells')
  })
})
