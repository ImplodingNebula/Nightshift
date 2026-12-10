// Where everything stands on the floor. Four rows from back to front: edge, services, data, external.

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

/** The knowledge base shelf and the Commander's desk are places on the floor too. */
export const LIB = new Vector3(-9.6, 0, 8.6)
export const DESK = new Vector3(0.5, 0, -14)

/** Each agent's light hangs from its own point above the floor. */
export const RIGS: Record<AgentId, Vector3> = {
  commander: new Vector3(0.5, 15, -17),
  investigator: new Vector3(-9, 17, -8),
  librarian: new Vector3(-16, 14, 4),
  operator: new Vector3(10, 17, -8),
  skeptic: new Vector3(1, 19, 13),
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
