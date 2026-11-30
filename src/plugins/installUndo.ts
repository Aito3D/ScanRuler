// SPDX-License-Identifier: AGPL-3.0-only
// What a plugin's install() registered, taken out again should it throw part
// way: a plugin left out of the installed list must not leave commands, a
// readout section or the rest behind it (see registry.ts installEnabled).

let collecting: (() => void)[] | null = null

/** A registry's register function, its undo noted while a plugin installs. */
export function undoable<A extends unknown[]>(register: (...args: A) => () => void): (...args: A) => () => void {
  return (...args) => noteUndo(register(...args))
}

/** An undo noted for the plugin installing now, if any: for registries
 *  plugins import directly rather than through api.ts. */
export function noteUndo(undo: () => void): () => void {
  collecting?.push(undo)
  return undo
}

/** Run an install; should it throw, undo what it registered, last first,
 *  and throw on. */
export function installOrUndo(install: () => void): void {
  const undos: (() => void)[] = []
  const outer = collecting
  collecting = undos
  try {
    install()
  } catch (error) {
    for (const undo of undos.reverse()) {
      try {
        undo()
      } catch {
        // The rest are still taken out.
      }
    }
    throw error
  } finally {
    collecting = outer
  }
}
