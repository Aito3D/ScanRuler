// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest'
import { markHintOf, openSlotHintOf, paintHintOf, stageHintOf } from '../src/app/stageHints'
import type { ElementKind, FitSettings } from '../src/core/types'
import type { AlignDraft } from '../src/state/alignModel'
import { freshDraft, type Draft } from '../src/state/elementModel'
import type { ScaleDraft } from '../src/state/scaleModel'

const draft = (kind: ElementKind, method: string, extra: Partial<Draft> = {}): Draft => ({
  ...freshDraft(kind, method, {} as FitSettings),
  ...extra,
})

const none = { draft: null, draftMode: null, sectionDraft: null, alignDraft: null, dimDraft: null, elements: [] }

const align = (extra: Partial<AlignDraft>): AlignDraft => ({
  primary: null,
  primaryPicks: [],
  primaryPickNormals: [],
  primaryAxis: 'z+',
  secondary: null,
  secondaryPicks: [],
  secondaryAxis: 'x+',
  origin: null,
  originPicks: [],
  pickSlot: null,
  ...extra,
}) as AlignDraft

describe('openSlotHintOf', () => {
  it('is null with nothing waiting for a click', () => {
    expect(openSlotHintOf(none)).toBeNull()
  })

  it('counts the two ends of a scale length', () => {
    const scale = (points: number) =>
      ({ pickRow: 0, refs: [{ kind: 'points', points: Array.from({ length: points }, () => [0, 0, 0]) }] }) as unknown as ScaleDraft
    expect(openSlotHintOf({ ...none, scaleDraft: scale(0) })).toBe('Click the scan — one end of the length (point 1 of 2) · Esc to stop picking')
    expect(openSlotHintOf({ ...none, scaleDraft: scale(1) })).toBe('Click the scan — its other end (point 2 of 2) · Esc to stop picking')
  })

  it('counts alignment picks against the slot’s need', () => {
    const ad = align({ pickSlot: 'primary', primaryPicks: [[0, 0, 0]] })
    expect(openSlotHintOf({ ...none, alignDraft: ad })).toBe('Click the scan — point 2 of 3 on the face to set on a plane · Esc to stop picking')
    expect(openSlotHintOf({ ...none, alignDraft: align({ pickSlot: 'origin' }) })).toBe('Click the scan — point 1 of 1 for the zero point · Esc to stop picking')
  })

  it('tells an empty alignment from a started one and a proposal', () => {
    expect(openSlotHintOf({ ...none, alignDraft: align({}) })).toContain('set a face on one of them')
    expect(openSlotHintOf({ ...none, alignDraft: align({ primary: 3 }) })).toContain('Add an axis (step 2)')
    expect(openSlotHintOf({ ...none, alignDraft: align({ proposal: 'x' }) })).toContain('This is the pose the scan suggests')
  })

  it('asks a points-only construction for its picks on the scan', () => {
    const d = draft('plane', 'plane-three-points')
    expect(d.pickSlot).toBe(0)
    expect(openSlotHintOf({ ...none, draft: d, draftMode: 'construct' })).toBe('Click the scan or a point element for “Point A”')
  })

  it('asks a construction for its first empty reference, and is null once all are filled', () => {
    const d = draft('plane', 'plane-offset')
    expect(openSlotHintOf({ ...none, draft: d, draftMode: 'construct' })).toBe('Click an element in the viewport for “Plane” — or choose it in the panel')
    expect(openSlotHintOf({ ...none, draft: { ...d, refs: [4] }, draftMode: 'construct' })).toBeNull()
  })
})

describe('stageHintOf', () => {
  const base = { draftMode: 'fit' as const, openSlotHint: 'slot', painting: false, paintHint: 'paint', editingDraft: false }

  it('passes the open-slot hint on without a draft or for a construction', () => {
    expect(stageHintOf({ ...base, draft: null })).toBe('slot')
    expect(stageHintOf({ ...base, draft: draft('plane', 'plane-offset'), draftMode: 'construct' })).toBe('slot')
  })

  it('gives the paint hint while painting', () => {
    expect(stageHintOf({ ...base, draft: draft('plane', 'fit'), painting: true })).toBe('paint')
  })

  it('asks for the first click', () => {
    expect(stageHintOf({ ...base, draft: draft('sphere', 'fit') })).toBe('Click a point on the sphere you want to measure')
    expect(stageHintOf({ ...base, draft: draft('point', 'pick'), draftMode: 'pick' })).toBe('Click the point on the scan you want to measure to')
  })

  it('says how to finish a ready draft', () => {
    const ready = draft('sphere', 'fit', { status: 'ready', picks: [[0, 1, 2]] })
    expect(stageHintOf({ ...base, draft: ready })).toBe('Enter or middle-click to create · Esc to discard · click again to add points')
    expect(stageHintOf({ ...base, draft: ready, editingDraft: true })).toBe('Enter or middle-click to save · Esc to discard · click again to add points')
    const point = draft('point', 'pick', { status: 'ready', picks: [[0, 1, 2]] })
    expect(stageHintOf({ ...base, draft: point, draftMode: 'pick' })).toContain('click again to move the point')
  })

  it('counts circle picks against the method’s minimum', () => {
    const d = draft('circle', 'circle-points', { picks: [[0, 1, 2]] })
    expect(stageHintOf({ ...base, draft: d, draftMode: 'pick' })).toBe('Point 1 of 3 — keep clicking around the circle')
  })

  it('is null while a fit runs', () => {
    expect(stageHintOf({ ...base, draft: draft('sphere', 'fit', { status: 'fitting', picks: [[0, 1, 2]] }) })).toBeNull()
  })
})

describe('paintHintOf and markHintOf', () => {
  const gesture = { markGesture: null, markStraight: false, markCount: 0 }

  it('are null when not marking', () => {
    expect(paintHintOf({ ...gesture, draft: null, painting: false, editingDraft: false })).toBeNull()
    expect(markHintOf({ ...gesture, marking: false, source: 'element' })).toBeNull()
  })

  it('names the element being painted and how to finish it', () => {
    const ready = draft('torus', 'fit', { status: 'ready' })
    const create = paintHintOf({ ...gesture, markGesture: 'window', draft: ready, painting: true, editingDraft: false })!
    expect(create.startsWith('Drag a window over the round')).toBe(true)
    expect(create.endsWith('Esc to navigate, twice to discard · Enter or middle-click creates it')).toBe(true)
    const edit = paintHintOf({ ...gesture, draft: ready, painting: true, editingDraft: true })!
    expect(edit).toContain('Esc discards the changes')
    expect(edit.endsWith(' · Enter or middle-click saves it')).toBe(true)
    const empty = paintHintOf({ ...gesture, draft: draft('torus', 'fit'), painting: true, editingDraft: false })!
    expect(empty).not.toContain('Enter')
  })

  it('names what the deviation marking is for, with the tally', () => {
    expect(markHintOf({ ...gesture, marking: true, source: 'element' })).toBe(
      'Marking off — orbit and pan as usual · pick a tool in the panel to mark · Esc closes',
    )
    expect(markHintOf({ markGesture: 'lasso', markStraight: false, markCount: 1500, marking: true, source: 'fine' })).toBe(
      'Draw a lasso around the surface to fit on · 1,500 points marked · right-drag rubs out · Shift-drag orbits · Esc to navigate, twice to close',
    )
  })
})
