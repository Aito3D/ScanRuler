// SPDX-License-Identifier: AGPL-3.0-only
// The plan as the planner answers it, checked; and the plan made with no LLM
// (the mock), straight from the feature graph.
import type { FeatureGraph, Plan } from '../../../shared/src/journal.ts'

/** The JSON in a planner's answer, checked field by field; throws on anything else. */
export function parsePlan(text: string): Plan {
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end < start) throw new Error('no JSON object in the answer')
  const raw = JSON.parse(text.slice(start, end + 1)) as Record<string, any>
  if (typeof raw.archetype !== 'string' || !Array.isArray(raw.groups)) throw new Error('archetype and groups are required')
  const str = (v: unknown, max = 400) => (typeof v === 'string' ? v.slice(0, max) : '')
  return {
    archetype: str(raw.archetype, 40),
    groups: raw.groups.slice(0, 30).map((g: any) => ({
      name: str(g?.name, 120),
      features: (Array.isArray(g?.features) ? g.features : []).slice(0, 40).map((f: any) => ({
        kind: str(f?.kind, 40),
        purpose: str(f?.purpose),
        ...(f?.basis ? { basis: str(f.basis, 120) } : {}),
        ...(f?.values && typeof f.values === 'object' && !Array.isArray(f.values) ? { values: Object.fromEntries(Object.entries(f.values).filter(([, v]) => typeof v === 'number' || typeof v === 'string').slice(0, 20)) } : {}),
      })),
    })),
    assumptions: (Array.isArray(raw.assumptions) ? raw.assumptions : []).slice(0, 20).map((a: unknown) => str(a)),
  }
}

const round = (v: number) => Math.round(v * 100) / 100

/** A plan from the graph alone: what the mock agent stands on, and a floor for tests. */
export function planFromGraph(g: FeatureGraph): Plan {
  const bosses = g.cylinders.filter((c) => c.kind === 'boss')
  const holes = g.cylinders.filter((c) => c.kind === 'hole')
  const turned = bosses.length > 0 && g.axes.length === 1 && holes.every((h) => g.axes[0].radii.includes(h.radius))
  const base = turned
    ? { kind: 'revolve', purpose: 'turned profile about the shared axis', basis: g.axes[0].id, values: Object.fromEntries(bosses.map((b) => [`d_${b.id}`, round(2 * b.radius)])) }
    : { kind: 'extrude', purpose: 'base body from its outline', basis: g.extrusions[0]?.planes.join(' ') ?? '', values: g.extrusions[0] ? { depth: round(g.extrusions[0].depth) } : {} }
  const groups: Plan['groups'] = [{ name: 'Base body', features: [{ kind: 'sketch', purpose: 'outline' }, base] }]
  if (holes.length && !turned) groups.push({ name: 'Holes', features: holes.map((h) => ({ kind: 'hole', purpose: `through hole Ø${round(2 * h.radius)}`, basis: h.id, values: { diameter: round(2 * h.radius) } })) })
  return { archetype: turned ? 'turned' : 'prismatic', groups, assumptions: ['made from the feature graph alone'] }
}
