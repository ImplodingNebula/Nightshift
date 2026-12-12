import type { AgentId, Evidence, Hypothesis, Task } from '../types'
import { AGENTS } from './agents'

export const hhmm = (clock: string) => clock.slice(0, 5)

export function plural(n: number, one: string, many = one + 's') {
  return `${n} ${n === 1 ? one : many}`
}

export const words = (id: string) => id.replaceAll('_', ' ')

/** What an id such as E3 stands for: the finding's claim. */
export function findingTitle(all: Evidence[], id: string): string {
  const e = all.find((x) => x.id === id)
  return e ? `Finding ${id}: ${e.claim}` : `Finding ${id}`
}

/** Theories in the order the panel reads them: the leading one first, the ones ruled out last. */
export function rankTheories(all: Hypothesis[]): Hypothesis[] {
  return [...all].sort((a, b) => Number(a.status === 'rejected') - Number(b.status === 'rejected') || b.confidence - a.confidence)
}

/** What an id such as H1 stands for, for the hover title of a chip that only has room for the id. */
export function theoryTitle(all: Hypothesis[], id: string): string {
  const h = all.find((x) => x.id === id)
  if (!h) return `Theory ${id}`
  const lead = rankTheories(all)[0].id === id
  return `Theory ${id}${h.status === 'rejected' ? ', ruled out' : lead ? ', the leading one' : ''}: ${h.statement}`
}

/** Minutes between two HH:MM:SS clocks, wrapping past midnight. */
export function minutesBetween(from: string, to: string) {
  const secs = (c: string) => {
    const [h = 0, m = 0, s = 0] = c.split(':').map(Number)
    return h * 3600 + m * 60 + s
  }
  let d = secs(to) - secs(from)
  if (d < 0) d += 86400
  return Math.round(d / 60)
}

export function compact(n: number) {
  return n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k` : String(n)
}

const NAMES = new Map<string, string>()

/** Registers the names drawn on the map, so every panel calls a service by the same name. */
export function setNames(services: { id: string; label: string }[]) {
  NAMES.clear()
  for (const s of services) NAMES.set(s.id, s.label)
}

/** The name a person reads for a service id; unknown ids are returned unchanged. */
export const nameOf = (id: string | null | undefined) => (id ? (NAMES.get(id) ?? id) : '')

const has = (v: unknown) => v !== undefined && v !== null && String(v) !== ''

/** A change to the system as a sentence a person can approve. A missing value is never shown as a hole. */
export function describeAction(action: string, service: string | null, params: Record<string, unknown>) {
  const on = service ? nameOf(service) : 'the system'
  const p = (key: string) => String(params[key])
  const all = (...keys: string[]) => keys.every((k) => has(params[k]))
  switch (action) {
    case 'restart':
      return `Restart ${on}`
    case 'rollback':
      return `Roll back ${on} to its previous release`
    case 'scale':
      return all('replicas') ? `Scale ${on} to ${p('replicas')} replicas` : `Change the number of replicas of ${on}`
    case 'set_flag':
      return all('flag', 'value') ? `Set flag ${p('flag')} to ${p('value')} on ${on}` : `Change a feature flag on ${on}`
    case 'set_config':
      return all('key', 'value') ? `Set ${p('key')} to ${p('value')} on ${on}` : `Change a setting on ${on}`
    case 'purge_cache':
      return all('pattern') ? `Purge cache keys matching ${p('pattern')} on ${on}` : `Purge cache keys on ${on}`
    case 'rotate_cert':
      return `Issue a fresh certificate for ${on}`
    case 'failover':
      return `Fail ${on} over to its standby`
    case 'pause_job':
      return all('job') ? `Pause the job ${p('job')} on ${on}` : `Pause a job on ${on}`
    default:
      return `${words(action)} ${on}`
  }
}

/** The raw parameters of a change, as "key = value" pairs. */
export function paramList(params: Record<string, unknown>) {
  return Object.entries(params)
    .filter(([, v]) => has(v))
    .map(([k, v]) => `${k} = ${String(v)}`)
}

/**
 * The tasks a task was told to build on, each with the agent that did it. This is how one agent's
 * work reaches another: through the plan, never directly.
 */
export function builtOn(tasks: Task[], id: string | null): { id: string; owner: AgentId }[] {
  const task = id ? tasks.find((t) => t.id === id) : undefined
  if (!task) return []
  return task.depends_on.flatMap((d) => {
    const dep = tasks.find((t) => t.id === d)
    return dep ? [{ id: dep.id, owner: dep.owner }] : []
  })
}

/**
 * What an agent is doing as it leaves the board with a new task: whose finished work it starts
 * from, as in "using Investigator T1, Librarian T2", or plain "starting" when it builds on nothing.
 */
export function startNote(tasks: Task[], id: string): string {
  const by = new Map<AgentId, string[]>()
  for (const d of builtOn(tasks, id)) by.set(d.owner, [...(by.get(d.owner) ?? []), d.id])
  if (!by.size) return 'starting'
  return `using ${[...by].map(([owner, ids]) => `${AGENTS[owner].name} ${ids.join(' ')}`).join(', ')}`
}
