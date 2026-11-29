// SPDX-License-Identifier: AGPL-3.0-only
// The selected job's journal, live: the server sends it whole on connect, then
// each new event. On a reconnect it is sent whole again, so the list restarts.
import { useEffect, useState } from 'react'
import type { JournalEvent } from '../../shared/src/journal.ts'

export function useJournal(jobId: string | null): { events: JournalEvent[]; connected: boolean } {
  const [events, setEvents] = useState<JournalEvent[]>([])
  const [connected, setConnected] = useState(false)
  useEffect(() => {
    setEvents([])
    if (!jobId) return
    let ws: WebSocket | null = null
    let retry: ReturnType<typeof setTimeout> | undefined
    let stopped = false
    const open = () => {
      ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws?job=${encodeURIComponent(jobId)}`)
      ws.onopen = () => {
        setConnected(true)
        setEvents([])
      }
      ws.onmessage = (m) => {
        const msg = JSON.parse(String(m.data)) as { type: string; events?: JournalEvent[] }
        if (msg.type === 'events' && msg.events) setEvents((prev) => [...prev, ...msg.events!])
      }
      ws.onclose = () => {
        setConnected(false)
        if (!stopped) retry = setTimeout(open, 1500)
      }
    }
    open()
    return () => {
      stopped = true
      clearTimeout(retry)
      ws?.close()
    }
  }, [jobId])
  return { events, connected }
}

export interface JobSummary {
  jobId: string
  scan: string | null
  status: string
  stage: string | null
  snapshots: number
  created: string | null
  position: number | null
  mode: string
  attempts: number
  endReason: string | null
  withinPct: number | null
  tolerance: number | null
  turns: number
  tokens: number
  criteriaMet: boolean | null
  profile: string | null
  runStarted: string | null
  runEnded: string | null
}

/** The jobs on disk, refreshed every few seconds. */
export function useJobs(): JobSummary[] | null {
  const [jobs, setJobs] = useState<JobSummary[] | null>(null)
  useEffect(() => {
    let stopped = false
    const load = () =>
      fetch('/api/jobs')
        .then((r) => r.json())
        .then((j: JobSummary[]) => !stopped && setJobs(j))
        .catch(() => {})
    load()
    const timer = setInterval(load, 3000)
    return () => {
      stopped = true
      clearInterval(timer)
    }
  }, [])
  return jobs
}
