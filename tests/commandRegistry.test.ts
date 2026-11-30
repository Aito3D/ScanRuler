// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { commandRunning, configureCommands, useCommandActivity } from '../src/commands/activity'
import { listCommands, registerCommands, runCommand } from '../src/commands/registry'
import { bool, num, obj, SCHEMA_BUDGET, schemaWeight, str, type JsonSchema } from '../src/commands/schema'
import { registerCoreCommands } from '../src/commands/core'
import { flatCommands } from '../src/commands/core/flat'
import { sectionCommands } from '../src/commands/core/section'
import { viewCommands } from '../src/commands/core/view'
import { CommandError, type Command } from '../src/commands/types'
import { clearHistory, useHistory } from '../src/state/historyStore'
import { useStore } from '../src/state/store'

const counter = { value: 0 }
const bump: Command<{ by?: number }> = {
  name: 'bump',
  title: 'Bump the counter',
  description: 'Adds to it.',
  input: obj({ by: num() }),
  // A change the history sees: the element counter.
  run: async ({ by = 1 }) => {
    useStore.setState((s) => ({ nextNumber: s.nextNumber + by }))
    counter.value += by
    return { value: counter.value }
  },
}
const read: Command = {
  name: 'read',
  title: 'Read the counter',
  description: 'Reads it.',
  input: obj({}),
  readOnly: true,
  run: async () => ({ value: counter.value }),
}

let unregister: () => void
beforeEach(() => {
  counter.value = 0
  useStore.setState(useStore.getInitialState(), true)
  clearHistory()
  unregister = registerCommands('test', [bump, read])
})
afterEach(() => unregister())

const code = async (p: Promise<unknown>) => {
  try {
    await p
  } catch (e) {
    return e instanceof CommandError ? e.code : `not a CommandError: ${String(e)}`
  }
  return 'resolved'
}

