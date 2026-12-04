// SPDX-License-Identifier: AGPL-3.0-only
// Adding a scan to the queue from the window: pick a file or drop it anywhere,
// choose its tolerance profile, send it. The server writes it where the inbox
// folder's scans go and queues it, so it runs exactly like a dropped file.
import { useEffect, useRef, useState } from 'react'
import { Icon } from './icons.tsx'
import { AgentFields } from './Header.tsx'
import { t } from './locale.ts'
import { Modal } from './Modal.tsx'
import { ScanPreview } from './ScanPreview.tsx'
import { useServerInfo } from './server.ts'
import type { ScanCheck } from './scanCheck.ts'
import type { CheckReply } from './scanCheckWorker.ts'
import { refreshJobs, showJobs, type JobSummary } from './useJournal.ts'
import { Dictate } from './Dictate.tsx'

export const SCAN_EXTENSIONS = ['.stl', '.ply', '.obj']
const isScan = (f: File) => SCAN_EXTENSIONS.some((x) => f.name.toLowerCase().endsWith(x))
const size = (b: number) => (b >= 1e9 ? `${(b / 1e9).toFixed(2)} GB` : b >= 1e6 ? `${(b / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1e3))} kB`)

// shortcut: files above this are sent unchecked: the check keeps a string key per corner and a Map of edges, which outgrow
// the worker's memory (and V8's 2^24 Map entries) on bigger scans; move it to typed arrays if big scans need the check.
const CHECK_MAX_BYTES = 150e6
const NO_FILES: File[] = []

/** A side as read: three significant figures when small (a file in metres must not read 0.0), one decimal from 10 up. */
const side = (v: number) => (Math.abs(v) >= 10 ? v.toFixed(1) : v.toPrecision(3))

/** A file's check: the result, null (format not checked), 'big' (over the cap), 'failed' (unreadable or the worker died), or 'busy'. */
type Check = ScanCheck | null | 'big' | 'failed' | 'busy'

/** What the check says about one file, as one line and its warnings. */
export function checkLine(c: ScanCheck): { line: string; warnings: string[] } {
  const w: string[] = []
  if (c.units) {
    const largest = Math.max(...c.size)
    w.push(t.addScan.check.units[c.units](side(largest), side(largest * 25.4)))
  }
  if (c.openEdges) w.push(t.addScan.check.open(c.openEdges))
  if (c.nonManifold) w.push(t.addScan.check.nonManifold(c.nonManifold))
  if (c.pieces > 1) w.push(t.addScan.check.pieces(c.pieces))
  return { line: t.addScan.check.line(c.triangles.toLocaleString('en'), c.size.map(side).join(' × '), !c.openEdges), warnings: w }
}

/** Checks each file in a worker of its own, stopped when the list changes. Map: index → its check. */
function useChecks(files: File[]) {
  const [checks, setChecks] = useState<Map<number, Check>>(new Map())
  useEffect(() => {
    if (!files.length) return setChecks((c) => (c.size ? new Map() : c))
    const w = new Worker(new URL('./scanCheckWorker.ts', import.meta.url), { type: 'module' })
    const next = new Map<number, Check>()
    files.forEach((f, i) => {
      if (f.size > CHECK_MAX_BYTES) return next.set(i, 'big')
      next.set(i, 'busy')
      w.postMessage({ id: i, file: f })
    })
    setChecks(new Map(next))
    w.onmessage = (e: MessageEvent<CheckReply>) => {
      // An STL that reads as nothing is unreadable; another format is simply not checked.
      const stl = files[e.data.id]?.name.toLowerCase().endsWith('.stl')
      next.set(e.data.id, 'check' in e.data ? (e.data.check ?? (stl ? 'failed' : null)) : 'failed')
      setChecks(new Map(next))
    }
    w.onerror = () => {
      for (const [i, v] of next) if (v === 'busy') next.set(i, 'failed')
      setChecks(new Map(next))
    }
    return () => w.terminate()
  }, [files])
  return checks
}

