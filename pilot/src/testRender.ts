// SPDX-License-Identifier: AGPL-3.0-only
// For the component tests: Node strips types from .ts but cannot load .tsx, so
// this hook compiles .tsx with the TypeScript the build already uses. Import it
// first, then the components with `await import('./X.tsx')`: a static import
// would be loaded before the hook is in place.
import { registerHooks } from 'node:module'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import type { ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

registerHooks({
  load(url, context, next) {
    if (!url.startsWith('file:') || !url.endsWith('.tsx')) return next(url, context)
    const { outputText } = ts.transpileModule(readFileSync(fileURLToPath(url), 'utf8'), {
      fileName: fileURLToPath(url),
      compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
    })
    return { format: 'module', source: outputText, shortCircuit: true }
  },
})

/** The element as HTML, with React's text-node separators taken out so text can be matched whole. */
export const render = (el: ReactElement) => renderToStaticMarkup(el).replace(/<!-- -->/g, '')

/** The text a person reads, tags taken out. */
export const text = (html: string) => html.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
