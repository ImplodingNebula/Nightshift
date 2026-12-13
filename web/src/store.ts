// App state: what the API knows (system, scenarios, saved runs) and the run on screen, which is
// either live (events arrive from the server as they happen) or a replay of a saved trace.

import { setNames } from './lib/format'
import { create } from 'zustand'
import { emptyRun, reduce } from './lib/reduce'
import type { KbDoc, RunEvent, RunMeta, RunState, Scenario, SystemInfo } from './types'

export class ApiError extends Error {
  code: string
  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

async function api<T>(path: string, body?: unknown): Promise<T> {
  let res: Response
  try {
    res = await fetch(path, body === undefined ? undefined : {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  } catch {
    throw new ApiError('offline', 'The Nightshift server is not reachable. Start it and reload.')
  }
  if (!res.ok) {
    const detail = (await res.json().catch(() => null))?.detail
    throw new ApiError(detail?.code ?? 'error', detail?.message ?? `The server answered ${res.status}.`)
  }
  return res.json() as Promise<T>
}

export interface DocView {
  /** A reference id such as LOG-2 or KB:rb-payments-pool#3. */
  ref: string
}

interface Store {
  system: SystemInfo | null
  scenarios: Scenario[]
  saved: RunMeta[]
  kb: KbDoc[]
  provider: { model: string; configured: boolean } | null
  mode: 'idle' | 'live' | 'replay'
  run: RunState | null
  speed: number
  paused: boolean
  error: string | null
  /** The source currently opened from a citation chip. */
  doc: DocView | null
  /** The incident write-up is open in the middle of the screen. */
  reading: boolean
  /** Highlight shared between the map and the panels. */
  hover: string | null

  load: () => Promise<void>
  start: (scenario: string, page: string) => Promise<void>
  /** Plays a saved run back. With `until`, jumps straight to that event number and pauses there. */
  replay: (id: string, until?: number) => Promise<void>
  togglePause: () => void
  /** Takes a replay straight to its last event. */
  skipToEnd: () => void
  answer: (id: string, text: string) => Promise<void>
  decide: (id: string, decision: 'approved' | 'modified' | 'rejected', params?: Record<string, unknown>, note?: string) => Promise<void>
  say: (text: string) => Promise<void>
  stop: () => Promise<void>
  leave: () => void
  setSpeed: (speed: number) => void
  /** Opens a source by its code, or the write-up with 'writeup'; null closes the source. */
  openDoc: (ref: string | null) => void
  closeReading: () => void
  setHover: (id: string | null) => void
  /** The incident the first screen is showing on the map, before any run. */
  preview: Scenario | null
  setPreview: (scenario: Scenario | null) => void
  clearError: () => void
}

/**
 * How each service is doing, for the map: the run on screen if there is one, otherwise the incident
 * the first screen is previewing. A run always wins, so a preview can never colour a real run.
 */
export const healthNow = (s: Pick<Store, 'run' | 'preview'>) => (s.run ? s.run.health : s.preview?.hit)

/**
 * The service the fault on the map starts at: that of the incident the run on screen is working,
 * otherwise of the one the first screen is previewing. The crew is never told; the map is the
 * viewer's picture, not theirs.
 */
export const originNow = (s: Pick<Store, 'run' | 'preview' | 'scenarios'>) =>
  (s.run ? s.scenarios.find((x) => x.id === s.run!.scenario)?.root : s.preview?.root) ?? null

let source: EventSource | null = null
let playToken = 0
/** The replay (by its play token) that has been asked to jump to its end. */
let rush = 0

export const useStore = create<Store>((set, get) => {
  const services = () => new Set((get().system?.services ?? []).map((s) => s.id))
  const apply = (event: RunEvent) => set((st) => (st.run ? { run: reduce(st.run, event, services()) } : {}))
  const fail = (err: unknown) => set({ error: err instanceof Error ? err.message : 'Something went wrong.' })

  const closeStreams = () => {
    source?.close()
    source = null
    playToken++
  }

  return {
    system: null,
    scenarios: [],
    saved: [],
    kb: [],
    provider: null,
    mode: 'idle',
    run: null,
    speed: 1,
    paused: false,
    error: null,
    doc: null,
    reading: false,
    hover: null,
    preview: null,

    load: async () => {
      try {
        const [system, scenarios, saved, provider, kb] = await Promise.all([
          api<SystemInfo>('/api/system'),
          api<Scenario[]>('/api/scenarios'),
          api<RunMeta[]>('/api/runs'),
          api<{ model: string; configured: boolean }>('/api/health'),
          api<KbDoc[]>('/api/kb'),
        ])
        setNames(system.services)
        set({ system, scenarios, saved, provider, kb })
      } catch (err) {
        fail(err)
      }
    },

    start: async (scenario, page) => {
      try {
        closeStreams()
        const { id } = await api<{ id: string }>('/api/runs', { scenario, page })
        set({ mode: 'live', run: emptyRun(), doc: null, reading: false, error: null })
        source = new EventSource(`/api/runs/${id}/events`)
        source.onmessage = (msg) => {
          const event = JSON.parse(msg.data) as RunEvent
          apply(event)
          if (event.type === 'run.finished') {
            closeStreams()
            api<RunMeta[]>('/api/runs').then((saved) => set({ saved })).catch(() => {})
          }
        }
        source.onerror = () => {
          if (get().run?.outcome) return
          set({ error: 'Lost the connection to the run. It may still be going; reload to pick it up from the saved runs.' })
        }
      } catch (err) {
        fail(err)
      }
    },

    replay: async (id, until) => {
      try {
        closeStreams()
        const trace = await api<{ events: RunEvent[] }>(`/api/runs/${id}/trace`)
        set({ mode: 'replay', run: emptyRun(), doc: null, reading: false, error: null, paused: false })
        const token = ++playToken
        if (until) {
          const known = services()
          let state = emptyRun()
          for (const event of trace.events) if (event.seq <= until) state = reduce(state, event, known)
          set({ run: state, paused: true })
        }
        // Bookkeeping events are applied together with the next visible one.
        const quiet = new Set(['model.call', 'world.updated', 'agent.state', 'hypothesis.updated', 'plan.reviewed'])
        const floor: Record<string, number> = { 'tool.call': 0.7, 'tool.result': 0.45, 'question.answered': 2.5, 'approval.resolved': 3.5 }
        // Waits in short steps, so a request to skip to the end (or to leave) is heard at once.
        const going = () => token === playToken && rush !== token
        const wait = async (ms: number) => {
          const end = Date.now() + ms
          while (going() && Date.now() < end) await new Promise((done) => setTimeout(done, Math.min(80, Math.max(end - Date.now(), 1))))
        }
        let last = 0
        for (let i = 0; i < trace.events.length; i++) {
          const event = trace.events[i]
          if (until && event.seq <= until) {
            last = event.ts
            continue
          }
          if (!quiet.has(event.type)) await wait((Math.min(Math.max(event.ts - last, floor[event.type] ?? 0.3), 2.4) * 1000) / get().speed)
          while (get().paused && going()) await wait(120)
          if (token !== playToken) return
          if (rush === token) {
            // Everything that is left, in one step.
            const known = services()
            let state = get().run ?? emptyRun()
            for (const rest of trace.events.slice(i)) state = reduce(state, rest, known)
            set({ run: state, paused: false })
            return
          }
          last = event.ts
          apply(event)
        }
      } catch (err) {
        fail(err)
      }
    },

    togglePause: () => set((st) => ({ paused: !st.paused })),
    skipToEnd: () => {
      if (get().mode === 'replay') rush = playToken
    },

    answer: async (id, text) => {
      const run = get().run
      if (!run || get().mode !== 'live') return
      try {
        await api(`/api/runs/${run.id}/answer`, { id, text })
      } catch (err) {
        fail(err)
      }
    },

    decide: async (id, decision, params, note) => {
      const run = get().run
      if (!run || get().mode !== 'live') return
      try {
        await api(`/api/runs/${run.id}/decision`, { id, decision, params: params ?? null, note: note ?? '' })
      } catch (err) {
        fail(err)
      }
    },

    say: async (text) => {
      const run = get().run
      if (!run || get().mode !== 'live' || !text.trim()) return
      try {
        await api(`/api/runs/${run.id}/message`, { text })
      } catch (err) {
        fail(err)
      }
    },

    stop: async () => {
      const run = get().run
      if (!run) return
      if (get().mode === 'live' && !run.outcome) {
        try {
          await api(`/api/runs/${run.id}/stop`, {})
        } catch (err) {
          fail(err)
        }
      }
    },

    leave: () => {
      closeStreams()
      set({ mode: 'idle', run: null, doc: null, reading: false })
      api<RunMeta[]>('/api/runs').then((saved) => set({ saved })).catch(() => {})
    },

    setSpeed: (speed) => set({ speed }),
    openDoc: (ref) => (ref === 'writeup' ? set({ reading: true, doc: null }) : set({ doc: ref ? { ref } : null })),
    closeReading: () => set({ reading: false, doc: null }),
    setHover: (hover) => set({ hover }),
    setPreview: (preview) => set({ preview }),
    clearError: () => set({ error: null }),
  }
})

export { api }
