import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { emptyRun, reduce } from '../lib/reduce'
import { originNow } from '../store'
import type { Health, RunEvent, Scenario, SystemInfo } from '../types'
import { lineKey, spread } from './spread'

const bad = { status: 'failing' } as Health
const slow = { status: 'degraded' } as Health
const well = { status: 'ok' } as Health
const svc = (id: string, ...depends_on: string[]) => ({ id, depends_on })

// edge asks api, api asks db and cache, auth asks cache, edge asks auth.
const SHOP = [svc('edge', 'api', 'auth'), svc('api', 'db', 'cache'), svc('auth', 'cache'), svc('db'), svc('cache')]
const all = (h: Health) => Object.fromEntries(SHOP.map((s) => [s.id, h]))
const flow = (health: Record<string, Health> | undefined, origin?: string | null) => Object.fromEntries(spread(SHOP, health, origin))

describe('which way trouble travels along a failing line', () => {
  it('goes up the stack when the fault is at the bottom', () => {
    expect(flow({ ...all(well), db: bad, api: bad, edge: slow }, 'db')).toEqual({ 'api>db': 'db', 'edge>api': 'api' })
  })

  it('goes down a line when the fault hurts what its own service calls', () => {
    // The fault is in api: it overloads db below it and fails edge above it.
    expect(flow({ ...all(well), db: bad, api: bad, edge: slow }, 'api')).toEqual({ 'api>db': 'api', 'edge>api': 'api' })
  })

  it('follows the blast through several services, down and then back up', () => {
    // api breaks the cache it calls; auth relies on that cache; edge relies on both.
    expect(flow(all(bad), 'api')).toEqual({ 'api>db': 'api', 'api>cache': 'api', 'auth>cache': 'cache', 'edge>api': 'api', 'edge>auth': 'edge' })
  })

  it('only counts steps along failing lines', () => {
    // With the cache well, the short way from api to auth is closed: auth is reached through edge.
    expect(flow({ ...all(bad), cache: well }, 'api')).toEqual({ 'api>db': 'api', 'edge>api': 'api', 'edge>auth': 'edge' })
    // With the cache failing, auth is two steps away through it, and its line to edge is level.
    expect(flow(all(bad), 'api')['auth>cache']).toBe('cache')
  })

  it('falls back to "from the service relied on" where the origin gives no answer', () => {
    const health = { ...all(well), db: bad, api: bad, edge: slow }
    const usual = { 'api>db': 'db', 'edge>api': 'api' }
    expect(flow(health, null)).toEqual(usual)
    expect(flow(health, undefined)).toEqual(usual)
    expect(flow(health, 'nowhere')).toEqual(usual)
    // The origin has recovered while others are still unhealthy.
    expect(flow({ ...health, db: well, api: bad, edge: bad }, 'db')).toEqual({ 'edge>api': 'api' })
    // A failing line that nothing joins to the origin.
    expect(flow({ ...all(well), db: bad, api: bad, auth: bad, cache: bad }, 'db')['auth>cache']).toBe('cache')
  })

  it('falls back when both ends are equally far from the origin', () => {
    const ring = [svc('top', 'left', 'right'), svc('left', 'right'), svc('right')]
    const health = { top: bad, left: bad, right: bad }
    expect(Object.fromEntries(spread(ring, health, 'top'))).toEqual({ 'top>left': 'top', 'top>right': 'top', 'left>right': 'right' })
  })

  it('names only lines whose two ends are both unhealthy', () => {
    expect(flow(all(well), 'db')).toEqual({})
    expect(flow({ ...all(well), db: bad }, 'db')).toEqual({})
    expect(flow(undefined, 'db')).toEqual({})
    expect(flow({ db: bad, api: bad }, 'db')).toEqual({ 'api>db': 'db' })
  })
})

describe('in a saved run', () => {
  const system = JSON.parse(readFileSync(new URL('../../../data/system.json', import.meta.url), 'utf8')) as SystemInfo
  const { events } = JSON.parse(readFileSync(new URL('../../../data/runs/featured/eval-no-rollback-1210231247.json', import.meta.url), 'utf8')) as { events: RunEvent[] }
  const ids = new Set(system.services.map((s) => s.id))
  const run = events.slice(0, 120).reduce((state, e) => reduce(state, e, ids), emptyRun())

  it('remembers which incident the run is working', () => {
    expect(run.scenario).toBe('no-rollback')
  })

  it('draws the checkout fault spreading out of Checkout, both ways', () => {
    const leaves = spread(system.services, run.health, 'checkout-api')
    // Checkout overloads Inventory, which it calls: down the line.
    expect(leaves.get(lineKey('checkout-api', 'inventory-api'))).toBe('checkout-api')
    // And fails the Edge gateway, which calls it: up the line.
    expect(leaves.get(lineKey('edge-gateway', 'checkout-api'))).toBe('checkout-api')
  })

  it('takes the origin from the run on screen, and from the preview only when there is no run', () => {
    const scenarios = [{ id: 'no-rollback', root: 'checkout-api' }, { id: 'pool-exhaustion', root: 'payments-api' }] as Scenario[]
    const preview = scenarios[1]
    expect(originNow({ run, preview, scenarios })).toBe('checkout-api')
    expect(originNow({ run: null, preview, scenarios })).toBe('payments-api')
    expect(originNow({ run: null, preview: null, scenarios })).toBeNull()
    expect(originNow({ run: { ...run, scenario: 'unknown' }, preview, scenarios })).toBeNull()
  })
})
