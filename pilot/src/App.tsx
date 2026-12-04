// SPDX-License-Identifier: AGPL-3.0-only
// The pilot window: a pure observer of one job's journal. Scrubbing the
// timeline or orbiting the view changes only this window.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { jobState, keptSnapshots } from '../../shared/src/jobState.ts'
import { AddScan } from './AddScan.tsx'
import { SettingsView } from './Settings.tsx'
import { dotOf, JobPicker } from './JobPicker.tsx'
import { BriefCard, CriteriaCard, FeaturesCard, HotspotsCard, Questions, UsageCard, VerdictCard } from './Cards.tsx'
import { Feed } from './Feed.tsx'
import { AgentPicker, Controls, DeleteJob, Elapsed, MoreMenu, Rescue, Review, RunUsage } from './Header.tsx'
import { Restart } from './Restart.tsx'
import { Icon } from './icons.tsx'
import { t } from './locale.ts'
import { EMPTY_DRAFT, isDone, NotesPanel, PLACES_MAX, QuickNote, withoutPlace, type Draft } from './Notes.tsx'
import { QueueView } from './Queue.tsx'
import { StageBar, stageProgress, stageRows } from './Stages.tsx'
import { Timeline } from './Timeline.tsx'
import { useQueueInfo, useServerInfo } from './server.ts'
import { useJobs, useJournal, type JobSummary } from './useJournal.ts'
import { clock, fmt, hasRegions, lastRun, sendToJob, store, typing, usageOf } from './util.ts'
import { Viewer, type Marker, type ViewSnapshot, type ViewStats } from './Viewer.tsx'

const jobFromHash = () => new URLSearchParams(location.hash.slice(1)).get('job')

/** State that belongs to one job: kept with its job, so on a switch even the first render reads the initial value. */
function useJobState<T>(jobId: string | null, initial: T): [T, (v: T) => void] {
  const [held, setHeld] = useState({ jobId, v: initial })
  const set = useCallback((v: T) => setHeld({ jobId, v }), [jobId])
  return [held.jobId === jobId ? held.v : initial, set]
}

/** A system notification when any job ends, so a long run need not be watched. */
function useEndNotifications(jobs: JobSummary[] | null): { on: boolean; toggle: () => void; supported: boolean } {
  const supported = typeof Notification !== 'undefined'
  const [on, setOn] = useState(() => supported && store.get('eitri.notify') === '1' && Notification.permission === 'granted')
  const seen = useRef(new Map<string, string>())
  useEffect(() => {
    if (!jobs) return
    for (const j of jobs) {
      const before = seen.current.get(j.jobId)
      seen.current.set(j.jobId, j.status)
      if (on && (before === 'running' || before === 'paused') && (j.status === 'done' || j.status === 'needs_review' || j.status === 'failed'))
        new Notification(t.notifyTitle(t.status[j.status as keyof typeof t.status]), { body: `${j.jobId}${j.withinPct === null ? '' : ` · ${j.withinPct.toFixed(1)}%`}`, tag: j.jobId })
    }
  }, [jobs, on])
  const toggle = async () => {
    if (!supported) return
    const next = !on && (Notification.permission === 'granted' || (await Notification.requestPermission()) === 'granted')
    setOn(next)
    store.set('eitri.notify', next ? '1' : '0')
  }
  return { on, toggle, supported }
}