/** Sends the file; `progress` gets 0..1 as it goes. Resolves to the new job's id. */
function upload(file: File, profile: string, first: boolean, model: string, auth: string, brief: string, progress: (p: number) => void, xhr: XMLHttpRequest): Promise<string> {
  return new Promise((done, fail) => {
    const q = new URLSearchParams({ name: file.name, ...(profile ? { profile } : {}), ...(first ? { first: '1' } : {}), ...(model ? { model } : {}), ...(auth ? { auth } : {}), ...(brief.trim() ? { brief: brief.trim() } : {}) })
    xhr.open('POST', `/api/scans?${q}`)
    xhr.setRequestHeader('content-type', 'application/octet-stream')
    xhr.upload.onprogress = (e) => e.lengthComputable && progress(e.loaded / e.total)
    xhr.onload = () => {
      const body = (() => {
        try {
          return JSON.parse(xhr.responseText) as { jobId?: string; error?: string }
        } catch {
          return {}
        }
      })()
      if (xhr.status === 201 && body.jobId) done(body.jobId)
      else fail(new Error(body.error ?? String(xhr.status)))
    }
    xhr.onerror = () => fail(new Error(t.addScan.network))
    xhr.onabort = () => fail(new Error(t.addScan.aborted))
    xhr.send(file)
  })
}

/** A question the brief's intake asks, with the answer it would assume until the person picks another. */
export interface BriefQuestion {
  question: string
  options: string[]
  answer: string
}

/** The brief the job is given: the draft as the person left it, then each question with the chosen answer; within the server's 4000 characters. */
export const briefOf = (brief: string, questions: BriefQuestion[]) =>
  [brief.trim(), ...questions.map((q) => `${q.question} ${q.answer}`)].filter(Boolean).join('\n').slice(0, 4000)

/** The brief's intake: an agent looks at a scan and the line written so far, drafts the brief and asks what it cannot see.
 *  `draft(query, body)`: the scan as `body`, or named in `query` (job=<id>, a job's own scan). */
export function useIntake(setBrief: (b: string) => void, setError: (e: string | null) => void) {
  const [questions, setQuestions] = useState<BriefQuestion[]>([])
  const [views, setViews] = useState<string | null>(null)
  const [drafting, setDrafting] = useState<AbortController | null>(null)
  const draft = async (query: Record<string, string>, body: Blob | null = null) => {
    const ac = new AbortController()
    setDrafting(ac)
    setError(null)
    try {
      // The content type even with no body: it needs a CORS preflight, so no other site can start an intake.
      const r = await fetch(`/api/intake?${new URLSearchParams(query)}`, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body, signal: ac.signal })
      const res = (await r.json().catch(() => ({}))) as { brief?: string; questions?: BriefQuestion[]; views?: string | null; error?: string }
      if (!r.ok || !res.brief) throw new Error(res.error ?? String(r.status))
      setBrief(res.brief)
      setQuestions(res.questions ?? [])
      setViews(res.views ?? null)
    } catch (e) {
      if (!ac.signal.aborted) setError(t.brief.intakeFailed(e instanceof Error ? e.message : String(e)))
    } finally {
      setDrafting(null)
    }
  }
  const reset = () => {
    drafting?.abort()
    setQuestions([])
    setViews(null)
  }
  return { questions, setQuestions, views, drafting, draft, reset }
}

/** The intake's button and, once it has drafted, its questions with the answer each would assume. */
export function IntakeFields({ intake, onDraft, disabled }: { intake: ReturnType<typeof useIntake>; onDraft: () => void; disabled: boolean }) {
  const { questions, setQuestions, drafting } = intake
  return (
    <>
      <div className="intake">
        <button onClick={drafting ? () => drafting.abort() : onDraft} disabled={disabled}>
          {drafting ? t.brief.intakeStop : t.brief.intake}
        </button>
        <small className="muted">{drafting ? t.brief.intakeBusy : t.brief.intakeHint}</small>
      </div>
      {questions.map((q, i) => (
        <label className="field" key={q.question}>
          <span>{q.question}</span>
          <select value={q.answer} onChange={(e) => setQuestions(questions.map((x, j) => (j === i ? { ...x, answer: e.target.value } : x)))} disabled={disabled}>
            {q.options.map((o) => (
              <option key={o} value={o}>
                {o}
              </option>
            ))}
          </select>
        </label>
      ))}
    </>
  )
}

/** The row a scan shows in the queue while it is being sent, before the server has made its job. */
const sendingRow = (file: File, i: number, profile: string): JobSummary => ({
  // Two files of one name are two rows: the list keys rows by id.
  jobId: `sending:${i}:${file.name}`,
  scan: file.name,
  status: 'sending',
  stage: null,
  snapshots: 0,
  created: new Date().toISOString(),
  position: null,
  held: false,
  mode: 'fresh',
  attempts: 0,
  endReason: null,
  withinPct: null,
  tolerance: null,
  turns: 0,
  tokens: 0,
  criteriaMet: null,
  profile: profile || null,
  runStarted: null,
  runEnded: null,
  model: null,
  auth: null,
  costUsd: null,
})

