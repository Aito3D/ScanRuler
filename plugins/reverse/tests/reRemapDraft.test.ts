// SPDX-License-Identifier: AGPL-3.0-only
// A scan renumbered under an open Fit Surface box: the box's region is
// carried onto the new numbering, as the saved surfaces' are.
import { beforeAll, describe, expect, it } from 'vitest'
import { scanRemapped } from '../../../src/app/scanEvents'
import plugin from '../plugin'
import { useReverse } from '../state/reStore'
import type { FeatureDraft } from '../state/reTypes'
import { resetReverse } from './reReset'

beforeAll(() => plugin.install?.())

describe('a scan renumbered', () => {
  it('carries an open surface box’s region onto the new numbering', () => {
    resetReverse()
    const draft = { kind: 'surface', region: new Uint32Array([0, 2, 4]) } as unknown as FeatureDraft
    useReverse.setState({ featureDraft: draft })
    scanRemapped((ids) => ids.map((i) => i + 10))
    const after = useReverse.getState().featureDraft as unknown as { region: Uint32Array }
    expect([...after.region]).toEqual([10, 12, 14])
  })
})