export function App() {
  const jobs = useJobs()
  // Scans still being sent are rows in the queue, not jobs yet.
  const made = useMemo(() => jobs?.filter((j) => j.status !== 'sending') ?? null, [jobs])
  const [picked, setPicked] = useState<string | null>(jobFromHash)
  // A job deleted from the queue falls back to the running or newest one.
  const jobId = (picked && (!made || made.some((j) => j.jobId === picked)) ? picked : null) ?? made?.find((j) => j.status === 'running')?.jobId ?? made?.[0]?.jobId ?? null
  useEffect(() => {
    if (jobId) history.replaceState(null, '', `#job=${encodeURIComponent(jobId)}`)
  }, [jobId])
  // A #job= link followed, or typed in the address bar, opens that job.
  useEffect(() => {
    const go = () => {
      const id = jobFromHash()
      if (id) setPicked(id)
    }
    window.addEventListener('hashchange', go)
    return () => window.removeEventListener('hashchange', go)
  }, [])
  const { events, connected } = useJournal(jobId)
  const [tab, setTab] = useState<'job' | 'queue' | 'settings'>('job')
  const state = useMemo(() => jobState(events), [events])
  // Snapshots dropped by a final part chosen before them are no longer in the history.
  const snaps = useMemo(() => keptSnapshots(events), [events])
  const regionsRead = useMemo(() => hasRegions(events), [events])
  const running = state.status === 'running' || state.status === 'paused'
  const notify = useEndNotifications(jobs)
  // The job on show reaching the share within tolerance its criteria ask for, while it runs: worth a look before it ends.
  const target = state.lastValidation?.criteria.minWithinPct ?? null
  const lastPct = snaps.at(-1)?.data.metrics?.withinPct
  const reached = useRef<{ jobId: string | null; above: boolean | null }>({ jobId: null, above: null })
  useEffect(() => {
    const above = target === null || lastPct === undefined ? null : lastPct >= target
    const r = reached.current
    // A job just opened, or its journal just loaded, says where it stands without notifying.
    if (r.jobId !== jobId || r.above === null || !connected) reached.current = { jobId, above }
    else if (above !== null) {
      if (above && !r.above && notify.on && running) new Notification(t.notifyTitle(t.targetReached), { body: `${jobId} · ${lastPct!.toFixed(1)}% ≥ ${target}%`, tag: `${jobId}-target` })
      r.above = above
    }
  }, [jobId, target, lastPct, connected, running, notify.on])
  const queueInfo = useQueueInfo()
  // The status lands once when the job on show ends under the person's eyes; not on opening a job that has ended.
  const [landed, setLanded] = useState(0)
  const seen = useRef<{ jobId: string | null; status: string; events: number }>({ jobId: null, status: '', events: 0 })
  useEffect(() => {
    const was = seen.current
    const ended = state.status === 'done' || state.status === 'needs_review' || state.status === 'failed'
    if (was.jobId === jobId && was.events > 0 && ended && was.status !== state.status) setLanded((n) => n + 1)
    seen.current = { jobId, status: state.status, events: events.length }
  }, [jobId, state.status, events.length])

  // The timeline follows the head until the person scrubs back.
  const [chosen, setChosen] = useJobState<number | null>(jobId, null)
  const [stats, setStats] = useJobState<ViewStats | null>(jobId, null)
  const [focus, setFocus] = useState<{ point: [number, number, number]; seq: number } | null>(null)
  const [selectedNote, setSelectedNote] = useState<string | null>(null)
  /** The bottom of the side column: the notes thread (the operator's line to the agent), the activity, the brief. */
  const [panel, setPanelState] = useState<'notes' | 'activity' | 'brief'>(() => (store.get('eitri.panel') as 'notes' | 'activity' | 'brief' | null) ?? 'notes')
  const setPanel = (p: typeof panel) => {
    setPanelState(p)
    store.set('eitri.panel', p)
  }
  const openNotes = state.notes.filter((n) => n.status === 'pending' || n.status === 'read').length
  const replies = state.notes.filter((n) => n.reply).length
  // Replies seen while the notes were on show; the rest are new.
  const [seenReplies, setSeenReplies] = useState<Record<string, number>>({})
  const newReplies = jobId ? Math.max(0, replies - (seenReplies[jobId] ?? 0)) : 0
  // A job's replies when its journal first loads are not news: only those arriving after, unseen, are.
  const journalLoaded = connected && events.length > 0
  useEffect(() => {
    if (!jobId || !journalLoaded) return
    if (panel === 'notes' ? seenReplies[jobId] !== replies : seenReplies[jobId] === undefined) setSeenReplies((s) => ({ ...s, [jobId]: replies }))
  }, [panel, jobId, replies, seenReplies, journalLoaded])
  // A note picked on the scan is brought into view in the list.
  useEffect(() => {
    if (selectedNote) document.getElementById(`note-${selectedNote}`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [selectedNote])
  const live = chosen === null
  const snapIdx = live ? snaps.length - 1 : snaps.findIndex((s) => s.data.n === chosen)
  const snap = snaps[snapIdx]
  // The STEP of the model on show: a snapshot's while the job runs or the timeline is scrubbed back, else the exported result.
  const snapStep = Boolean(snap?.data.step) && (running || !live || !state.lastResult)
  /** A snapshot taken as the job's result, approved: from the timeline's menu, or the Good part button of a failed job. */
  const chooseResult = (n: number) => {
    const s = snaps.find((x) => x.data.n === n)!
    return sendToJob(jobId!, 'control', { type: 'choose', n }, 'job.result_chosen', (rid) => ({ rid, n, step: s.data.step!, project: s.data.project! }))
  }
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT)
  // The right panel's width, dragged from its left edge and kept for next time.
  const [sideW, setSideW] = useState(() => Number(store.get('eitri.sideW')) || 390)
  const dragSide = (e: React.PointerEvent) => {
    e.preventDefault()
    const move = (m: PointerEvent) => setSideW(Math.round(Math.min(Math.max(window.innerWidth - m.clientX, 300), window.innerWidth * 0.7)))
    const up = () => {
      removeEventListener('pointermove', move)
      setSideW((w) => (store.set('eitri.sideW', String(w)), w))
    }
    addEventListener('pointermove', move)
    addEventListener('pointerup', up, { once: true })
  }
  // Done notes hidden by default: the open ones read as the agent's queue.
  const [hideDone, setHideDoneState] = useState(() => store.get('eitri.hideDone') !== '0')
  const setHideDone = (on: boolean) => {
    setHideDoneState(on)
    store.set('eitri.hideDone', on ? '1' : '0')
  }
  /** Where a right click opened a note on the page, while it is open. */
  const [quick, setQuick] = useState<{ x: number; y: number; failed?: string } | null>(null)
  const quickOpen = useRef(false)
  quickOpen.current = quick !== null
  // The job on show now, for answers that arrive after the person moved on.
  const shownJob = useRef(jobId)
  shownJob.current = jobId
  useEffect(() => {
    setDraft(EMPTY_DRAFT)
    setQuick(null)
  }, [jobId])
  const pins = useMemo<Marker[]>(() => {
    // One pin per place; the note's text on the first, its number on the others.
    const pins: Marker[] = state.notes.flatMap((n, i) =>
      n.anchor.kind === 'region' && !(hideDone && isDone(n))
        ? [n.anchor, ...(n.anchor.also ?? [])].map((p, k) => ({
            id: k ? `${n.noteId}~${k}` : n.noteId,
            point: p.point,
            normal: p.normal,
            radius: p.radius,
            status: n.status,
            n: i + 1,
            ...(k ? { text: '' } : { ...(n.priority !== 'correction' ? { priority: t.priorityShort[n.priority] } : {}), text: n.text }),
          }))
        : [],
    )
    if (draft.anchorKind !== 'region') return pins
    // While the right-click box is open each place is numbered, the box itself holding the text; a click on the label removes the place.
    const labelled = quick === null
    return [...pins, ...draft.places.map((p, k): Marker => ({ id: `draft~${k}`, point: p.point, normal: p.normal, radius: draft.radius, status: 'draft', ...(labelled ? { text: k ? '' : draft.text.trim() } : { text: '', n: k + 1 }) }))]
  }, [state.notes, draft, hideDone, quick])
  // Rebuilt on every journal event (the notes are read again): the memoised viewer gets a new list only when a pin changed.
  const pinsKey = JSON.stringify(pins)
  const markers = useMemo(() => pins, [pinsKey])
  /** Set by the viewer: the view as the person sees it, for the note's assistant. */
  const captureView = useRef<(() => string | null) | null>(null)
  const latestFeatures = useMemo(() => {
    const f = snaps.at(-1)?.data.features
    return Array.isArray(f) ? (f as { name?: string }[]).map((x) => x.name).filter((x): x is string => Boolean(x)) : []
  }, [snaps])

  // The map follows the profile picked at the top, even before a snapshot is judged by it.
  const { profiles, defaultProfile, pricing } = useServerInfo()
  // Worked out once per event for the header and the usage card.
  // The run in hand, and the job since its first run for the header's hint.
  const usage = useMemo(() => usageOf(lastRun(events), pricing), [events, pricing])
  const usageOfJob = useMemo(() => usageOf(events, pricing), [events, pricing])
  const profile = profiles.find((p) => p.name === (state.profile ?? defaultProfile))
  const profileTol = profile?.tolerance
  const view: ViewSnapshot | null = useMemo(
    () => (snap ? { n: snap.data.n, hasModel: Boolean(snap.data.model), hasStep: Boolean(snap.data.step), scanPose: snap.data.scanPose ?? null, tolerance: profileTol ?? snap.data.metrics?.tolerance ?? 0.1 } : null),
    [snap, profileTol],
  )

  // ← → step through the snapshots, L follows the head again.
  const keys = useRef<(e: KeyboardEvent) => void>(() => {})
  keys.current = (e) => {
    if (typing(e) || tab !== 'job' || !snaps.length) return
    const go = (i: number) => setChosen(i >= snaps.length - 1 ? null : snaps[Math.max(0, i)].data.n)
    if (e.key === 'ArrowLeft') go(snapIdx - 1)
    else if (e.key === 'ArrowRight') go(snapIdx + 1)
    else if (e.key.toLowerCase() === 'l') setChosen(null)
    else return
    e.preventDefault()
  }
  useEffect(() => {
    const on = (e: KeyboardEvent) => keys.current(e)
    window.addEventListener('keydown', on)
    return () => window.removeEventListener('keydown', on)
  }, [])

  // Stable, so the memoised viewer does not redraw for a render of the page that changed nothing it shows.
  const onNote = useCallback((id: string) => {
    if (id.startsWith('draft~')) return setDraft((d) => withoutPlace(d, Number(id.slice(6))))
    setSelectedNote(id.split('~')[0])
    setPanelState('notes')
    store.set('eitri.panel', 'notes')
  }, [])
  const onContextNote = useCallback((point: [number, number, number], normal: [number, number, number], at: { x: number; y: number }) => {
    // The box open: one more place for the same note. Otherwise a note on this place, what was typed kept.
    if (quickOpen.current) return setDraft((d) => ({ ...d, anchorKind: 'region', places: [...d.places, { point, normal }].slice(0, PLACES_MAX) }))
    setDraft((d) => ({ ...d, anchorKind: 'region', places: [{ point, normal }] }))
    setQuick(at)
  }, [])

  const noteHere = (point: [number, number, number]) => {
    setPanel('notes')
    setDraft((d) => ({ ...d, anchorKind: 'region', places: d.anchorKind === 'region' ? [...d.places, { point }].slice(0, PLACES_MAX) : [{ point }] }))
    setFocus({ point, seq: Date.now() })
    document.getElementById('note-text')?.focus()
  }

  const queued = jobs?.filter((j) => j.status === 'queued').length ?? 0
  const progress = useMemo(() => (state.status === 'done' ? 1 : stageProgress(stageRows(events, running, Date.now()))), [events, running, state.status])
  const restart = jobId && state.status !== 'queued' ? <Restart key={`restart:${jobId}`} jobId={jobId} state={state} serving={queueInfo.serving} /> : null
  // A finished job's STEP is the thing to take away: the header's main button; otherwise it waits in the ⋯ menu.
  const stepFirst = state.status === 'done' && Boolean(jobId) && (snapStep || Boolean(state.lastResult))
  const stepLink = !jobId ? null : snapStep ? (
    <a className={`button${stepFirst ? ' primary big' : ''}`} href={`/api/jobs/${encodeURIComponent(jobId)}/snapshots/${snap.data.n}/model.step`} download={`${jobId}-snapshot-${snap.data.n}.step`} title={t.stepSnapshotHint(snap.data.n)}>
      <Icon name="download" />
      {stepFirst ? t.downloadStep : t.stepButton}
    </a>
  ) : state.lastResult ? (
    <a className={`button${stepFirst ? ' primary big' : ''}`} href={`/api/jobs/${encodeURIComponent(jobId)}/model.step`} download title={t.stepHint}>
      <Icon name="download" />
      {stepFirst ? t.downloadStep : t.stepButton}
    </a>
  ) : null

  return (
    <div className="app">
      <header className={`top st-${state.status}`}>
        <span className="logo" aria-hidden="true" title={`${t.appName} ${t.subtitle}`} />
        <nav className="nav-icons">
          {(['job', 'queue', 'settings'] as const).map((k) => {
            const label = k === 'queue' ? t.tabs.queue(queued) : t.tabs[k]
            return (
              <button key={k} className={`icon-btn ghost${tab === k ? ' on' : ''}`} onClick={() => setTab(k)} title={label} aria-label={label} aria-current={tab === k ? 'page' : undefined}>
                <Icon name={k === 'job' ? 'ortho' : k === 'queue' ? 'list' : 'gear'} />
                <span className="nav-label">{k === 'queue' ? t.queue.title : label}</span>
                {k === 'queue' && queued > 0 && <span className="nav-badge">{queued}</span>}
              </button>
            )
          })}
        </nav>
        <span className="vr" />
        <div className="title">
          <JobPicker
            jobs={made ?? []}
            value={jobId}
            onPick={(id) => {
              setPicked(id)
              setTab('job')
            }}
          />
          {jobId && (
            <div className="status-line">
              <span key={landed} className={`st-name${landed ? ' landed' : ''}`}>
                <span className={dotOf(state)} aria-hidden="true" />
                {state.endReason === 'approved' ? (state.criteriaMet === false ? t.review.approvedNotMet : t.review.approved) : t.status[state.status]}
              </span>
              {running && state.stage && <span>{t.stage[state.stage]}</span>}
              <Elapsed state={state} />
              <RunUsage usage={usage} job={usageOfJob} />
              <AgentPicker key={`agent:${jobId}`} jobId={jobId} state={state} events={events} />
              {profile && <span title={t.profile}>{t.profileOption(profile.label, profile.tolerance)}</span>}
              {!connected && running && <span className="warn">{t.disconnected}</span>}
            </div>
          )}
        </div>
        <span className="spacer" />
        <AddScan
          serving={queueInfo.serving}
          onAdded={(id) => {
            setPicked(id)
            setTab('job')
          }}
        />
        {notify.supported && (
          <button className={`icon-btn ghost${notify.on ? ' active' : ''}`} onClick={notify.toggle} title={notify.on ? t.notifyOn : t.notifyOff} aria-label={notify.on ? t.notifyOn : t.notifyOff} aria-pressed={notify.on}>
            <Icon name={notify.on ? 'bell' : 'bellOff'} />
          </button>
        )}
        {jobId && (
          <MoreMenu>
            {state.lastResult && (
              <a className="button" href={`/api/jobs/${encodeURIComponent(jobId)}/report.md`} target="_blank" rel="noreferrer">
                {t.report}
              </a>
            )}
            {!stepFirst && stepLink}
            {!running && state.status !== 'queued' && <DeleteJob key={`delete:${jobId}`} jobId={jobId} serving={queueInfo.serving} />}
          </MoreMenu>
        )}
        {jobId && connected && (running ? <Controls key={`controls:${jobId}`} jobId={jobId} state={state}>{restart}</Controls> : restart)}
        {jobId && connected && state.status === 'failed' && snap && (
          <Rescue
            key={`rescue:${jobId}`}
            n={snap.data.n}
            usable={Boolean(snap.data.step)}
            later={snaps.length - 1 - snapIdx}
            serving={queueInfo.serving}
            onChoose={chooseResult}
          />
        )}
        {jobId && connected && state.status === 'needs_review' && (
          <>
            <span className="vr" />
            <Review
              key={`review:${jobId}`}
              jobId={jobId}
              openNotes={openNotes}
              onHold={() => {
                setPanel('notes')
                setTimeout(() => document.getElementById('note-text')?.focus())
              }}
            />
          </>
        )}
        {stepFirst && (
          <>
            <span className="vr" />
            {stepLink}
          </>
        )}
        {jobId && <div className="progress" aria-hidden="true"><i style={{ width: `${progress * 100}%` }} /></div>}
      </header>
      {tab === 'job' && <StageBar events={events} state={state} clock={clock} />}

      {tab === 'settings' && <SettingsView />}
      {tab === 'queue' && (
        <QueueView
          jobs={jobs ?? []}
          paused={queueInfo.paused}
          onOpen={(id) => {
            setPicked(id)
            setTab('job')
          }}
        />
      )}
      {/* No job yet: the header stays, so a scan can be added from it. */}
      {tab === 'job' && jobs && !jobs.length && <div className="empty">{t.noJobs}</div>}
      <main className="main" hidden={tab !== 'job' || !jobId} style={{ '--side-w': `${sideW}px` } as React.CSSProperties}>
        <section className="stage-area">
          {jobId && (
            <Viewer
              jobId={jobId}
              snapshot={view}
              hasRegions={regionsRead}
              markers={markers}
              focus={focus}
              selectedNote={selectedNote}
              onNote={onNote}
              onStats={setStats}
              onContextNote={onContextNote}
              caption={`${jobId} · ${snap ? t.snapshot(snap.data.n, snaps.at(-1)!.data.n) : ''}${snap?.data.metrics?.withinPct !== undefined ? ` · ${snap.data.metrics.withinPct.toFixed(1)}% ${t.within(fmt(snap.data.metrics.tolerance, 2))}` : ''}`}
              captureRef={captureView}
            />
          )}
          {quick && jobId && <QuickNote jobId={jobId} at={quick} draft={draft} setDraft={setDraft} onClose={(failed) => (!failed || shownJob.current === jobId) && setQuick(failed ? { ...quick, failed } : null)} />}
          <Timeline
            snaps={snaps}
            events={events}
            current={snap}
            live={live}
            onPick={setChosen}
            target={state.lastValidation?.criteria.minWithinPct ?? null}
            chosen={state.chosenSnapshot}
            onChoose={chooseResult}
            chooseBlocked={
              running ? t.chooseResult.stopFirst : state.status === 'queued' ? t.chooseResult.notRun : !queueInfo.serving ? t.chooseResult.needsServe : null
            }
          />
        </section>
        <aside className="side">
          <div className="side-grip" role="separator" aria-orientation="vertical" title={t.resizeSide} onPointerDown={dragSide} />
          <div className="side-top">
            <VerdictCard snaps={snaps} index={snapIdx} state={state} />
            <CriteriaCard state={state} />
            <HotspotsCard stats={stats} onGo={(point) => setFocus({ point, seq: Date.now() })} onNote={noteHere} />
            <FeaturesCard features={snap?.data.features} events={events} fit={state.lastValidation?.byFeature ?? null} target={state.lastValidation?.criteria.minWithinPct ?? null} />
            <Questions events={events} />
            <UsageCard usage={usage} state={state} />
          </div>
          <div className="card bottom-panel">
            <div className="panel-tabs" role="tablist">
              {(['notes', 'activity', 'brief'] as const).map((p) => (
                <button key={p} role="tab" aria-selected={panel === p} className={panel === p ? 'on' : ''} onClick={() => setPanel(p)}>
                  {t.panel[p]}
                  {p === 'notes' && openNotes > 0 && <span className="badge" title={t.openNotes(openNotes)}>{openNotes}</span>}
                  {p === 'notes' && newReplies > 0 && <span className="badge new" title={t.newReplies(newReplies)}>{t.newReplies(newReplies)}</span>}
                  {p === 'brief' && state.brief && <span className="dot-on" aria-hidden="true" />}
                </button>
              ))}
            </div>
            <div className="panel-body" role="tabpanel">
              {panel === 'notes' && jobId && (
                <NotesPanel
                  key={`notes:${jobId}`}
                  jobId={jobId}
                  loaded={connected && events.length > 0}
                  state={state}
                  draft={draft}
                  setDraft={setDraft}
                  features={latestFeatures}
                  selected={selectedNote}
                  hideDone={hideDone}
                  setHideDone={setHideDone}
                  capture={() => captureView.current?.() ?? null}
                  hotspots={stats?.hotspots ?? []}
                  onShow={(id, point) => {
                    setSelectedNote(id)
                    setFocus({ point, seq: Date.now() })
                  }}
                />
              )}
              {panel === 'activity' && (
                <Feed
                  key={`feed:${jobId}`}
                  events={events}
                  onSnap={(n) => {
                    setTab('job')
                    setChosen(n === snaps.at(-1)?.data.n ? null : n)
                  }}
                />
              )}
              {panel === 'brief' && jobId && <BriefCard key={`brief:${jobId}`} jobId={jobId} state={state} />}
            </div>
          </div>
        </aside>
      </main>
    </div>
  )
}
