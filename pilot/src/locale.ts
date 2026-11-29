// SPDX-License-Identifier: AGPL-3.0-only
// Every string the pilot window shows, in French. Code and comments stay English.
import type { JobStatus, Stage } from '../../shared/src/journal.ts'

export const t = {
  appName: 'Eitri',
  subtitle: 'pilote',
  job: 'Tâche',
  noJobs: 'Aucune tâche pour l’instant. Lancez « eitri run <scan> ».',
  loading: 'Chargement…',
  disconnected: 'Connexion perdue, nouvelle tentative…',

  status: {
    queued: 'En attente',
    running: 'En cours',
    paused: 'En pause',
    needs_review: 'À vérifier',
    done: 'Terminée',
    failed: 'Échec',
  } satisfies Record<JobStatus, string>,
  stage: {
    ingest: 'Import',
    analyze: 'Analyse',
    plan: 'Plan',
    build: 'Construction',
    validate: 'Validation',
    correct: 'Correction',
    export: 'Export',
  } satisfies Record<Stage, string>,

  show: { scan: 'Scan', model: 'Modèle', deviation: 'Carte d’écarts' },
  legend: (mm: string) => `écart ±${mm} mm`,
  noModel: 'Pas encore de modèle dans cet instantané.',
  deviationBusy: 'Calcul de la carte d’écarts…',

  timeline: 'Chronologie',
  snapshot: (n: number, of: number) => `Instantané ${n} / ${of}`,
  after: (tool: string) => `après ${tool}`,
  noSnapshots: 'Aucun instantané pour l’instant.',
  live: 'En direct',
  followLive: 'Suivre en direct',

  metrics: 'Mesures',
  within: (tol: string) => `dans ±${tol} mm`,
  rms: 'RMS (mm)',
  p95: 'p95 (mm)',
  bodies: 'corps',
  features: 'Fonctions',
  usage: 'Consommation',
  turns: 'tours',
  tokensIn: 'entrée',
  tokensOut: 'sortie',
  cached: 'dont cache',

  activity: 'Activité',
  questions: 'Questions ouvertes',
  assumed: 'hypothèse :',
  feed: {
    created: 'Tâche créée',
    recovered: (n: number | null) => (n ? `Reprise depuis l’instantané ${n}` : 'Reprise depuis le scan'),
    stageStarted: (s: string) => `Étape : ${s}`,
    stageFailed: (s: string) => `Étape en échec : ${s}`,
    toolError: (tool: string) => `Refus de ${tool}`,
    snapshot: (n: number) => `Instantané ${n}`,
    finished: (status: string) => `Tâche ${status.toLowerCase()}`,
    failed: 'Échec de la tâche',
    handedOver: 'Le modèle a été remis par l’agent',
    agentEnded: (turns: number) => `Agent terminé (${turns} tours)`,
    paused: 'Pause',
    resumed: 'Reprise',
  },
}
