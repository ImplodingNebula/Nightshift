import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { emptyRun, reduce } from './lib/reduce'
import { healthNow, useStore } from './store'
import type { Health, RunEvent, Scenario } from './types'

// A real saved run, as the API serves it for replay.
const ID = 'eval-red-herring-1210232436'
const saved = JSON.parse(readFileSync(new URL(`../../data/runs/featured/${ID}.json`, import.meta.url), 'utf8')) as { events: RunEvent[] }
const whole = saved.events.reduce((run, event) => reduce(run, event, new Set<string>()), emptyRun())

const reply = (body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } }))

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('fetch', vi.fn((url: string) => reply(String(url).endsWith('/trace') ? saved : [])))
})
afterEach(() => {
  useStore.getState().leave()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('replaying a saved run', () => {
  it('plays events one after another, not all at once', async () => {
    void useStore.getState().replay(ID)
    await vi.advanceTimersByTimeAsync(3000)
    const run = useStore.getState().run!
    expect(run.id).toBe(ID)
    expect(run.outcome).toBeFalsy()
  })

  it('skips to the end: the same board as playing every event', async () => {
    void useStore.getState().replay(ID)
    await vi.advanceTimersByTimeAsync(3000)
    useStore.getState().skipToEnd()
    await vi.advanceTimersByTimeAsync(200)
    expect(whole.outcome).toBeTruthy()
    expect(useStore.getState().run).toEqual(whole)
  })

  it('skips to the end from a paused replay, and is no longer paused', async () => {
    void useStore.getState().replay(ID)
    await vi.advanceTimersByTimeAsync(2000)
    useStore.getState().togglePause()
    await vi.advanceTimersByTimeAsync(2000)
    expect(useStore.getState().paused).toBe(true)
    useStore.getState().skipToEnd()
    await vi.advanceTimersByTimeAsync(300)
    expect(useStore.getState().run).toEqual(whole)
    expect(useStore.getState().paused).toBe(false)
  })

  it('skips to the end from a replay opened at a chosen moment', async () => {
    void useStore.getState().replay(ID, 40)
    await vi.advanceTimersByTimeAsync(500)
    expect(useStore.getState().paused).toBe(true)
    expect(useStore.getState().run!.outcome).toBeFalsy()
    useStore.getState().skipToEnd()
    await vi.advanceTimersByTimeAsync(300)
    expect(useStore.getState().run).toEqual(whole)
  })

  it('stops for good when the screen is left, even if a skip was asked for', async () => {
    void useStore.getState().replay(ID)
    await vi.advanceTimersByTimeAsync(2000)
    useStore.getState().skipToEnd()
    useStore.getState().leave()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(useStore.getState().run).toBe(null)
    expect(useStore.getState().mode).toBe('idle')
  })

  it('a skip asked of one replay does not carry over to the next', async () => {
    void useStore.getState().replay(ID)
    await vi.advanceTimersByTimeAsync(2000)
    useStore.getState().skipToEnd()
    await vi.advanceTimersByTimeAsync(200)
    void useStore.getState().replay(ID)
    await vi.advanceTimersByTimeAsync(3000)
    expect(useStore.getState().run!.outcome).toBeFalsy()
  })
})

describe('the incident previewed on the first screen', () => {
  const failing: Health = { status: 'failing', severity: 1, error_rate: 30, latency_p95: 4000, version: '1.0.0', replicas: 2 }
  const preview = { id: 'x', root: 'payments-api', hit: { 'payments-api': failing } } as unknown as Scenario

  it('colours the map while nothing is running', () => {
    expect(healthNow({ run: null, preview })).toBe(preview.hit)
    expect(healthNow({ run: null, preview: null })).toBeUndefined()
  })

  it('never colours a run: the health of the run wins', () => {
    expect(healthNow({ run: whole, preview })).toBe(whole.health)
    expect(whole.health['payments-api']?.status ?? 'ok').toBe('ok')
  })
})
