// SPDX-License-Identifier: AGPL-3.0-only
// npm --prefix orchestrator run sync:check — after pulling upstream: where the
// checkout stands against the pinned upstream, build it, check the adapter's
// contract, run the regression set (mock agent) and the test suite, and say
// what broke. --no-build skips the build, --offline the fetch, --agent claude
// runs the regression set with the real agent (costs tokens).
import { execFileSync, spawnSync } from 'node:child_process'
import { readFileSync, realpathSync, rmSync, writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { parseArgs } from 'node:util'
import { pathToFileURL } from 'node:url'
import { binaryStl, syntheticFixtures } from './fixtures.ts'
import { PIN_PATH, readPin } from './metrics.ts'
import { regress, regressTable, saveRegress } from './regress.ts'
import { REPO } from './upstream-adapter/index.ts'
import { checkContract } from './upstream-adapter/contract.ts'

const git = (...args: string[]) => {
  try {
    return execFileSync('git', args, { cwd: REPO, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  } catch {
    return null
  }
}

/** Where the checkout stands: the upstream commit it holds, against the pin and upstream's head. */
export function upstreamStatus() {
  const pin = readPin()
  const held = git('merge-base', 'HEAD', 'upstream-main') ?? git('merge-base', 'HEAD', 'upstream/main')
  const head = git('rev-parse', 'upstream/main')
  const count = (a: string | null | undefined, b: string | null | undefined) => (a && b ? Number(git('rev-list', '--count', `${a}..${b}`) ?? NaN) : NaN)
  return {
    pinned: pin?.commit ?? null,
    held,
    upstreamHead: head,
    heldSincePin: count(pin?.commit, held),
    behindUpstream: count(held, head),
    appVersion: JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8')).version as string,
    pinnedVersion: pin?.appVersion ?? null,
  }
}

/** Pins the upstream the checkout holds now: run once sync:check is green. */
export function pinUpstream(): string {
  const s = upstreamStatus()
  if (!s.held) throw new Error('No upstream-main branch to pin: git fetch upstream && git branch upstream-main upstream/main')
  const pin = { upstream: 'CNCKitchen/ScanRuler', commit: s.held, appVersion: s.appVersion, mcpVersion: JSON.parse(readFileSync(join(REPO, 'mcp/package.json'), 'utf8')).version, pinnedOn: new Date().toISOString().slice(0, 10) }
  writeFileSync(PIN_PATH, `${JSON.stringify(pin, null, 2)}\n`)
  return `${pin.commit.slice(0, 7)} (${pin.appVersion})`
}

async function main() {
  const { values } = parseArgs({ options: { 'no-build': { type: 'boolean', default: false }, offline: { type: 'boolean', default: false }, agent: { type: 'string', default: 'mock' } } })
  const broke: string[] = []
  const step = (s: string) => console.log(`\n== ${s}`)

  step('upstream')
  if (!values.offline) git('fetch', '--quiet', 'upstream')
  const s = upstreamStatus()
  console.log(`pinned   ${s.pinned?.slice(0, 7) ?? 'none'} (${s.pinnedVersion ?? '?'})`)
  console.log(`held     ${s.held?.slice(0, 7) ?? '?'} (${s.appVersion}), ${Number.isNaN(s.heldSincePin) ? '?' : s.heldSincePin} upstream commits since the pin`)
  console.log(`upstream ${s.upstreamHead?.slice(0, 7) ?? '?'}, ${Number.isNaN(s.behindUpstream) ? '?' : s.behindUpstream} commits not merged yet`)
  const changed = s.pinned && s.held ? git('diff', '--name-only', s.pinned, s.held, '--', 'mcp/', 'plugins/reverse/app/', 'src/commands/') : null
  if (changed) console.log(`upstream files Eitri leans on that changed since the pin:\n  ${changed.split('\n').join('\n  ')}`)

  if (!values['no-build']) {
    step('build upstream')
    for (const [cmd, args] of [
      ['npm', ['ci', '--no-audit', '--no-fund']],
      ['npm', ['--prefix', 'mcp', 'ci', '--no-audit', '--no-fund']],
      ['npm', ['run', 'build']],
    ] as const) {
      const r = spawnSync(cmd, [...args], { cwd: REPO, stdio: ['ignore', 'ignore', 'pipe'], encoding: 'utf8' })
      console.log(`${r.status === 0 ? 'ok  ' : 'FAIL'} ${cmd} ${args.join(' ')}`)
      if (r.status !== 0) {
        broke.push(`build: ${cmd} ${args.join(' ')}\n${(r.stderr ?? '').split('\n').slice(-15).join('\n')}`)
        break
      }
    }
  }

  if (!broke.length) {
    step('adapter contract')
    const scan = join(mkdtempSync(join(tmpdir(), 'eitri-sync-')), 'plate-hole.stl')
    writeFileSync(scan, binaryStl(syntheticFixtures().find((f) => f.name === 'plate-hole')!.tris))
    try {
      const { items, appVersion } = await checkContract(scan)
      const bad = items.filter((i) => !i.ok)
      console.log(`${items.length - bad.length}/${items.length} items hold (app ${appVersion})`)
      for (const b of bad) broke.push(`contract: ${b.item}: ${b.detail ?? 'failed'}`)
    } catch (e) {
      broke.push(`contract: could not run: ${e instanceof Error ? e.message : e}`)
    } finally {
      rmSync(dirname(scan), { recursive: true, force: true })
    }

    step(`regression set (${values.agent} agent)`)
    const results = await regress({ agent: values.agent === 'claude' ? 'claude' : 'mock', log: (l) => console.log(`  ${l}`) })
    console.log(regressTable(results))
    console.log(`saved: ${saveRegress(results, values.agent)}`)
    for (const r of results.filter((x) => !x.ok)) broke.push(`regression: ${r.fixture}: ${r.checks.filter((c) => !c.ok).map((c) => c.what).join(', ')}`)

    step('test suite')
    const t = spawnSync('npm', ['test'], { cwd: join(REPO, 'orchestrator'), encoding: 'utf8' })
    const summary = (t.stdout ?? '').split('\n').filter((l) => /^ℹ (tests|pass|fail|skipped)/.test(l))
    console.log(summary.join('\n'))
    for (const l of (t.stdout ?? '').split('\n').filter((l) => /^✖ /.test(l))) if (!broke.includes(`tests: ${l.slice(2)}`)) broke.push(`tests: ${l.slice(2)}`)
  }

  step('result')
  if (broke.length) {
    console.log(`What broke (${broke.length}):\n- ${[...new Set(broke)].join('\n- ')}`)
    process.exit(1)
  }
  console.log(s.held && s.held !== s.pinned ? `All green. Pin it: npm --prefix orchestrator run eitri -- sync-pin` : 'All green; the pin is current.')
}

// As a URL from the real path: a symlinked or space-holding path never matches a hand-built file:// string.
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) await main()