export function AddScan({ serving, onAdded }: { serving: boolean; onAdded: (jobId: string) => void }) {
  const { profiles, defaultProfile, agent } = useServerInfo()
  const [model, setModel] = useState('')
  const [auth, setAuth] = useState('')
  const [brief, setBrief] = useState('')
  const [open, setOpen] = useState(false)
  const [files, setFiles] = useState<File[]>([])
  /** Only what the person picked: left empty, the server applies its default as it stands when the scan arrives. */
  const [profile, setProfile] = useState('')
  const [first, setFirst] = useState(false)
  /** The file being sent (its index in the list) and how far it is; then those sent. */
  const [sending, setSending] = useState<{ i: number; p: number } | null>(null)
  const [sent, setSent] = useState<Set<number>>(new Set())
  const [error, setError] = useState<string | null>(null)
  const intake = useIntake(setBrief, setError)
  const { questions, views, drafting } = intake
  const [dragging, setDragging] = useState(false)
  const xhr = useRef<XMLHttpRequest | null>(null)
  const input = useRef<HTMLInputElement>(null)
  // A constant when closed: a new [] each render would restart the effect, which sets state, forever.
  const checks = useChecks(open ? files : NO_FILES)

  // While scans are being sent, new ones wait: the dialog may have to come back with the ones refused.
  const busy = useRef(false)
  const take = (list: FileList | File[]) => {
    if (busy.current) return
    const all = Array.from(list)
    const scans = all.filter(isScan)
    setError(scans.length < all.length ? t.addScan.notScan(SCAN_EXTENSIONS.join(', ')) : null)
    if (scans.length) {
      setFiles(scans)
      // `sent` holds indexes into the old list: the new files are all still to send.
      setSent(new Set())
      setOpen(true)
    }
  }

  // A file dropped anywhere on the window opens the dialog with it.
  useEffect(() => {
    if (!serving) return
    let depth = 0
    const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes('Files')
    const enter = (e: DragEvent) => {
      if (!hasFiles(e)) return
      depth++
      setDragging(true)
    }
    const leave = (e: DragEvent) => hasFiles(e) && --depth <= 0 && setDragging(false)
    const over = (e: DragEvent) => hasFiles(e) && e.preventDefault()
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return
      e.preventDefault()
      depth = 0
      setDragging(false)
      take(e.dataTransfer!.files)
    }
    window.addEventListener('dragenter', enter)
    window.addEventListener('dragleave', leave)
    window.addEventListener('dragover', over)
    window.addEventListener('drop', drop)
    return () => {
      window.removeEventListener('dragenter', enter)
      window.removeEventListener('dragleave', leave)
      window.removeEventListener('dragover', over)
      window.removeEventListener('drop', drop)
    }
  }, [serving])

  const close = () => {
    if (sending) return
    setOpen(false)
    setFiles([])
    setSent(new Set())
    setError(null)
    intake.reset()
  }
  /** The intake looks at the one scan and the line written so far, and puts its draft in the brief. */
  const draft = () => intake.draft({ name: files[0].name, line: brief.trim(), ...(profile ? { profile } : {}), ...(auth ? { auth } : {}) }, files[0])
  // Optimistic: the dialog closes and every scan shows in the queue at once. A refused one
  // takes its row and the unsent ones' rows away and reopens the dialog with them.
  const send = async () => {
    setError(null)
    setOpen(false)
    busy.current = true
    let last: string | null = null
    // Several files sent "first" keep their order at the head of the queue: the last sent goes first, so send them backwards.
    const order = files.map((_, i) => i).filter((i) => !sent.has(i))
    if (first) order.reverse()
    const hide = new Map(order.map((i) => [i, showJobs((jobs) => [sendingRow(files[i], i, profile), ...jobs])]))
    const done = new Set(sent)
    for (const i of order) {
      setSending({ i, p: 0 })
      xhr.current = new XMLHttpRequest()
      try {
        last = await upload(files[i], profile, first, model, auth, briefOf(brief, questions), (p) => setSending({ i, p }), xhr.current)
        done.add(i)
        setSent(new Set(done))
        await refreshJobs()
        hide.get(i)!()
      } catch (e) {
        hide.forEach((h) => h())
        setError(t.addScan.failed(e instanceof Error ? e.message : String(e)))
        setSending(null)
        setOpen(true)
        busy.current = false
        return
      }
    }
    busy.current = false
    setSending(null)
    setFiles([])
    setSent(new Set())
    setBrief('')
    intake.reset()
    if (last) onAdded(last)
  }

  return (
    <>
      <button className="primary add-scan" disabled={!serving || Boolean(sending)} onClick={() => (serving ? input.current?.click() : undefined)} title={serving ? t.addScan.hint : t.addScan.needServe}>
        <Icon name="plus" /> {t.addScan.button}
      </button>
      <input ref={input} type="file" accept={SCAN_EXTENSIONS.join(',')} multiple hidden onChange={(e) => (e.target.files && take(e.target.files), (e.target.value = ''))} />
      {dragging && (
        <div className="drop-veil" aria-hidden="true">
          <div>
            <Icon name="upload" size={34} />
            <b>{t.addScan.drop}</b>
            <span>{SCAN_EXTENSIONS.join(' · ')}</span>
          </div>
        </div>
      )}
      {!open && sending && (
        <span className="muted small">
          {t.addScan.sending(sent.size + 1, files.length, Math.round(sending.p * 100))} <button className="link" onClick={() => xhr.current?.abort()}>{t.addScan.stop}</button>
        </span>
      )}
      {!open && error && (
        <span className="warn" role="alert">
          {error}
        </span>
      )}
      {open && (
        <Modal labelledBy="add-scan-title" onClose={sending ? null : close} wide>
          <h2 id="add-scan-title">{t.addScan.title}</h2>
          <div className="add-scan-body">
          <div className="add-scan-look">
            {files[0] && <ScanPreview file={files[0]} />}
            {views && <img className="intake-views" src={views} alt={t.brief.intakeViews} />}
          </div>
          <div className="add-scan-form">
          <ul className="upload-files">
            {files.map((f, i) => (
              <li key={f.name + i}>
                <span>{f.name}</span>
                <small>{size(f.size)}</small>
                {sending && sending.i === i && <progress value={sending.p} max={1} />}
                {sent.has(i) && <span className="ok sent">✓</span>}
                <CheckNote check={checks.get(i)} />
              </li>
            ))}
          </ul>
          <label className="field">
            <span>{t.brief.label}</span>
            <span className="dictate-field">
              <textarea value={brief} onChange={(e) => setBrief(e.target.value)} rows={4} maxLength={4000} placeholder={t.brief.placeholder} disabled={Boolean(sending || drafting)} />
              <Dictate value={brief} onText={setBrief} disabled={Boolean(sending || drafting)} />
            </span>
          </label>
          {files.length === 1 && <IntakeFields intake={intake} onDraft={draft} disabled={Boolean(sending)} />}
          <label className="field">
            <span>{t.profile}</span>
            <select value={profile || defaultProfile || ''} onChange={(e) => setProfile(e.target.value)} disabled={Boolean(sending)} autoFocus>
              {profiles.map((p) => (
                <option key={p.name} value={p.name}>
                  {t.profileOption(p.label, p.tolerance)}
                </option>
              ))}
            </select>
          </label>
          <AgentFields agent={agent} model={model} setModel={setModel} auth={auth} setAuth={setAuth} disabled={Boolean(sending)} />
          <p className="muted small">{t.agent.billingExplain[(auth || agent.defaultAuth) as 'subscription' | 'api_key']}</p>
          <label className="check">
            <input type="checkbox" checked={first} onChange={(e) => setFirst(e.target.checked)} disabled={Boolean(sending)} /> {t.addScan.first}
          </label>
          {error && (
            <p className="warn" role="alert">
              {error}
            </p>
          )}
          </div>
          </div>
          <div className="modal-actions">
            <button onClick={() => (sending ? xhr.current?.abort() : close())}>{sending ? t.addScan.stop : t.controls.cancel}</button>
            <button className="primary" onClick={send} disabled={Boolean(sending || drafting) || !files.length}>
              {sending ? t.addScan.sending(sent.size + 1, files.length, Math.round(sending.p * 100)) : t.addScan.send(files.length)}
            </button>
          </div>
        </Modal>
      )}
    </>
  )
}

export function CheckNote({ check }: { check: Check | undefined }) {
  if (check === undefined) return null
  if (check === 'busy') return <small className="scan-check muted">{t.addScan.check.busy}</small>
  if (check === null) return <small className="scan-check muted">{t.addScan.check.none}</small>
  if (check === 'big') return <small className="scan-check muted">{t.addScan.check.big(size(CHECK_MAX_BYTES))}</small>
  if (check === 'failed') return <small className="scan-check muted">{t.addScan.check.failed}</small>
  const { line, warnings } = checkLine(check)
  return (
    <div className="scan-check">
      <small className="muted">{line}</small>
      {warnings.map((w) => (
        <small key={w} className="warn">
          {w}
        </small>
      ))}
    </div>
  )
}
