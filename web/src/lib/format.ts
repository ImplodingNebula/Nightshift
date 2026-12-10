export const hhmm = (clock: string) => clock.slice(0, 5)

export function plural(n: number, one: string, many = one + 's') {
  return `${n} ${n === 1 ? one : many}`
}

export const words = (id: string) => id.replaceAll('_', ' ')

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
