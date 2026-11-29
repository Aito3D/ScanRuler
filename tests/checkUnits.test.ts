// SPDX-License-Identifier: AGPL-3.0-only
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'

const CHECK = fileURLToPath(new URL('../scripts/check-units.mjs', import.meta.url))

describe('the display units check', () => {
  let root: string
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  /** The check run over a tree of the given files. */
  const check = (files: Record<string, string>) => {
    root = mkdtempSync(join(tmpdir(), 'units-'))
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(root, path)), { recursive: true })
      writeFileSync(join(root, path), text)
    }
    return spawnSync(process.execPath, [CHECK, root], { encoding: 'utf8' })
  }

  it('fails on mm in JSX text, a string or a template, naming each line', () => {
    const run = check({
      'src/ui/A.tsx': 'export const A = () => <span>12 mm</span>\n',
      'plugins/x/ui/B.ts': "export const b = (n: number) => `${n}mm`\nexport const c = 'area in mm²'\n",
    })
    expect(run.status).toBe(1)
    const out = run.stdout + run.stderr
    expect(out).toContain('src/ui/A.tsx:1')
    expect(out).toContain('plugins/x/ui/B.ts:1')
    expect(out).toContain('plugins/x/ui/B.ts:2')
    expect(out).toContain('(3)')
  })

  it('lets a unit id, a comment, a type, a units-ok line and the agent commands through', () => {
    const run = check({
      'src/ui/A.tsx': [
        "type U = 'mm' | 'in'",
        '// lengths in mm',
        "export const isMm = (u: U) => u === 'mm'",
        "export const id = 'dim-mm' // units-ok: a stored id",
        'export const A = () => <span data-test="len-mm">x</span>',
      ].join('\n'),
      'src/commands/measure.ts': "export const answer = 'distance in mm'\n",
      'src/ui/A.test.ts': "export const t = '3 mm'\n",
    })
    expect(run.stdout + run.stderr).not.toContain('Text that says mm')
    expect(run.status).toBe(0)
  })

  it('does not take a word that only contains mm', () => {
    const run = check({ 'src/ui/A.ts': "export const s = 'summary, comment, mmHg'\n" })
    expect(run.status).toBe(0)
  })
})
