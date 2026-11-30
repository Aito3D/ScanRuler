// SPDX-License-Identifier: AGPL-3.0-only
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { intakeInput, parseDraft } from '../src/intake.ts'

test('the intake answer is read as a brief and at most five well-formed questions', () => {
  const d = parseDraft(`Here: {"brief": " Cache de pompe, PA6 injecté. ", "questions": [
    {"question": "Symétrique en X = 0 ?", "options": ["oui", "non"], "answer": "oui"},
    {"question": "Cassage d'arêtes ?", "options": ["aucun", "0,2 mm", "0,5 mm"], "answer": "1 mm"},
    {"question": "Une seule option", "options": ["oui"], "answer": "oui"},
    {"question": "", "options": ["a", "b"]},
    {"question": "q4", "options": ["a", "b"]}, {"question": "q5", "options": ["a", "b"]}, {"question": "q6", "options": ["a", "b"]}, {"question": "q7", "options": ["a", "b"]}]}`)
  assert.equal(d.brief, 'Cache de pompe, PA6 injecté.')
  assert.deepEqual(d.questions.map((q) => q.question), ['Symétrique en X = 0 ?', "Cassage d'arêtes ?", 'q4', 'q5', 'q6'])
  assert.equal(d.questions[1].answer, 'aucun', 'an answer not among the options falls back to the first')
  assert.throws(() => parseDraft('{"questions": []}'), /no brief/)
  assert.throws(() => parseDraft('no json'))
})

test('the intake is told when there is no description and no picture', () => {
  assert.match(intakeInput('', { planes: [] }, { tolerance: 0.2 }, false), /Description from the person: none[\s\S]*No picture/)
})
