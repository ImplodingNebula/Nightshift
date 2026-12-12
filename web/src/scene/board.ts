// The incident board is the one place the crew shares. A worker with nothing to look at goes back
// to it: its light walks home and shrinks into a small seat of its own, which lights up in its
// place, so the board never has several full lights piled on it. This file holds the parts of that
// with no drawing in them.

import type { AgentId } from '../types'

export type Worker = Exclude<AgentId, 'commander'>

/** How far a seat is from the middle of the board, which is the Commander's own place. */
export const SEAT_RADIUS = 0.78
/** The width of a seat. Seats are further apart than this, so two never touch. */
export const SEAT_SIZE = 0.44
/** How close a light has to be to its seat before it counts as having arrived. */
export const SEAT_REACH = 0.9

/** Where each worker sits, as an offset from the middle of the board: [x, z]. */
export const SEAT: Record<Worker, [number, number]> = {
  investigator: [-0.5515, 0.5515],
  operator: [0.5515, 0.5515],
  skeptic: [-0.5515, -0.5515],
  librarian: [0.5515, -0.5515],
}

/** What has to be remembered about one worker between frames to know when its report lands. */
export interface Carry {
  /** It was on a task the last time it was busy. */
  had: boolean
  /** It has finished and is on its way back with the report. */
  carrying: boolean
}

export const noCarry = (): Carry => ({ had: false, carrying: false })

/**
 * Follows one worker from frame to frame. True on the one frame its report reaches the board:
 * when its light gets home, or, if it is sent out again before it gets there, at that moment,
 * because the report was written either way.
 */
export function landed(c: Carry, busy: boolean, onTask: boolean, home: boolean): boolean {
  if (busy) {
    const late = c.carrying
    c.carrying = false
    c.had = onTask
    return late
  }
  if (c.had) {
    c.had = false
    c.carrying = true
  }
  if (c.carrying && home) {
    c.carrying = false
    return true
  }
  return false
}

/** Where one light should point this frame, and how bright it should be. */
export interface Aim {
  where: 'target' | 'seat' | 'gate' | 'nowhere'
  power: number
}

/**
 * A light follows what its agent is looking at. A worker with nothing to look at goes back to its
 * seat at the board: dimmer on the way if it has finished, full if it is reading the board for a
 * task. While a decision is waiting, the workers that are out on the floor turn to the service in
 * question and the one that asked burns brightest. Workers in their seats stay there: sending
 * them out and back for a decision that may take a moment would only be noise.
 */
export function aim(worker: boolean, busy: boolean, hasTarget: boolean, gate: 'none' | 'mine' | 'other'): Aim {
  if (!hasTarget) return worker ? { where: 'seat', power: busy ? 1 : 0.7 } : { where: 'nowhere', power: 0 }
  const power = busy ? 1 : 0
  if (gate === 'none' || !worker) return { where: 'target', power }
  return { where: 'gate', power: gate === 'mine' ? 1.25 : power || 0.62 }
}
