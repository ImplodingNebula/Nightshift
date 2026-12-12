import { readFileSync, readdirSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { Evidence, Hypothesis, RunEvent } from '../types'
import { findingTitle, rankTheories, theoryTitle } from './format'
import { emptyRun, reduce } from './reduce'

const DIR = new URL('../../../data/runs/featured/', import.meta.url)
const RUNS = readdirSync(DIR)
  .filter((name) => name.endsWith('.json'))
  .map((name) => ({ name, events: (JSON.parse(readFileSync(new URL(name, DIR), 'utf8')) as { events: RunEvent[] }).events }))

/** The words an event puts in the activity log, as the crew or the human wrote them. */
function said(e: RunEvent): string | undefined {
  const at = (key: string) => (e[key] as Record<string, string> | undefined) ?? {}
  switch (e.type) {
    case 'tool.result':
      return e.summary as string
    case 'challenge.added':
      return at('challenge').summary
    case 'plan.revised':
      return e.reason as string
    case 'conflict.added':
      return at('conflict').recommendation
    case 'question.answered':
      return e.answer as string
    case 'action.executed':
      return e.message as string
    case 'user.message':
      return e.text as string
  }
}

describe('the activity log', () => {
  it('keeps every line whole, so "More" opens all of it', () => {
    let long = 0
    for (const { name, events } of RUNS) {
      let run = emptyRun()
      for (const e of events) {
        run = reduce(run, e, new Set<string>())
        const text = said(e)
        const line = run.feed[run.feed.length - 1]
        if (!text || line?.seq !== e.seq) continue
        // A tool's summary may lose the service id at its start (the line names the service instead); never its end.
        if (e.type === 'tool.result' && text.length < 100) continue
        const kept = e.type === 'tool.result' ? text.slice(-60) : text
        expect(line.text.endsWith(kept), `${name} #${e.seq} ${e.type}`).toBe(true)
        if (text.length > 160) long++
      }
    }
    // The saved runs do hold lines longer than any cut that used to be made.
    expect(long).toBeGreaterThan(10)
  })

  it('keeps the human\'s own words whole too', () => {
    const words = 'Do not roll anything back tonight. '.repeat(12).trim()
    const base = { seq: 1, ts: 0, clock: '21:00:00' }
    let run = reduce(emptyRun(), { ...base, type: 'user.message', text: words } as RunEvent, new Set<string>())
    expect(run.feed.at(-1)!.text).toBe(`You said: ${words}`)
    run = reduce(run, { ...base, seq: 2, type: 'approval.resolved', id: 'A1', decision: 'rejected', note: words } as RunEvent, new Set<string>())
    expect(run.feed.at(-1)!.text).toBe(`You rejected: ${words}`)
  })

  it('keeps a long note about sources that disagree whole', () => {
    const recommendation = 'Trust the runbook over the old incident note. '.repeat(8).trim()
    const conflict = { between: ['KB:a#1', 'KB:b#2'], explanation: 'They differ.', recommendation, by: 'librarian' }
    const run = reduce(emptyRun(), { seq: 1, ts: 0, clock: '21:00:00', type: 'conflict.added', conflict } as RunEvent, new Set<string>())
    expect(run.feed.at(-1)!.text).toBe(`Sources disagree: ${recommendation}`)
  })

  it('says what a verdict is about in words, not only by its number', () => {
    const challenge = { hypothesis: 'H2', verdict: 'weak', summary: 'The timing does not fit.' }
    const run = reduce(emptyRun(), { seq: 1, ts: 0, clock: '21:00:00', type: 'challenge.added', challenge } as RunEvent, new Set<string>())
    expect(run.feed.at(-1)!.text).toBe('Verdict on theory H2: weak. The timing does not fit.')
  })
})

const theory = (id: string, confidence: number, status: Hypothesis['status'] = 'open'): Hypothesis => ({ id, confidence, status, statement: `statement of ${id}`, service: null })

describe('theories', () => {
  it('reads the most likely one first and the ones ruled out last', () => {
    const order = rankTheories([theory('H1', 0.99, 'rejected'), theory('H2', 0.4), theory('H3', 0.8), theory('H4', 0, 'rejected')]).map((h) => h.id)
    expect(order).toEqual(['H3', 'H2', 'H1', 'H4'])
  })

  it('does not reorder the list it is given', () => {
    const all = [theory('H1', 0.2), theory('H2', 0.9)]
    rankTheories(all)
    expect(all.map((h) => h.id)).toEqual(['H1', 'H2'])
  })

  it('spells out what a bare number stands for', () => {
    const all = [theory('H1', 0.5, 'rejected'), theory('H2', 0.9), theory('H3', 0.3)]
    expect(theoryTitle(all, 'H2')).toBe('Theory H2, the leading one: statement of H2')
    expect(theoryTitle(all, 'H1')).toBe('Theory H1, ruled out: statement of H1')
    expect(theoryTitle(all, 'H3')).toBe('Theory H3: statement of H3')
    expect(theoryTitle(all, 'H9')).toBe('Theory H9')
    expect(theoryTitle([], 'H1')).toBe('Theory H1')
  })

  it('spells out a finding the same way', () => {
    const all = [{ id: 'E3', claim: 'the pool is full' }] as Evidence[]
    expect(findingTitle(all, 'E3')).toBe('Finding E3: the pool is full')
    expect(findingTitle(all, 'E7')).toBe('Finding E7')
  })

  it('finds two theories in the saved run that changed its mind', () => {
    const { events } = RUNS.find((r) => r.name.includes('pool-exhaustion'))!
    const run = events.reduce((state, e) => reduce(state, e, new Set<string>()), emptyRun())
    const ranked = rankTheories(run.hypotheses)
    expect(ranked.map((h) => [h.id, h.status])).toEqual([
      ['H2', 'confirmed'],
      ['H1', 'rejected'],
    ])
  })
})
