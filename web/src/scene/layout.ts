// Where everything stands on the floor. Behind the system is the crew's own row (the incident
// board, where the Commander works, and the knowledge base); the system itself is four rows from
// back to front: edge, services, data, external.

import { Vector3 } from 'three'
import type { AgentId, SystemInfo } from '../types'

const AT: Record<string, [number, number]> = {
  'edge-gateway': [-2.6, -8.8], 'storefront-web': [3.6, -8.8],
  'catalog-api': [-7.4, -4.6], 'checkout-api': [-0.4, -4.6], 'inventory-api': [6.6, -4.6],
  'auth-api': [-10.2, -1.2], 'search-api': [-4.2, -1.2], 'payments-api': [3.0, -1.2], 'notify-worker': [9.8, -1.2],
  'session-cache': [-8.6, 3.6], 'search-index': [-3.0, 3.6], 'orders-db': [3.0, 3.6], 'event-queue': [8.8, 3.6],
  cardbridge: [5.6, 8.2],
}
export const TIER_Z = { edge: -8.8, app: -2.9, data: 3.6, external: 8.2 } as const
export const TIER_LABEL = { edge: 'Edge', app: 'Services', data: 'Data', external: 'Third party' } as const
export const TIER_X = -13.2

/**
 * The incident board and the knowledge base are not part of the system the crew is fixing: they
 * are where the crew works from. They stand in a row of their own behind it. The Commander works
 * at the board, which is why its place is called the desk in code.
 */
export const CREW_Z = -14.4
export const DESK = new Vector3(-5.4, 0, CREW_Z)
export const LIB = new Vector3(4.2, 0, CREW_Z - 0.2)

/**
 * Each agent's lamp hangs above whatever it is lighting, so its cone comes straight down onto the
 * thing instead of crossing the floor. Each leans a little its own way, so two agents on the same
 * service show as two cones.
 */
export const LAMP_HEIGHT = 8.5
export const LEAN: Record<AgentId, [number, number]> = {
  commander: [0, -1.1],
  investigator: [-1.6, -0.7],
  librarian: [1.3, -1.2],
  operator: [1.7, -0.5],
  skeptic: [-0.4, 1.5],
}

export function place(system: SystemInfo): Map<string, Vector3> {
  const out = new Map<string, Vector3>()
  const spare: Record<string, number> = {}
  for (const s of system.services) {
    const known = AT[s.id]
    const n = (spare[s.tier] = (spare[s.tier] ?? 0) + 1)
    out.set(s.id, known ? new Vector3(known[0], 0, known[1]) : new Vector3(-12 + n * 4, 0, TIER_Z[s.tier] + 2.4))
  }
  return out
}

export function spot(target: string | null, pos: Map<string, Vector3>): Vector3 | null {
  if (!target) return null
  if (target === 'lib') return LIB
  if (target === 'desk') return DESK
  return pos.get(target) ?? null
}

/** Critically damped spring: eases in and out, never overshoots. */
export function smooth(current: Vector3, target: Vector3, velocity: Vector3, time: number, dt: number) {
  const omega = 2 / Math.max(time, 0.0001)
  const x = omega * dt
  const k = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x)
  for (const axis of ['x', 'y', 'z'] as const) {
    const change = current[axis] - target[axis]
    const temp = (velocity[axis] + omega * change) * dt
    velocity[axis] = (velocity[axis] - omega * temp) * k
    current[axis] = target[axis] + (change + temp) * k
  }
}

/** The same spring for one number: brightness and similar values ease in and out instead of snapping. */
export function settle(s: { x: number; v: number }, target: number, time: number, dt: number) {
  const omega = 2 / Math.max(time, 0.0001)
  const x = omega * dt
  const k = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x)
  const change = s.x - target
  const temp = (s.v + omega * change) * dt
  s.v = (s.v - omega * temp) * k
  s.x = target + (change + temp) * k
  return s.x
}
