import { describe, expect, it } from 'vitest'
import { builtOn, startNote } from '../lib/format'
import type { Task } from '../types'
import { SEAT, SEAT_RADIUS, SEAT_SIZE, aim, landed, noCarry } from './board'

describe('seats at the incident board', () => {
  const seats = Object.values(SEAT)

  it('gives every worker a seat of its own, far enough apart that two parked lights never touch', () => {
    expect(seats).toHaveLength(4)
    for (let i = 0; i < seats.length; i++)
      for (let j = i + 1; j < seats.length; j++) {
        const gap = Math.hypot(seats[i][0] - seats[j][0], seats[i][1] - seats[j][1])
        expect(gap).toBeGreaterThan(SEAT_SIZE)
      }
  })

  it('keeps every seat off the middle, where the Commander sits, and inside the ring', () => {
    for (const [x, z] of seats) {
      const r = Math.hypot(x, z)
      expect(r).toBeCloseTo(SEAT_RADIUS, 2)
      expect(r - SEAT_SIZE / 2).toBeGreaterThan(0.3)
      expect(r + SEAT_SIZE / 2).toBeLessThan(1.16)
    }
  })
})

describe('where a light points', () => {
  it('follows what its agent is looking at', () => {
    expect(aim(true, true, true, 'none')).toEqual({ where: 'target', power: 1 })
    expect(aim(false, true, true, 'none')).toEqual({ where: 'target', power: 1 })
  })

  it('sends a worker with nothing to look at back to its seat, dimmer once it has finished', () => {
    expect(aim(true, false, false, 'none')).toEqual({ where: 'seat', power: 0.7 })
    expect(aim(true, true, false, 'none')).toEqual({ where: 'seat', power: 1 })
  })

  it('leaves seated workers in their seats while a decision is waiting', () => {
    expect(aim(true, false, false, 'other').where).toBe('seat')
    expect(aim(true, true, false, 'other').where).toBe('seat')
  })

  it('turns workers out on the floor to the service awaiting a decision, the one that asked brightest', () => {
    expect(aim(true, true, true, 'other')).toEqual({ where: 'gate', power: 1 })
    expect(aim(true, true, true, 'mine')).toEqual({ where: 'gate', power: 1.25 })
    expect(aim(true, false, true, 'other')).toEqual({ where: 'gate', power: 0.62 })
  })

  it('never moves the Commander off the board for a decision, or to a seat', () => {
    expect(aim(false, true, true, 'other')).toEqual({ where: 'target', power: 1 })
    expect(aim(false, false, false, 'other')).toEqual({ where: 'nowhere', power: 0 })
  })
})

describe('a report reaching the board', () => {
  /** Runs frames of [busy, onTask, home] and says on which ones a report landed. */
  const frames = (...steps: [boolean, boolean, boolean][]) => {
    const c = noCarry()
    return steps.map(([busy, onTask, home]) => landed(c, busy, onTask, home))
  }

  it('lands once, on the frame the light gets home after a task', () => {
    expect(frames([true, true, false], [false, false, false], [false, false, false], [false, false, true], [false, false, true])).toEqual([false, false, false, true, false])
  })

  it('does not land while the light is still on its way', () => {
    expect(frames([true, true, false], [false, false, false], [false, false, false])).toEqual([false, false, false])
  })

  it('lands at once if the worker is sent out again before it gets home', () => {
    expect(frames([true, true, false], [false, false, false], [true, true, false], [true, true, false])).toEqual([false, false, true, false])
  })

  it('does not land for a worker that sat at the board without a task', () => {
    expect(frames([false, false, true], [true, false, true], [false, false, true])).toEqual([false, false, false])
  })

  it('lands again for the next task', () => {
    expect(frames([true, true, false], [false, false, true], [true, true, false], [false, false, true])).toEqual([false, true, false, true])
  })
})

describe('what a task builds on', () => {
  const task = (id: string, owner: Task['owner'], depends_on: string[] = []): Task => ({ id, owner, depends_on, title: '', detail: '', service: null, status: 'done', result: '', revision: 1, reason: '' })
  const tasks = [task('T1', 'investigator'), task('T2', 'librarian'), task('T3', 'skeptic', ['T1', 'T2', 'T9'])]

  it('names each task it depends on with the agent that did it, leaving out ones that do not exist', () => {
    expect(builtOn(tasks, 'T3')).toEqual([
      { id: 'T1', owner: 'investigator' },
      { id: 'T2', owner: 'librarian' },
    ])
  })

  it('is empty for a task with no dependencies, an unknown task and no task', () => {
    expect(builtOn(tasks, 'T1')).toEqual([])
    expect(builtOn(tasks, 'T7')).toEqual([])
    expect(builtOn(tasks, null)).toEqual([])
  })

  it('says whose work a task starts from, grouped by agent', () => {
    expect(startNote(tasks, 'T3')).toBe('using Investigator T1, Librarian T2')
    expect(startNote([...tasks, task('T4', 'operator', ['T1', 'T3']), task('T5', 'investigator', ['T1'])], 'T4')).toBe('using Investigator T1, Skeptic T3')
    expect(startNote([task('T1', 'investigator'), task('T2', 'investigator'), task('T3', 'skeptic', ['T1', 'T2'])], 'T3')).toBe('using Investigator T1 T2')
  })

  it('is plain "starting" for a task that builds on nothing', () => {
    expect(startNote(tasks, 'T1')).toBe('starting')
  })
})
