// SPDX-License-Identifier: AGPL-3.0-only
// No store imported here: this module runs inside workers too (a worker
// that drives helper workers), and zustand has no place in their bundles.

let nextWorkerId = 0

/** What a request's progress looks like to the page's activity readout. */
export interface WorkerActivity { text: string; percent: number | null }

let activity: (id: string, progress: WorkerActivity | null) => void = () => {}

/** Where every WorkerRpc reports its requests — the page's task activity
 *  store registers itself (src/state/taskActivity.ts); without it nothing
 *  is reported, as in a worker. */
export function setWorkerActivity(sink: (id: string, progress: WorkerActivity | null) => void): void {
  activity = sink
}

/** Request failures and worker failures are different: an ordinary error
 *  rejects one job; a dead worker must release every waiter and stay dead until
 *  its owner has recreated the worker and restored any required state. */
export class WorkerRpc {
  private activityId = ++nextWorkerId
  private taskId(id: number): string { return `worker-${this.activityId}-${id}` }
  private activeRequests = new Set<number>()
  private worker: Worker | null = null
  private pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>()
  /** Settles once every request sent so far has been answered or let go —
   *  where a later request's time limit starts. */
  private before: Promise<void> = Promise.resolve()
  dead = false
  onFailure: ((message: string) => void) | null = null

  constructor(private create: () => Worker, private name: string, private event?: (message: unknown) => boolean) {
    this.restart()
  }

  restart(): void {
    if (this.worker) this.fail(`${this.name} was restarted.`)
    const worker = this.create()
    this.worker = worker
    this.dead = false
    worker.onmessage = ({ data }) => {
      if (this.worker !== worker || this.dead) return
      if (data.type === 'progress' && typeof data.text === 'string') {
        const id = typeof data.requestId === 'number' ? data.requestId : this.activeRequests.values().next().value
        if (id !== undefined && this.activeRequests.has(id)) {
          const percent = typeof data.fraction === 'number' ? data.fraction * 100 : data.percent
          activity(this.taskId(id), {
            text: data.text,
            percent: typeof percent === 'number' && Number.isFinite(percent) ? Math.round(Math.max(0, Math.min(100, percent))) : null,
          })
        }
      }
      if (data.type === 'progress') {
        this.event?.(data)
        return
      }
      if (this.event?.(data)) return
      if (this.activeRequests.delete(data.requestId)) activity(this.taskId(data.requestId), null)
      const entry = this.pending.get(data.requestId)
      if (!entry) return
      this.pending.delete(data.requestId)
      if (data.type === 'error') entry.reject(new Error(data.message))
      else entry.resolve(data)
    }
    worker.onerror = (error) => {
      error.preventDefault?.()
      this.fail(`${this.name} failed${error.message ? `: ${error.message}` : '.'}`)
    }
    worker.onmessageerror = () => this.fail(`${this.name} returned an unreadable response.`)
  }

  fail(message: string): void {
    this.dead = true
    const worker = this.worker
    this.worker = null
    if (worker) {
      worker.onmessage = worker.onerror = worker.onmessageerror = null
      worker.terminate()
    }
    const entries = [...this.pending.values()]
    this.pending.clear()
    for (const id of this.activeRequests) activity(this.taskId(id), null)
    this.activeRequests.clear()
    for (const entry of entries) {
      entry.reject(new Error(message))
    }
    this.onFailure?.(message)
  }

  /** Ask the worker; resolves with its answer. With `limitMs`, a request not
   *  answered that long after the ones sent before it were — a worker runs
   *  them one at a time, so the clock starts when it can get to this one —
   *  is let go: it rejects saying which request it was, and an answer that
   *  comes later is dropped. */
  request<T>(message: { requestId: number; type?: string; op?: string }, transfer: Transferable[] = [], limitMs?: number): Promise<T> {
    if (this.dead || !this.worker) return Promise.reject(new Error(`${this.name} is unavailable. Retry the operation.`))
    const id = message.requestId
    const operation = message.op ?? message.type
    const label = operation?.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[-_]/g, ' ')
    activity(this.taskId(id), { text: label ? `${this.name}: ${label}` : this.name, percent: null })
    this.activeRequests.add(id)
    let timer: ReturnType<typeof setTimeout> | undefined
    /** Resolves when the worker is done with this request — its answer, its
     *  failure — not when the caller is let go: the worker is still busy. */
    let freed!: () => void
    const free = new Promise<void>((resolve) => { freed = resolve })
    let letGo!: (error: Error) => void
    const answer = new Promise<T>((resolve, reject) => {
      letGo = reject
      this.pending.set(id, { resolve: (value) => { freed(); resolve(value as T) }, reject: (error) => { freed(); reject(error) } })
      try { this.worker!.postMessage(message, transfer) }
      catch (error) {
        this.pending.delete(id)
        this.activeRequests.delete(id)
        activity(this.taskId(id), null)
        freed()
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    })
    if (limitMs !== undefined) {
      void this.before.then(() => {
        if (!this.pending.has(id)) return
        timer = setTimeout(() => {
          if (!this.pending.has(id)) return
          // The late answer, or the worker's failure, frees the queue and is
          // otherwise dropped; a worker silent for another limit frees it too,
          // so the requests behind it still time out.
          const placeholder = { resolve: freed, reject: freed }
          this.pending.set(id, placeholder)
          setTimeout(() => {
            // Still silent: forget the request, or it stays pending and on
            // the activity readout for good.
            if (this.pending.get(id) === placeholder) {
              this.pending.delete(id)
              if (this.activeRequests.delete(id)) activity(this.taskId(id), null)
            }
            freed()
          }, limitMs)
          const what = (message as { type?: unknown }).type
          letGo(new Error(`${this.name} did not answer${typeof what === 'string' ? ` the "${what}" request` : ''} in ${limitMs / 1000} s; it was let go.`))
        }, limitMs)
      })
    }
    this.before = Promise.all([this.before, free]).then(() => {})
    return answer.finally(() => clearTimeout(timer))
  }

  post(message: unknown): void { this.worker?.postMessage(message) }
  dispose(): void {
    this.onFailure = null
    this.fail(`${this.name} was shut down.`)
  }
}