describe('the command registry', () => {
  it('lists commands under namespace.verb with their schemas', () => {
    const listed = listCommands().filter((c) => c.name.startsWith('test.'))
    expect(listed.map((c) => c.name)).toEqual(['test.bump', 'test.read'])
    expect(listed[0]).toMatchObject({ title: 'Bump the counter', readOnly: false, returnsFile: false, input: { type: 'object' } })
    expect(listed[1].readOnly).toBe(true)
  })

  it('refuses a second command of one name, and a name that is not namespace.verb', () => {
    expect(() => registerCommands('test', [bump])).toThrow('Two commands share the name "test.bump"')
    expect(() => registerCommands('Test', [{ ...bump, name: 'other' }])).toThrow('is not a command name')
    expect(() => registerCommands('test', [{ ...bump, name: 'x', input: { type: 'string' } }])).toThrow('must take an object')
  })

  it('adds none of a list refused part way, nor a list naming one command twice', () => {
    expect(() => registerCommands('half', [{ ...bump, name: 'first' }, { ...bump, name: 'second', input: { type: 'string' } }])).toThrow('must take an object')
    expect(() => registerCommands('half', [{ ...bump, name: 'twice' }, { ...bump, name: 'twice' }])).toThrow('Two commands share the name "half.twice"')
    expect(listCommands().some((c) => c.name.startsWith('half.'))).toBe(false)
    // Nothing left behind to clash with the list put right.
    registerCommands('half', [{ ...bump, name: 'first' }])()
  })

  it('refuses a command whose schema an agent’s client would drop, and holds the app’s own within it', () => {
    // Nested past the budget, then wide past it.
    let deep: JsonSchema = num()
    for (let i = 0; i < SCHEMA_BUDGET.depth; i++) deep = obj({ x: deep })
    expect(schemaWeight(deep).depth).toBeGreaterThan(SCHEMA_BUDGET.depth)
    expect(() => registerCommands('test', [{ ...bump, name: 'deep', input: deep }])).toThrow(/nested \d+ deep — past 8000 bytes and 12 deep/)
    const wide = obj(Object.fromEntries(Array.from({ length: 400 }, (_, i) => [`field${i}`, num(`The field numbered ${i}.`)])))
    expect(() => registerCommands('test', [{ ...bump, name: 'wide', input: wide }])).toThrow(/an agent's client may drop it/)
    expect(listCommands().some((c) => c.name === 'test.deep' || c.name === 'test.wide')).toBe(false)
    registerCoreCommands()
    for (const c of listCommands()) {
      const w = schemaWeight(c.input)
      expect(w.bytes <= SCHEMA_BUDGET.bytes && w.depth <= SCHEMA_BUDGET.depth, `${c.name}: ${w.bytes} bytes, ${w.depth} deep`).toBe(true)
    }
  })

  it('refuses an unknown command and an input that does not fit, as CommandErrors', async () => {
    expect(await code(runCommand('test.nope'))).toBe('unknown_command')
    expect(await code(runCommand('test.bump', { by: 'two' }))).toBe('invalid_input')
    expect(await code(runCommand('test.bump', { bye: 1 }))).toBe('invalid_input')
    expect(counter.value).toBe(0)
  })

  it('runs a command as one undo step under its title', async () => {
    expect(await runCommand('test.bump', { by: 2 })).toEqual({ value: 2 })
    expect(useHistory.getState().past.map((e) => e.label)).toEqual(['Agent: bump the counter'])
  })

  it('runs read-only commands at once, outside the history', async () => {
    expect(await runCommand('test.read')).toEqual({ value: 0 })
    expect(useHistory.getState().past).toHaveLength(0)
  })

  it('refuses a changing command while the session is busy, and says with what', async () => {
    const restore = configureCommands({ busy: () => 'a file is being read' })
    try {
      const refused = runCommand('test.bump').catch((e: CommandError) => e)
      const e = (await refused) as CommandError
      expect(e.code).toBe('busy')
      expect(e.message).toContain('a file is being read')
      // Reading is never in the way.
      expect(await runCommand('test.read')).toEqual({ value: 0 })
    } finally {
      restore()
    }
  })

  it('runs changing commands one after the other, and says which is running', async () => {
    const seen: (string | null)[] = []
    const slow: Command = {
      name: 'slow',
      title: 'Slow',
      description: '',
      input: obj({}),
      run: async () => {
        seen.push(useCommandActivity.getState().running?.name ?? null)
        await new Promise((r) => setTimeout(r, 20))
        return counter.value
      },
    }
    const off = registerCommands('test', [slow])
    try {
      const first = runCommand('test.slow')
      const second = runCommand('test.bump')
      const third = runCommand('test.slow')
      expect(await first).toBe(0)
      expect(await second).toEqual({ value: 1 })
      expect(await third).toBe(1)
      expect(seen).toEqual(['test.slow', 'test.slow'])
      expect(commandRunning()).toBe(false)
    } finally {
      off()
    }
  })

  it('marks the history behind the changes asked before the mark, not beside them', async () => {
    registerCoreCommands()
    const slowBump: Command = {
      name: 'creep',
      title: 'Bump slowly',
      description: '',
      input: obj({}),
      run: async () => {
        await new Promise((r) => setTimeout(r, 20))
        useStore.setState((s) => ({ nextNumber: s.nextNumber + 1 }))
        return null
      },
    }
    const off = registerCommands('test', [slowBump])
    try {
      const change = runCommand('test.creep')
      const mark = (await runCommand('history.checkpoint')) as { steps: number }
      await change
      // Taken at once, the mark would sit under the change, and a rollback to it undo that change.
      expect(mark.steps).toBe(1)
      expect(useHistory.getState().past).toHaveLength(1)
    } finally {
      off()
    }
  })

  it('runs the commands that set or picture the viewport one at a time, other reads beside them', async () => {
    // A stand-in for the one camera: each picture aims it, waits frames,
    // and captures what it points at — the race two pictures at once ran.
    let camera = ''
    const log: string[] = []
    const frame = () => new Promise((r) => setTimeout(r, 5))
    const picture: Command<{ view: string; fail?: boolean }> = {
      name: 'picture',
      title: 'Picture',
      description: '',
      input: obj({ view: str(), fail: bool() }),
      readOnly: true,
      returnsImage: true,
      scene: true,
      run: async ({ view, fail }) => {
        log.push(`start ${view}`)
        const before = camera
        camera = view
        await frame()
        await frame()
        const captured = camera
        await frame()
        camera = before
        log.push(`end ${view}`)
        if (fail) throw new Error('no picture')
        return captured
      },
    }
    const aside: Command = {
      name: 'aside',
      title: 'Aside',
      description: '',
      input: obj({}),
      readOnly: true,
      run: async () => {
        await frame()
        log.push('aside')
        return camera
      },
    }
    const off = registerCommands('test', [picture as Command<never>, aside])
    try {
      const a = runCommand('test.picture', { view: 'top' })
      const b = runCommand('test.picture', { view: 'front', fail: true }).catch((e: CommandError) => e.code)
      const c = runCommand('test.picture', { view: 'iso' })
      const d = runCommand('test.aside')
      expect(await a).toBe('top')
      expect(await b).toBe('failed')
      expect(await c).toBe('iso')
      // The read that touches no viewport ran at once, inside the first
      // picture; a failed picture lets the next one go.
      expect(await d).toBe('top')
      expect(log).toEqual(['start top', 'aside', 'end top', 'start front', 'end front', 'start iso', 'end iso'])
      expect(camera).toBe('')
    } finally {
      off()
    }
  })

  it('marks view.set, view.render, section.render and flat.render as taking the viewport, and nothing else of the app’s', () => {
    const marked = [...viewCommands.map((c) => ['view', c] as const), ...sectionCommands.map((c) => ['section', c] as const), ...flatCommands.map((c) => ['flat', c] as const)]
      .filter(([, c]) => (c as Command).scene)
      .map(([ns, c]) => `${ns}.${c.name}`)
    expect(marked.sort()).toEqual(['flat.render', 'section.render', 'view.render', 'view.set'])
  })

  it('turns any failure into a CommandError and runs the next command regardless', async () => {
    const broken: Command = { name: 'broken', title: 'Broken', description: '', input: obj({}), run: async () => { throw new Error('it broke') } }
    const off = registerCommands('test', [broken])
    try {
      const e = await runCommand('test.broken').catch((x: CommandError) => x)
      expect(e).toBeInstanceOf(CommandError)
      expect((e as CommandError).code).toBe('failed')
      expect((e as CommandError).message).toBe('it broke')
      expect(await runCommand('test.bump')).toEqual({ value: 1 })
    } finally {
      off()
    }
  })

  it('takes the commands out again', () => {
    unregister()
    expect(listCommands().some((c) => c.name.startsWith('test.'))).toBe(false)
    unregister = registerCommands('test', [bump, read])
  })
})

describe('changes that wait, and the marks they leave', () => {
  const slow = (name: string, log: string[]): Command => ({
    name,
    title: name,
    description: '',
    input: obj({}),
    run: async () => {
      await new Promise((r) => setTimeout(r, 30))
      log.push(name)
      return null
    },
  })

  it('refuses a change whose turn comes past its deadline, running nothing', async () => {
    const log: string[] = []
    const off = registerCommands('test', [slow('first', log), slow('late', log)])
    try {
      const first = runCommand('test.first')
      // Its caller stops waiting before the change ahead of it is done.
      const late = runCommand('test.late', {}, undefined, undefined, false, Date.now() + 5)
      expect(await code(late)).toBe('timeout')
      await first
      expect(log).toEqual(['first'])
      // A deadline still ahead is no refusal.
      await runCommand('test.late', {}, undefined, undefined, false, Date.now() + 60_000)
      expect(log).toEqual(['first', 'late'])
    } finally {
      off()
    }
  })

  it('a read that leaves something behind waits for the changes before it, and is no step of the history', async () => {
    const log: string[] = []
    const marking: Command<{ mark?: boolean }> = {
      name: 'marking',
      title: 'Marking',
      description: '',
      input: obj({ mark: bool() }),
      readOnly: true,
      queues: ({ mark }) => mark === true,
      run: async ({ mark }) => {
        log.push(mark ? 'mark' : 'read')
        if (mark) useStore.setState((s) => ({ nextNumber: s.nextNumber + 1 }))
        return null
      },
    }
    const off = registerCommands('test', [slow('first', log), marking])
    try {
      const first = runCommand('test.first')
      await Promise.all([runCommand('test.marking', { mark: true }), runCommand('test.marking'), first])
      expect(log).toEqual(['read', 'first', 'mark'])
      // The mark changed the store, yet left no step to undo.
      expect(useStore.getState().nextNumber).toBeGreaterThan(useStore.getInitialState().nextNumber)
      expect(useHistory.getState().past).toHaveLength(0)
    } finally {
      off()
    }
  })

  it('lists a change that is no step of the history as such', () => {
    registerCoreCommands()
    const listed = Object.fromEntries(listCommands().map((c) => [c.name, c]))
    expect(listed['history.checkpoint'].history).toBe(false)
    expect(listed['test.bump'].history).toBeUndefined()
    expect(listed['test.read'].history).toBeUndefined()
  })

  it('a checkpoint on an empty history refuses a restore once steps after it were let go, or the history started afresh', async () => {
    registerCoreCommands()
    const { checkpoint } = (await runCommand('history.checkpoint')) as { checkpoint: string }
    for (let i = 0; i < 65; i++) await runCommand('test.bump')
    expect(useHistory.getState().past).toHaveLength(64)
    expect(await code(runCommand('history.restore', { checkpoint }))).toBe('invalid_state')
    expect(useHistory.getState().past).toHaveLength(64)

    clearHistory()
    const again = (await runCommand('history.checkpoint')) as { checkpoint: string }
    await runCommand('test.bump')
    clearHistory()
    await runCommand('test.bump')
    expect(await code(runCommand('history.restore', { checkpoint: again.checkpoint }))).toBe('invalid_state')
    expect(useHistory.getState().past).toHaveLength(1)
  })
})
