// SPDX-License-Identifier: AGPL-3.0-only
// What Eitri expects of upstream, checked against a live tab: every tool it or
// its agent relies on exists with the parameters it passes, and their answers
// carry the fields it reads. After an upstream merge, a failure here names what
// moved, before a job finds out.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AGENT_BLOCKED, agentTools, openScanForModelling, startUpstream, type Upstream, type UpstreamTool } from './index.ts'

/** Tools by name, with the parameters Eitri passes to them. */
export const TOOLS_USED: Record<string, string[]> = {
  // The adapter's own calls.
  scanruler_wait: ['for', 'timeoutSeconds', 'job'],
  scan_open: ['path', 'units', 'discard'],
  workspace_set: ['workspace'],
  session_state: [],
  project_load: ['path', 'discard'],
  project_save: ['path', 'overwrite'],
  scan_qa: [],
  scan_segment: ['limit', 'mark'],
  element_fit_marked: ['kind', 'marked'],
  element_remove: ['element'],
  element_construct: ['kind', 'method', 'params', 'name'],
  section_cut: ['across', 'offset', 'name'],
  reverse_section_fit: ['section', 'candidates', 'maxChains'],
  scan_heightmap: ['axis', 'plane', 'levels'],
  scan_draft: ['pull', 'patches'],
  reverse_build: ['features'],
  reverse_feature_list: ['detail'],
  reverse_feature_add: ['feature', 'features', 'detail'],
  reverse_feature_update: ['feature', 'set', 'detail'],
  reverse_feature_refit: ['feature', 'fields', 'detail'],
  reverse_body_compare: ['detail', 'tolerance'],
  reverse_body_review: ['tolerance', 'picture'],
  reverse_body_probe: ['points'],
  reverse_export_step: ['verify', 'path'],
  reverse_export_stl: ['resolution', 'path', 'overwrite'],
  history_checkpoint: [],
  history_restore: ['checkpoint'],
  // Named in the agent's system prompt.
  guide_read: ['topic'],
  scanruler_batch: ['calls'],
  reverse_parameter_set: [],
  reverse_sketch_edit: [],
  reverse_note_add: [],
  reverse_plan_set: [],
}

/** Tools refused to the agent: if upstream renamed one, the refusal would quietly lapse. */
export const BLOCKED_MUST_EXIST = [...AGENT_BLOCKED]

/** The guides the system prompt sends the agent to. */
export const GUIDES_USED = ['model', 'scan-to-cad']

export interface ContractItem {
  item: string
  ok: boolean
  detail?: string
}

const has = (v: unknown, path: string): boolean => {
  let x: any = v
  for (const k of path.split('.')) {
    if (x === null || x === undefined) return false
    x = /^\d+$/.test(k) ? x[Number(k)] : x[k]
  }
  return x !== undefined
}

/** The static half: tool names and parameters, from the tool list. */
export function checkTools(tools: UpstreamTool[]): ContractItem[] {
  const byName = new Map(tools.map((t) => [t.name, t]))
  const out: ContractItem[] = []
  for (const [name, params] of Object.entries(TOOLS_USED)) {
    const t = byName.get(name)
    if (!t) {
      out.push({ item: `tool ${name}`, ok: false, detail: 'missing' })
      continue
    }
    const props = Object.keys((t.inputSchema.properties as Record<string, unknown>) ?? {})
    const gone = params.filter((p) => !props.includes(p))
    out.push({ item: `tool ${name}`, ok: gone.length === 0, ...(gone.length ? { detail: `parameters gone: ${gone.join(', ')}` } : {}) })
  }
  for (const name of BLOCKED_MUST_EXIST) out.push({ item: `blocked ${name}`, ok: byName.has(name), ...(byName.has(name) ? {} : { detail: 'renamed or gone: the agent block no longer applies to it' }) })
  const offered = agentTools(tools).length
  out.push({ item: 'agent tool set', ok: offered >= 60, detail: `${offered} tools offered` })
  return out
}

