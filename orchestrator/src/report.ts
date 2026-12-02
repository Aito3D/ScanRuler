// SPDX-License-Identifier: AGPL-3.0-only
// The job's report, made from its journal alone: outbox/<jobId>/report.md (for
// the person, in French) and report.json (the same, for a program).
import { writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import type { EventMap, Failed, JournalEvent, Metrics } from '../../shared/src/journal.ts'
import { jobState } from '../../shared/src/jobState.ts'
import { profileOf, type Config } from './config.ts'
import { fr } from './locale-fr.ts'

const all = <T extends JournalEvent['type']>(events: JournalEvent[], type: T) => events.filter((e) => e.type === type) as JournalEvent<T>[]
/** The latest run's events, from its job.started on (a recovery carries the same run on, writing none):
 *  the budgets, corrections, questions and spend of earlier runs are not this result's. */
const runOf = (events: JournalEvent[]) => events.slice(Math.max(0, events.findLastIndex((e) => e.type === 'job.started')))
const last = <T extends JournalEvent['type']>(events: JournalEvent[], type: T) => all(events, type).at(-1)
const n = (v: number | undefined | null, digits = 3) => (v === undefined || v === null ? fr.notMeasured : v.toFixed(digits))
const cell = (s: unknown) => String(s ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ')
const table = (cols: string[], rows: unknown[][]) => [`| ${cols.join(' | ')} |`, `|${cols.map(() => '---').join('|')}|`, ...rows.map((r) => `| ${r.map(cell).join(' | ')} |`)].join('\n')

export interface ReportData {
  jobId: string
  status: string
  reason: string | null
  /** The last result's verdict apart from its status: false on a job done because the person accepted it. */
  criteriaMet: boolean | null
  scan: string | null
  profile: { name: string; label: string }
  validation: EventMap['validation.result'] | null
  features: { name: string; kind: string; support: string | null; basis: string | null }[]
  roundings: EventMap['agent.finished']['roundings']
  questions: EventMap['question.opened'][]
  notes: ReturnType<typeof jobState>['notes']
  budgets: EventMap['budget.exceeded'][]
  usage: { turns: number; input: number; cached: number; output: number; model: string }
  durationMs: number | null
  files: { step: string; project: string } | null
}

/** The report's facts, from the journal. Only the latest run's agent hand-over counts. */
export function reportData(events: JournalEvent[], cfg: Config): ReportData {
  const s = jobState(events)
  const end = last(events, 'job.finished')
  const finished = s.finished
  const run = runOf(events)
  const snapshot = last(events, 'snapshot.created')
  const listed = Array.isArray(snapshot?.data.features) ? (snapshot!.data.features as { name?: string; kind?: string }[]) : []
  const labels = new Map((finished?.features ?? []).map((f) => [f.name, f]))
  // Every feature of the model, labelled where the agent labelled it; and what it labelled that the list lacks.
  const features = [
    ...listed.map((f) => ({ name: String(f.name), kind: String(f.kind ?? ''), support: labels.get(String(f.name))?.support ?? null, basis: labels.get(String(f.name))?.basis ?? null })),
    ...(finished?.features ?? []).filter((f) => !listed.some((l) => l.name === f.name)).map((f) => ({ name: f.name, kind: '', support: f.support, basis: f.basis ?? null })),
  ]
  const usage = all(run, 'usage.recorded').filter((e) => !e.data.total)
  const sum = (k: 'input_tokens' | 'output_tokens' | 'cache_read_input_tokens' | 'cache_creation_input_tokens') => usage.reduce((t, e) => t + (e.data.usage[k] ?? 0), 0)
  const p = profileOf(cfg, s.profile)
  return {
    jobId: s.jobId ?? '',
    status: s.status,
    reason: s.endReason,
    criteriaMet: s.criteriaMet,
    scan: s.scan,
    profile: { name: p.name, label: p.profile.label },
    validation: all(events, 'validation.result').filter((e) => e.data.phase === 'final').at(-1)?.data ?? null,
    features,
    roundings: finished?.roundings ?? [],
    questions: all(run, 'question.opened').map((e) => e.data),
    notes: s.notes,
    budgets: all(run, 'budget.exceeded').map((e) => e.data),
    usage: {
      turns: usage.filter((e) => e.data.turn > 0).length,
      input: sum('input_tokens') + sum('cache_read_input_tokens') + sum('cache_creation_input_tokens'),
      cached: sum('cache_read_input_tokens') + sum('cache_creation_input_tokens'),
      output: sum('output_tokens'),
      model: [...new Set(usage.map((e) => e.data.model).filter(Boolean))].join(', ') || fr.none,
    },
    durationMs: end?.data.durationMs ?? null,
    files: s.lastResult,
  }
}

function criteriaRows(v: EventMap['validation.result']): unknown[][] {
  const m: Metrics = v.metrics
  const c = v.criteria
  const failed = (k: Failed['criterion']) => v.failed.some((f) => f.criterion === k)
  return [
    [fr.criterion.bodies, '≥ 1', m.bodies ?? 0, failed('bodies') ? fr.ko : fr.ok],
    [fr.criterion.within(c.tolerance), `≥ ${c.minWithinPct} %`, m.withinPct === undefined ? fr.notMeasured : `${m.withinPct.toFixed(1)} %`, failed('within') ? fr.ko : fr.ok],
    [fr.criterion.deviation, `≤ ${c.maxDeviation} mm`, m.p99 === undefined ? fr.notMeasured : `${m.p99.toFixed(3)} mm`, failed('deviation') ? fr.ko : fr.ok],
    [fr.criterion.place, `≤ ${c.maxDeviation} mm`, m.worstPlace === undefined ? fr.notMeasured : `${m.worstPlace.toFixed(2)} mm`, failed('place') ? fr.ko : fr.ok],
    [fr.criterion.volume, `≤ ${c.maxVolumeErrorPct} %`, m.volumeErrorPct === undefined ? fr.notMeasured : `${m.volumeErrorPct.toFixed(2)} %`, failed('volume') ? fr.ko : fr.ok],
    // Read off the exported STEP: absent from a validation made before the export.
    ...(m.stepOk === undefined ? [] : [[fr.criterion.step, fr.ok, m.stepOk ? fr.ok : fr.ko, failed('step') ? fr.ko : fr.ok]]),
    ...(m.stepParts === undefined ? [] : [[fr.criterion.parts, '1', m.stepParts, failed('parts') ? fr.ko : fr.ok]]),
  ]
}

export function reportMarkdown(d: ReportData, events: JournalEvent[]): string {
  const out: string[] = [`# ${fr.title(d.jobId)}`, '', fr.generated(new Date().toLocaleString('fr-FR')), '']
  const status = d.status === 'done' && d.criteriaMet === false ? fr.acceptedNotMet : (fr.status[d.status] ?? d.status)
  out.push(`## ${fr.result}`, '', `**${status}**${d.reason ? ` — ${fr.reason} : ${d.reason}` : ''}`, '')
  if (d.scan) out.push(`${fr.scan} : \`${basename(d.scan)}\` · ${fr.units} : mm`, '')

  out.push(`## ${fr.criteria}`, '', fr.profile(d.profile.name, d.profile.label), '')
  out.push(d.validation ? table(fr.criterionCols, criteriaRows(d.validation)) : fr.notMeasured, '')
  const excused = d.validation?.metrics.excused ?? []
  if (excused.length) out.push(fr.excused, '', ...excused.map((p) => `- ${fr.excusedLine(p.kind, p.maxDepth, p.mm3, p.at, p.why)}`), '')
  const explained = d.validation?.metrics.explained ?? []
  if (explained.length) out.push(fr.explained, '', ...explained.map((p) => `- ${fr.excusedLine(p.kind, p.maxDepth, p.mm3, p.at, p.why)}`), '')

  out.push(`## ${fr.features}`, '')
  out.push(table(fr.featureCols, d.features.map((f) => [f.name, f.kind, f.support ? fr.support[f.support as keyof typeof fr.support] : fr.supportMissing, f.basis ?? ''])), '')
  const unlabelled = d.features.filter((f) => !f.support).length
  if (unlabelled) out.push(`> ${fr.unlabelled(unlabelled)}`, '')

  out.push(`## ${fr.roundings}`, '')
  out.push(d.roundings.length ? table(fr.roundingCols, d.roundings.map((r) => [r.what, r.measured, r.nominal, r.why])) : fr.noRoundings, '')

  out.push(`## ${fr.questions}`, '')
  out.push(d.questions.length ? d.questions.map((q) => `- ${q.question} — *${fr.assumed}* ${q.assumption}`).join('\n') : fr.noQuestions, '')

  out.push(`## ${fr.notes}`, '')
  out.push(d.notes.length ? d.notes.map((x) => `- [${fr.priority[x.priority]}, ${fr.noteStatus[x.status] ?? x.status}] ${x.text}${x.reply ? ` — *${fr.reply}* ${x.reply}` : ''}`).join('\n') : fr.noNotes, '')

  const validations = all(runOf(events), 'validation.result')
  if (validations.length) out.push(`## ${fr.validations}`, '', validations.map((v) => `- ${fr.validationLine(v.data.phase, v.data.iteration, v.data.met, `${n(v.data.metrics.withinPct, 1)} %`)}`).join('\n'), '')

  const analysis = last(events, 'analysis.created')
  const plan = last(events, 'plan.created')
  out.push(`## ${fr.analysis}`, '')
  if (analysis) out.push(fr.analysisLine(analysis.data.graph.planes.length, analysis.data.graph.cylinders.length, n(analysis.data.graph.noise, 4)), '')
  out.push(plan ? fr.planLine(plan.data.plan.archetype, plan.data.by) : fr.noPlan, '')
  if (plan) out.push(...plan.data.plan.groups.map((g, i) => `${i + 1}. ${g.name} : ${g.features.map((f) => f.kind).join(', ')}`), '')

  if (d.budgets.length) out.push(`## ${fr.budgets}`, '', d.budgets.map((b) => `- ${fr.budgetWhat[b.what] ?? b.what} : ${b.used} / ${b.limit}`).join('\n'), '')

  out.push(`## ${fr.usage}`, '', fr.usageLine(d.usage.turns, d.usage.input, d.usage.cached, d.usage.output, d.usage.model))
  if (d.durationMs !== null) out.push('', fr.duration((d.durationMs / 60_000).toFixed(1)))
  out.push('')
  if (d.files) out.push(`## ${fr.files}`, '', `- \`${basename(d.files.step)}\``, `- \`${basename(d.files.project)}\``, '- `report.json`', '')
  return out.join('\n')
}

/** Writes report.md and report.json beside the STEP; returns the Markdown's path. */
export function writeReport(events: JournalEvent[], outDir: string, _stem: string, cfg: Config): string {
  const d = reportData(events, cfg)
  writeFileSync(join(outDir, 'report.json'), JSON.stringify(d, null, 2))
  const path = join(outDir, 'report.md')
  writeFileSync(path, reportMarkdown(d, events))
  return path
}
