// SPDX-License-Identifier: AGPL-3.0-only
// The headless backend: ScanRuler itself run in this process, with no
// browser — no scan, no viewport, nobody watching — in place of the page.
// The engine is a build of the app for Node (npm run build:engine in a
// ScanRuler checkout writes dist-engine/engine.mjs), found by its path and
// loaded as it is: this package names nothing in it and imports nothing from
// the app. It offers the commands that run without the page, with the same
// names, inputs and answers as the page's; the rest answer `unavailable`,
// naming the page mode. One engine to a process — its state is the app's
// own — so two servers started headless share nothing.

import { EventEmitter } from 'node:events'
import { existsSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { RUN_TIMEOUT_MS } from './link.js'
import { toolName } from './tools.js'

/** Where --headless looks: the engine built in the ScanRuler checkout this
 *  package is part of. */
export const CHECKOUT_ENGINE = fileURLToPath(new URL('../../dist-engine/engine.mjs', import.meta.url))

/** Load and start the engine at `file`. Throws, saying what to do, when
 *  there is none there or it is no engine. */
export async function loadEngine(file) {
  if (!existsSync(file)) throw new Error(`There is no ScanRuler engine at ${file}. Build one with "npm run build:engine" in the ScanRuler checkout, or give --engine the path of one.`)
  const mod = await import(pathToFileURL(file).href)
  if (typeof mod.startEngine !== 'function') throw new Error(`${file} is not a ScanRuler engine: it has no startEngine().`)
  return mod.startEngine()
}

/** The engine, as the page link is to the server (link.js): always
 *  connected, its commands what a page would say it has. */
export class EngineLink extends EventEmitter {
  /** @param {{ app: string, version: string, plugins: string[], listCommands(): object[], pageCommands(): string[], run(name: string, input: unknown, onProgress?: (text: string) => void, job?: string, deferred?: boolean, deadline?: number): Promise<unknown>, stop(): Promise<void> }} engine */
  constructor(engine, file) {
    super()
    this.engine = engine
    this.file = file
    this.backend = 'headless'
    this.role = 'headless'
    this.error = null
    this.page = { app: engine.app, version: engine.version, origin: null, plugins: engine.plugins, viewport: false, commands: engine.listCommands() }
  }

  get connected() {
    return true
  }

  /** A command run in the engine; refused with { code, message } as the
   *  page refuses one. `job`, `deferred` and `timeoutMs` as the page link
   *  takes them (link.js, Asker.run): the run kept under its job, its
   *  rebuild left for the last of several changes, and given up on —
   *  refused `timeout` — past its time, which goes to the engine as its
   *  deadline too. An engine built before it took them ignores them. */
  run(name, input, _binaryKey, onProgress, job, deferred = false, timeoutMs = RUN_TIMEOUT_MS) {
    const ran = this.engine.run(name, input, onProgress, job, deferred, Date.now() + timeoutMs).catch((e) => Promise.reject({ code: e?.code ?? 'failed', message: e?.message ?? String(e) }))
    let timer
    const late = new Promise((_, reject) => {
      timer = setTimeout(() => reject({ code: 'timeout', message: `The ScanRuler engine did not answer within ${Math.round(timeoutMs / 100) / 10} s; it runs on, busy with something long.` }), Math.max(0, timeoutMs))
    })
    // Given up on, it may still fail later: heard here, not as an unhandled rejection.
    ran.catch(() => {})
    return Promise.race([ran, late]).finally(() => clearTimeout(timer))
  }

  /** The command behind a tool that needs the page, by the tool's name —
   *  null for one the engine has not got at all. */
  pageCommand(tool) {
    return this.engine.pageCommands().find((name) => toolName({ name }) === tool) ?? null
  }

  waitForPage() {
    return Promise.resolve(true)
  }

  start() {}

  close() {
    void this.engine.stop()
  }
}