/** The live half: on a scan whose answer is known, the answers carry the fields Eitri reads. */
export async function checkAnswers(up: Upstream, scanPath: string, outDir: string): Promise<ContractItem[]> {
  const out: ContractItem[] = []
  const expect = async (item: string, run: () => Promise<unknown>, fields: string[]) => {
    try {
      const a = await run()
      const gone = fields.filter((f) => !has(a, f))
      out.push({ item, ok: gone.length === 0, ...(gone.length ? { detail: `fields gone: ${gone.join(', ')}` } : {}) })
      return a
    } catch (e) {
      out.push({ item, ok: false, detail: e instanceof Error ? e.message.slice(0, 300) : String(e) })
      return null
    }
  }
  const scan = await openScanForModelling(up, scanPath)
  out.push({ item: 'answer scan_open', ok: has(scan, 'bounds.min') && has(scan, 'triangles') })
  await expect('answer session_state', () => up.call('session_state'), ['scan.bounds', 'app.version'])
  const guides = (await expect('answer guide_read', () => up.call('guide_read'), ['guides'])) as { guides?: { topic: string }[] } | null
  const topics = guides?.guides?.map((g) => g.topic) ?? []
  for (const g of GUIDES_USED) out.push({ item: `guide ${g}`, ok: topics.includes(g) })
  await expect('answer scan_qa', () => up.call('scan_qa'), ['noise.median'])
  const segmented = await expect('answer scan_segment', () => up.call('scan_segment', { limit: 200 }), ['regions.0.normal', 'regions.0.point', 'regions.0.sigma', 'regions.0.area', 'regions.0.box', 'curvedRuns.0.regions', 'curvedRuns.0.cylinder.radius', 'curvedRuns.0.cylinder.axis'])
  await expect('answer section_cut', () => up.call('section_cut', { across: 'XY', offset: 4, name: 'C section' }), ['section.id'])
  await expect('answer reverse_section_fit', () => up.call('reverse_section_fit', { section: 'C section', candidates: false, maxChains: 40 }), ['plane.normal', 'plane.basisU', 'plane.basisV', 'sketch', 'chains.0.closed', 'chains.0.pieces.0.kind', 'chains.0.pieces.0.world'])
  await expect('answer scan_heightmap', () => up.call('scan_heightmap', { axis: '-z', levels: true }), ['levels.0.height', 'levels.0.sigma', 'levels.0.area', 'levels.0.box', 'levels.0.plane.origin'])
  await expect('answer scan_draft', () => up.call('scan_draft', { pull: [0, 0, 1], patches: 14 }), ['patches.0.draftDeg', 'patches.0.sigmaDeg', 'patches.0.facing', 'patches.0.centroid', 'patches.0.area'])
  await expect('answer element_construct', () => up.call('element_construct', { kind: 'plane', method: 'plane-coords', params: { nx: 0, ny: 0.6, nz: 0.8, px: 0, py: 0, pz: 0 }, name: 'C plane' }), ['element.fit.normal'])
  await expect(
    'answer reverse_feature_add',
    () =>
      up.call('reverse_feature_add', {
        features: [
          { kind: 'sketch', name: 'C outline', plane: { kind: 'world', axis: 'z' }, sketch: { shapes: [{ kind: 'rectangle', id: 1, from: [0, 0], to: [60, 40] }] } },
          { kind: 'extrude', name: 'C plate', sketchId: 'C outline', regions: 'all', extent: { kind: 'distance', from: 0, to: 8.3 }, op: 'new' },
        ],
        detail: 'none',
      }),
    [],
  )
  await expect('answer reverse_build', () => up.call('reverse_build', { features: true }), ['bodies.0.volume', 'features.0.name', 'features.0.kind'])
  await expect('answer reverse_feature_list', () => up.call('reverse_feature_list', { detail: 'brief' }), ['features.0.name'])
  await expect('answer reverse_body_compare', () => up.call('reverse_body_compare', { detail: 'score', tolerance: 0.1 }), ['withinShare', 'tolerance', 'rms', 'p95'])
  await expect('answer reverse_body_review', () => up.call('reverse_body_review', { tolerance: 0.1, picture: false }), ['score.withinT', 'score.rms', 'score.p95', 'volume.excess.share', 'volume.missing.share', 'byFeature', 'places'])
  await expect('answer reverse_body_probe', () => up.call('reverse_body_probe', { points: [[30, 20, 8.3]] }), ['points.0.face.madeBy.name', 'points.0.body.name'])
  const mark = (await expect('answer history_checkpoint', () => up.call('history_checkpoint'), ['checkpoint'])) as { checkpoint?: string } | null
  await expect('answer reverse_feature_refit', () => up.call('reverse_feature_refit', { feature: 'C plate', fields: ['extent.to'], detail: 'none' }), ['fitted'])
  // The typing of curved runs (typeRuns): a run's points marked, a cone fitted on them, the fields a fit is judged by.
  const runRegions = ((segmented as any)?.curvedRuns?.[0]?.regions ?? []) as number[]
  await expect('answer scan_segment mark', () => up.call('scan_segment', { mark: runRegions, limit: 1 }), ['marked.points'])
  await expect('answer element_fit_marked', () => up.call('element_fit_marked', { kind: 'cone', marked: true }), ['element.id', 'element.fit.sigma', 'element.fit.center', 'element.fit.axis', 'element.fit.halfAngle', 'element.fit.radius'])
  if (mark?.checkpoint) await expect('answer history_restore', () => up.call('history_restore', { checkpoint: mark.checkpoint }), [])
  // Inside the server's output folder: it writes nowhere else but the scan's folder.
  const dir = outDir
  await expect('answer reverse_export_stl', () => up.call('reverse_export_stl', { resolution: 'draft', path: join(dir, 'm.stl') }), ['file.path'])
  await expect('answer reverse_export_step', () => up.call('reverse_export_step', { verify: true, path: join(dir, 'm.step') }), ['file.path'])
  const saved = (await expect('answer project_save', () => up.call('project_save', { path: join(dir, 'p.scanruler') }), ['file.path'])) as { file?: { path: string } } | null
  if (saved?.file?.path) await expect('answer project_load', () => up.call('project_load', { path: saved.file!.path, discard: true }), [])
  return out
}

/** The whole contract against a fresh headless tab. */
export async function checkContract(scanPath: string): Promise<{ items: ContractItem[]; appVersion: string | null }> {
  const outDir = mkdtempSync(join(tmpdir(), 'eitri-contract-'))
  const up = await startUpstream({ outDir })
  try {
    const items = checkTools(await up.tools())
    items.push(...(await checkAnswers(up, scanPath, outDir)))
    const appVersion = (await up.call('session_state').catch(() => null))?.app?.version ?? null
    return { items, appVersion }
  } finally {
    await up.close()
  }
}
