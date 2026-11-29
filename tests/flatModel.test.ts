// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest'
import type { FlatElement } from '../src/core/flat/elements'
import {
  NO_TOOL,
  docToPx,
  flatDraftHolds,
  flatEditorOpen,
  freshDraft,
  freshSheet,
  imageScaleX,
  pickSource,
  putAway,
  sectionElementsOf,
  sheetKeyOf,
  subjectFromKey,
  tangentsFor,
  toolOf,
  type FlatTool,
} from '../src/state/flatModel'

describe('sheet keys', () => {
  it('round-trips the image and a section', () => {
    expect(sheetKeyOf({ kind: 'image' })).toBe('image')
    expect(sheetKeyOf({ kind: 'section', id: 12 })).toBe('section:12')
    expect(subjectFromKey('section:12')).toEqual({ kind: 'section', id: 12 })
    expect(subjectFromKey('image')).toEqual({ kind: 'image' })
    expect(subjectFromKey('anything else')).toEqual({ kind: 'image' })
  })
})

describe('tools', () => {
  const count: FlatTool = { kind: 'count', picks: [] }

  it('narrows to the tool in hand', () => {
    expect(toolOf({ tool: count }, 'count')).toBe(count)
    expect(toolOf({ tool: count }, 'note')).toBeNull()
  })

  it('puts away only the tool in hand', () => {
    expect(putAway({ tool: count }, 'count')).toEqual({ tool: NO_TOOL })
    expect(putAway({ tool: count }, 'datum')).toEqual({})
  })
})

describe('drafts', () => {
  const empty = freshDraft('circle', 'flat-circle-pick')

  it('holds work once picked, referenced or edited', () => {
    expect(flatDraftHolds(null)).toBe(false)
    expect(flatDraftHolds(empty)).toBe(false)
    expect(flatDraftHolds({ ...empty, picks: [[1, 2]] })).toBe(true)
    expect(flatDraftHolds({ ...empty, editId: 3 })).toBe(true)
    expect(flatDraftHolds({ ...empty, refs: [null, 4] })).toBe(true)
  })

  it('counts the count and note tools as an open editor, not datum', () => {
    const base = { draft: empty, dimDraft: null }
    expect(flatEditorOpen({ ...base, tool: NO_TOOL })).toBe(false)
    expect(flatEditorOpen({ ...base, tool: { kind: 'datum', picks: [] } })).toBe(false)
    expect(flatEditorOpen({ ...base, tool: { kind: 'note', editId: null } })).toBe(true)
    expect(flatEditorOpen({ ...base, tool: { kind: 'count', picks: [] } })).toBe(true)
  })

  it('keeps one handle per pick', () => {
    expect(tangentsFor(3, [[1, 0]])).toEqual([[1, 0], null, null])
    expect(tangentsFor(1, [[1, 0], [0, 1]])).toEqual([[1, 0]])
    expect(tangentsFor(0, [])).toEqual([])
  })

  it('records a spline’s handles and closure, nothing else’s', () => {
    const picks: [number, number][] = [[0, 0], [1, 1]]
    expect(pickSource({ kind: 'spline', method: 'm', picks, tangents: [null, null], closed: true })).toEqual({
      type: 'picks', method: 'm', picks, tangents: [null, null], closed: true,
    })
    expect(pickSource({ kind: 'circle', method: 'm', picks, tangents: [null, null], closed: true })).toEqual({ type: 'picks', method: 'm', picks })
  })
})

describe('sheets', () => {
  it('turns document units into pixels, bare pixels as they are', () => {
    expect(docToPx({ pxPerMm: { x: 10, y: 20 } }, [1.5, 2])).toEqual([15, 40])
    expect(docToPx({ pxPerMm: null }, [1.5, 2])).toEqual([1.5, 2])
  })

  it('reads the image’s scale wherever its sheet is', () => {
    expect(imageScaleX({ subject: { kind: 'image' }, pxPerMm: { x: 8, y: 8 }, sheets: {} })).toBe(8)
    expect(imageScaleX({ subject: { kind: 'image' }, pxPerMm: null, sheets: {} })).toBeNull()
    const stashed = freshSheet({ x: 12, y: 12 }, 'measured')
    expect(imageScaleX({ subject: { kind: 'section', id: 1 }, pxPerMm: { x: 1, y: 1 }, sheets: { image: stashed } })).toBe(12)
    expect(imageScaleX({ subject: { kind: 'section', id: 1 }, pxPerMm: { x: 1, y: 1 }, sheets: {} })).toBeNull()
  })

  it('finds a section’s elements on the stage or stashed', () => {
    const onStage = [{ id: 1 }] as FlatElement[]
    const stashed = { ...freshSheet({ x: 1, y: 1 }, 'section'), elements: [{ id: 2 }] as FlatElement[] }
    const s = { subject: { kind: 'section' as const, id: 5 }, elements: onStage, sheets: { 'section:6': stashed } }
    expect(sectionElementsOf(s, 5)).toBe(onStage)
    expect(sectionElementsOf(s, 6)).toBe(stashed.elements)
    expect(sectionElementsOf(s, 7)).toEqual([])
  })
})
