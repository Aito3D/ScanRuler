// SPDX-License-Identifier: AGPL-3.0-only
// The CSP check run against a made-up build and the real public/_headers:
// the workers it names there may load string-built code, and only those.
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'

const CHECK = fileURLToPath(new URL('../scripts/check-csp.mjs', import.meta.url))

describe('the Content-Security-Policy check', () => {
  let dist: string
  afterEach(() => rmSync(dist, { recursive: true, force: true }))

  /** The check run over a dist/assets of the given files. */
  const check = (files: Record<string, string>) => {
    dist = mkdtempSync(join(tmpdir(), 'csp-'))
    mkdirSync(join(dist, 'assets'))
    for (const [name, text] of Object.entries(files)) writeFileSync(join(dist, 'assets', name), text)
    return spawnSync(process.execPath, [CHECK, dist], { encoding: 'utf8' })
  }
  const page = (...workers: string[]) =>
    workers.map((w) => `new Worker(new URL("/assets/${w}", import.meta.url), { type: "module" });`).join('\n')

  it('passes a worker sent unsafe-eval that loads a chunk which needs it', () => {
    const run = check({
      'index-abc12345.js': page('meshWorker-abc12345.js', 'fitWorker-abc12345.js'),
      'meshWorker-abc12345.js': 'import("./manifold-abc12345.js")',
      'manifold-abc12345.js': 'var f = new Function("a", "return a")',
      'fitWorker-abc12345.js': 'postMessage(1)',
    })
    expect(run.stderr).toBe('')
    expect(run.status).toBe(0)
  })

  it('fails a worker that needs unsafe-eval and is not sent it', () => {
    const run = check({
      'index-abc12345.js': page('fitWorker-abc12345.js'),
      'fitWorker-abc12345.js': 'var x = eval("1")',
    })
    expect(run.status).toBe(1)
    expect(run.stderr).toContain("fitWorker loads fitWorker-abc12345.js, which build functions from strings")
  })

  it('fails a worker sent unsafe-eval that loads nothing needing it', () => {
    const run = check({
      'index-abc12345.js': page('reWorker-abc12345.js'),
      'reWorker-abc12345.js': 'postMessage(1)',
    })
    expect(run.status).toBe(1)
    expect(run.stderr).toContain('reWorker is sent')
  })

  it('fails a build with no workers in it', () => {
    const run = check({ 'index-abc12345.js': 'console.log(1)' })
    expect(run.status).toBe(1)
    expect(run.stderr).toContain('no worker scripts found')
  })
})
