// Which way trouble travels along the lines between failing services.

import type { Health, Service } from '../types'

export const lineKey = (from: string, to: string) => `${from}>${to}`

/**
 * For every line whose two ends are both unhealthy, the end the trouble leaves from. A line is
 * named by the service that asks and the one it relies on (`from` relies on `to`).
 *
 * Trouble moves outward from where the fault starts: each line runs from its end nearer the
 * origin to its end farther from it, counting steps along failing lines in either direction. A
 * fault can hurt what its own service calls as well as whoever calls that service, so this is not
 * always "up the stack".
 *
 * Where that gives no answer (no origin known, the origin is well, the line is not joined to it
 * by failing lines, or both ends are equally far) the usual case stands: trouble leaves the
 * service relied on and reaches the one that uses it.
 */
export function spread(services: Pick<Service, 'id' | 'depends_on'>[], health: Record<string, Health> | undefined, origin: string | null | undefined): Map<string, string> {
  const leaves = new Map<string, string>()
  if (!health) return leaves
  const ill = (id: string) => !!health[id] && health[id].status !== 'ok'
  const hot = services.flatMap((s) => (ill(s.id) ? s.depends_on.filter(ill).map((to) => ({ from: s.id, to })) : []))

  // An origin that is well has no failing lines, so nothing is reached from it.
  const steps = new Map<string, number>()
  if (origin) {
    steps.set(origin, 0)
    const queue = [origin]
    for (let i = 0; i < queue.length; i++) {
      const here = queue[i]
      for (const line of hot) {
        const next = line.from === here ? line.to : line.to === here ? line.from : null
        if (next === null || steps.has(next)) continue
        steps.set(next, steps.get(here)! + 1)
        queue.push(next)
      }
    }
  }

  for (const { from, to } of hot) {
    const a = steps.get(from)
    const b = steps.get(to)
    leaves.set(lineKey(from, to), a !== undefined && b !== undefined && a < b ? from : to)
  }
  return leaves
}
