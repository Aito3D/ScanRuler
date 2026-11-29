// SPDX-License-Identifier: AGPL-3.0-only
// The report's French words: every value the journal can carry has one, and the
// lines that format numbers read as a French report should.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fr } from '../src/locale-fr.ts'
import type { Failed } from '../../shared/src/journal.ts'
import type { NoteState } from '../src/journal.ts'

const filled = (s: unknown) => typeof s === 'string' && s.trim().length > 0

test('every status, support, priority, note status, budget and criterion has a French word', () => {
  for (const k of ['done', 'needs_review', 'failed']) assert.ok(filled(fr.status[k]), `status ${k}`)
  for (const k of ['measured', 'partly_supported', 'inferred'] as const) assert.ok(filled(fr.support[k]), `support ${k}`)
  for (const k of ['info', 'correction', 'stop'] as const) assert.ok(filled(fr.priority[k]), `priority ${k}`)
  const noteStatuses: NoteState['status'][] = ['pending', 'read', 'applied', 'declined']
  for (const k of noteStatuses) assert.ok(filled(fr.noteStatus[k]), `note ${k}`)
  for (const k of ['turns', 'tokens', 'wall_clock', 'corrections']) assert.ok(filled(fr.budgetWhat[k]), `budget ${k}`)
  const criteria: Failed['criterion'][] = ['bodies', 'within', 'deviation', 'volume', 'place']
  const words = criteria.map((criterion) => fr.failedWord({ criterion, value: null, limit: 0 }))
  for (const [i, w] of words.entries()) assert.ok(filled(w), `failed ${criteria[i]}`)
  assert.equal(new Set(words).size, criteria.length, 'each criterion its own words')
  for (const k of ['bodies', 'deviation', 'volume', 'place'] as const) assert.ok(filled(fr.criterion[k]))
})

test('table heads match their rows: four columns each', () => {
  for (const cols of [fr.criterionCols, fr.featureCols, fr.roundingCols]) assert.equal(cols.length, 4)
})

test('formatted lines', () => {
  assert.equal(fr.title('j1'), 'Rapport Eitri — j1')
  assert.equal(fr.criterion.within(0.1), 'Part du scan dans ±0.1 mm')
  assert.equal(fr.profile('usine', 'Usinée'), 'Profil « Usinée » (usine)')
  assert.equal(fr.correctionLine('Hole', 'refit', '9.8', '10.0', true), 'Hole : cotes réajustées au scan, 9.8 → 10.0 — conservée')
  assert.equal(fr.correctionLine('Hole', 'manual', 'a', 'b', false), 'Hole : manual, a → b — annulée')
  assert.equal(fr.excusedLine('excess', 1.234, 149.6, [1, 2.25, -3], 'note n1'), 'matière en plus, 1.23 mm, 150 mm³ en (1.0, 2.3, -3.0) — note n1')
  assert.equal(fr.excusedLine('odd', undefined, undefined, undefined, 'why'), 'odd — why', 'unknown kind as is, missing readings left out')
  assert.equal(fr.validationLine('checkpoint', 0, true, '97 %'), 'point de contrôle : critères atteints (97 %)')
  assert.equal(fr.validationLine('final', 2, false, '80 %'), 'validation finale, passe 2 : critères non atteints (80 %)')
  assert.equal(fr.unlabelled(3), '3 fonction(s) sans étayage indiqué : à vérifier.')
})
