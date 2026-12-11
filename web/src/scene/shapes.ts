// What each service looks like on the floor. Every shape is put together from plain solids in code,
// so there are no model files to load. A shape has dark "body" parts and bright "glow" parts; the
// glow carries the service's health colour. Most shapes have a few parts that move or take turns
// lighting up, each in a way that says what the service does.

import {
  BoxGeometry,
  CylinderGeometry,
  Euler,
  Matrix4,
  OctahedronGeometry,
  Quaternion,
  SphereGeometry,
  TorusGeometry,
  Vector3,
} from 'three'
import type { BufferGeometry, Object3D } from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import type { Service } from '../types'

type P = [number, number, number]

/**
 * Moves a part. `t` is a clock in seconds that slows to a stop as the service gets into trouble,
 * so everything a shape does comes to rest when it fails. For a glowing part the number returned
 * is its brightness (1 when nothing is returned).
 */
type Move = (m: Object3D, t: number) => number | void

export interface Part {
  geo: BufferGeometry
  mat: 'body' | 'glow'
  move?: Move
  /** A glowing part that can fade away to nothing instead of going dark. */
  fade?: boolean
}
export interface Shape {
  parts: Part[]
  /** Height in floor units, used for shading from base to top. */
  h: number
  /** The faint colour of a healthy service of this kind. */
  tint: string
}

function put(geo: BufferGeometry, pos: P, rot: P = [0, 0, 0], scale: P = [1, 1, 1]) {
  const g = geo.index ? geo.toNonIndexed() : geo
  g.applyMatrix4(new Matrix4().compose(new Vector3(...pos), new Quaternion().setFromEuler(new Euler(...rot)), new Vector3(...scale)))
  return g
}
const box = (w: number, h: number, d: number, pos: P, rot?: P) => put(new BoxGeometry(w, h, d), pos, rot)
const cyl = (top: number, bottom: number, h: number, pos: P, sides = 28, rot?: P) => put(new CylinderGeometry(top, bottom, h, sides), pos, rot)
const ring = (r: number, tube: number, pos: P, rot: P = [Math.PI / 2, 0, 0], arc = Math.PI * 2) => put(new TorusGeometry(r, tube, 8, 40, arc), pos, rot)
const ball = (r: number, pos: P) => put(new SphereGeometry(r, 18, 12), pos)
const join = (...parts: BufferGeometry[]) => mergeGeometries(parts, false)!

const body = (...g: BufferGeometry[]): Part => ({ geo: join(...g), mat: 'body' })
const glow = (...g: BufferGeometry[]): Part => ({ geo: join(...g), mat: 'glow' })
const solid = (geo: BufferGeometry, move: Move): Part => ({ geo, mat: 'body', move })
const lit = (geo: BufferGeometry, move: Move): Part => ({ geo, mat: 'glow', move })
const ghost = (geo: BufferGeometry, move: Move): Part => ({ geo, mat: 'glow', move, fade: true })

/** 0 to 1, repeating every `period` seconds; `shift` (0 to 1) makes it start later. */
const loop = (t: number, period: number, shift = 0) => (((t / period - shift) % 1) + 1) % 1
/** 0 outside the window from a to b; inside it, a smooth rise to 1 in the middle and back. */
const hump = (x: number, a: number, b: number) => (x <= a || x >= b ? 0 : Math.sin(((x - a) / (b - a)) * Math.PI) ** 2)
/** 0 before a, 1 after b, smooth in between. */
const ramp = (x: number, a: number, b: number) => {
  const k = Math.min(Math.max((x - a) / (b - a), 0), 1)
  return k * k * (3 - 2 * k)
}

/** Tier colours: everything healthy stays in the cool range, so warm colours always mean trouble. */
export const TIER_TINT = { edge: '#4fd8c8', app: '#6c96ff', data: '#8f84ff', external: '#cdd7ec' } as const

// A gate: traffic enters the system through it. A bar of light checks whatever passes.
const gateway: Shape = {
  h: 1.86,
  tint: TIER_TINT.edge,
  parts: [
    body(box(2.6, 0.1, 1.2, [0, 0.05, 0]), box(0.44, 1.5, 0.9, [-0.95, 0.85, 0]), box(0.44, 1.5, 0.9, [0.95, 0.85, 0]), box(2.34, 0.34, 0.9, [0, 1.69, 0])),
    glow(box(1.46, 0.04, 0.72, [0, 0.12, 0]), box(0.04, 1.26, 0.5, [-0.71, 0.84, 0]), box(0.04, 1.26, 0.5, [0.71, 0.84, 0])),
    lit(box(1.4, 0.05, 0.5, [0, 0, 0]), (m, t) => {
      m.position.y = 0.3 + (0.5 - 0.5 * Math.cos(t * 1.15)) * 1.14
      return 0.9
    }),
  ],
}

// A shopfront: a lit window under an awning, with a row of bulbs that chase along its edge.
const BULBS = 7
const storefront: Shape = {
  h: 1.62,
  tint: '#59c4e6',
  parts: [
    body(box(2.2, 0.14, 1.1, [0, 0.07, 0]), box(2.0, 1.3, 0.16, [0, 0.79, -0.32]), box(2.2, 0.09, 0.86, [0, 1.42, 0.02], [0.32, 0, 0]), box(0.1, 1.2, 0.1, [-0.98, 0.74, 0.36]), box(0.1, 1.2, 0.1, [0.98, 0.74, 0.36])),
    lit(box(1.72, 0.92, 0.03, [0, 0.74, -0.22]), (_, t) => 0.86 + 0.14 * Math.sin(t * 0.9)),
    ...Array.from({ length: BULBS }, (_, i) => lit(box(0.16, 0.07, 0.07, [-0.9 + i * 0.3, 1.29, 0.44]), (_, t) => 0.3 + hump(loop(t, 2.8, i / BULBS), 0, 0.42))),
  ],
}

// A grid of product tiles. Their tops light up one after another, as if being browsed.
const TILE_H = [0.5, 0.82, 0.6, 0.92, 0.56, 0.72]
const TILE_AT: [number, number][] = [[-0.6, -0.34], [0, -0.34], [0.6, -0.34], [0.6, 0.34], [0, 0.34], [-0.6, 0.34]]
const catalog: Shape = {
  h: 1.1,
  tint: '#6c9cff',
  parts: [
    body(box(2.0, 0.14, 1.5, [0, 0.07, 0]), ...TILE_AT.map(([x, z], i) => box(0.46, TILE_H[i], 0.46, [x, 0.14 + TILE_H[i] / 2, z]))),
    ...TILE_AT.map(([x, z], i) => lit(box(0.34, 0.035, 0.34, [x, 0.16 + TILE_H[i], z]), (_, t) => 0.4 + 0.85 * hump(loop(t, 4.8, i / 6), 0, 0.3))),
  ],
}

// A shopping cart with goods in it. Every few seconds another item drops in.
const DROP = 3.8
const checkout: Shape = {
  h: 1.5,
  tint: '#7d8eff',
  parts: [
    body(
      box(1.5, 0.08, 1.2, [0, 0.26, 0]),
      box(1.5, 0.74, 0.07, [0, 0.63, -0.6]),
      box(1.5, 0.74, 0.07, [0, 0.63, 0.6]),
      box(0.07, 0.74, 1.2, [-0.75, 0.63, 0]),
      box(0.07, 0.74, 1.2, [0.75, 0.63, 0]),
      ...([[-0.6, -0.45], [0.6, -0.45], [-0.6, 0.45], [0.6, 0.45]] as [number, number][]).map(([x, z]) => cyl(0.11, 0.11, 0.22, [x, 0.11, z], 12)),
      box(0.07, 0.56, 0.07, [-0.75, 1.24, -0.5]),
      box(0.07, 0.56, 0.07, [-0.75, 1.24, 0.5]),
      box(0.09, 0.09, 1.16, [-0.75, 1.5, 0]),
    ),
    // The goods already in the cart brighten for a moment when the new item lands.
    lit(join(box(0.52, 0.8, 0.5, [-0.24, 0.72, -0.16], [0, 0.3, 0]), box(0.42, 0.98, 0.42, [0.34, 0.8, 0.2], [0, -0.2, 0])), (_, t) => 0.82 + 0.36 * hump(loop(t, DROP), 0.4, 0.8)),
    ghost(box(0.3, 0.3, 0.3, [0, 0, 0]), (m, t) => {
      const ph = loop(t, DROP)
      const fall = ramp(ph, 0.04, 0.46)
      m.position.set(0.1, 2.15 - fall * fall * 1.05, -0.08)
      m.rotation.y = ph * 2.4
      return ramp(ph, 0, 0.12) * (1 - ramp(ph, 0.4, 0.5))
    }),
  ],
}

// Crates stacked on a pallet. Their bands light up in turn, like a stock count.
const CRATES: [P, number][] = [[[-0.48, 0.5, 0], 0], [[0.48, 0.5, 0], 0], [[0, 1.2, 0], 0.32]]
const inventory: Shape = {
  h: 1.56,
  tint: '#66a8f2',
  parts: [
    body(box(2.0, 0.12, 1.3, [0, 0.06, 0]), box(0.82, 0.7, 0.82, [-0.48, 0.47, 0]), box(0.82, 0.7, 0.82, [0.48, 0.47, 0]), box(0.82, 0.7, 0.82, [0, 1.17, 0], [0, 0.32, 0])),
    ...CRATES.map(([at, turn], i) => lit(box(0.85, 0.07, 0.85, at, [0, turn, 0]), (_, t) => 0.5 + 0.75 * hump(loop(t, 3.9, i / 3), 0, 0.45))),
  ],
}

// A padlock with a lit keyhole. Now and then it opens for someone: the shackle lifts until its
// short leg is clear of the body, swings aside on its long leg, then swings back and clicks shut.
const UNLOCK = 5.6
const LEG = 0.4 // half the distance between the shackle's two legs
// The shackle is built around its long leg, so turning it turns it on that leg.
const SHACKLE = join(
  cyl(0.1, 0.1, 0.84, [0, 0.9, 0], 16),
  cyl(0.1, 0.1, 0.52, [LEG * 2, 1.06, 0], 16),
  put(new TorusGeometry(LEG, 0.1, 14, 36, Math.PI), [LEG, 1.32, 0]),
)
const signin: Shape = {
  h: 1.82,
  tint: '#8f88ff',
  parts: [
    body(box(1.46, 0.94, 0.66, [0, 0.47, 0]), box(1.52, 0.1, 0.72, [0, 0.9, 0])),
    solid(SHACKLE, (m, t) => {
      const ph = loop(t, UNLOCK)
      const lift = ramp(ph, 0.03, 0.11) - ramp(ph, 0.4, 0.47)
      const swing = ramp(ph, 0.1, 0.2) - ramp(ph, 0.31, 0.41)
      m.position.set(-LEG, 0.27 * lift, 0)
      // Towards the viewer's side of the floor, so the open leg is in plain sight.
      m.rotation.y = -0.95 * swing
    }),
    glow(box(1.5, 0.05, 0.7, [0, 0.1, 0])),
    lit(join(cyl(0.15, 0.15, 0.06, [0, 0.58, 0.34], 20, [Math.PI / 2, 0, 0]), box(0.1, 0.3, 0.05, [0, 0.38, 0.34])), (_, t) => 0.7 + 0.65 * hump(loop(t, UNLOCK), 0, 0.45)),
  ],
}

// A magnifying glass standing on a base, turning slowly from side to side as it looks.
const look: Move = (m, t) => {
  m.rotation.y = 0.55 * Math.sin(t * 0.62)
}
const search: Shape = {
  h: 1.62,
  tint: '#62bcf2',
  parts: [
    body(cyl(0.74, 0.86, 0.2, [0, 0.1, 0], 28)),
    solid(join(ring(0.56, 0.1, [-0.14, 1.04, 0], [-0.5, 0, 0]), cyl(0.085, 0.085, 0.86, [0.5, 0.42, 0.16], 12, [0, 0, 0.82])), look),
    lit(cyl(0.47, 0.47, 0.03, [-0.14, 1.04, 0], 28, [Math.PI / 2 - 0.5, 0, 0]), (m, t) => {
      look(m, t)
      return 0.84 + 0.2 * Math.sin(t * 2.1)
    }),
  ],
}

// A card reader. The card dips into it and the screen answers.
const PAY = 4.4
const dip: Move = (m, t) => {
  m.position.y = -0.27 * hump(loop(t, PAY), 0.08, 0.6)
}
const payments: Shape = {
  h: 1.42,
  tint: '#9b8eff',
  parts: [
    body(box(1.34, 0.5, 1.5, [0, 0.25, 0]), box(1.24, 0.16, 1.16, [0, 0.6, 0.16], [0.26, 0, 0])),
    solid(box(0.92, 0.66, 0.06, [0, 1.06, -0.52]), dip),
    lit(join(box(0.92, 0.12, 0.075, [0, 1.2, -0.52]), box(0.22, 0.18, 0.075, [-0.22, 0.96, -0.52])), dip),
    lit(box(0.84, 0.02, 0.46, [0, 0.74, -0.02], [0.26, 0, 0]), (_, t) => 0.5 + 0.8 * hump(loop(t, PAY), 0.3, 0.82)),
  ],
}

// A beacon. Rings leave it, widen and fade, one after another.
const PING = 2.7
const notify: Shape = {
  h: 1.86,
  tint: '#72b2ff',
  parts: [
    body(cyl(0.54, 0.7, 0.24, [0, 0.12, 0], 24), cyl(0.06, 0.17, 1.32, [0, 0.9, 0], 12)),
    lit(ball(0.17, [0, 1.66, 0]), (_, t) => 0.85 + 0.4 * hump(loop(t, PING / 3), 0, 0.5)),
    ...[0, 1, 2].map((i) =>
      ghost(ring(0.5, 0.03, [0, 0, 0]), (m, t) => {
        const ph = loop(t, PING, i / 3)
        const s = 0.4 + 1.5 * ph
        m.position.y = 1.66
        m.scale.set(s, 1, s)
        return ramp(ph, 0, 0.14) * (1 - ph) ** 1.5 * 1.25
      }),
    ),
  ],
}

// A fast store: a lit core between two plates, with keys circling it.
const cache: Shape = {
  h: 1.08,
  tint: '#9d8eff',
  parts: [
    body(cyl(0.92, 0.98, 0.22, [0, 0.11, 0], 6), cyl(0.8, 0.8, 0.18, [0, 0.97, 0], 6)),
    lit(cyl(0.34, 0.34, 0.66, [0, 0.55, 0], 6), (_, t) => 0.82 + 0.24 * Math.sin(t * 2.3)),
    lit(join(...Array.from({ length: 6 }, (_, i) => box(0.15, 0.3, 0.15, [Math.cos((i * Math.PI) / 3) * 0.64, 0.55, Math.sin((i * Math.PI) / 3) * 0.64]))), (m, t) => {
      m.rotation.y = t * 1.3
    }),
  ],
}

// Bars in sorted order: an index. Every few seconds a lookup runs along them, low to high.
const BAR_H = [0.36, 0.58, 0.8, 1.02, 1.24]
const lookup = (t: number, i: number) => hump(loop(t, 5.6, i * 0.06), 0, 0.2)
const index: Shape = {
  h: 1.48,
  tint: '#8a9cff',
  parts: [
    body(box(2.1, 0.16, 1.1, [0, 0.08, 0])),
    ...BAR_H.map((h, i) =>
      solid(box(0.3, h, 0.8, [-0.76 + i * 0.38, h / 2, 0]), (m, t) => {
        m.position.y = 0.16
        m.scale.y = 1 + 0.2 * lookup(t, i)
      }),
    ),
    ...BAR_H.map((h, i) =>
      lit(box(0.22, 0.035, 0.66, [-0.76 + i * 0.38, 0, 0]), (m, t) => {
        const k = lookup(t, i)
        m.position.y = 0.18 + h * (1 + 0.2 * k)
        return 0.5 + 0.95 * k
      }),
    ),
  ],
}

// Stacked disks: a database. A write passes down through them: each disk in turn lifts a little
// and swells, and the light under it flares.
const WRITE = 3.6
const DISKS = [1.07, 0.62, 0.17] // where each disk rests, top first
const wrote = (t: number, i: number) => hump(loop(t, WRITE, i * 0.12), 0, 0.32)
const database: Shape = {
  h: 1.3,
  tint: '#8088ff',
  parts: [
    ...DISKS.map((y, i) =>
      solid(cyl(0.96, 0.96, 0.34, [0, 0, 0]), (m, t) => {
        const k = wrote(t, i)
        m.position.y = y + 0.06 * k
        m.scale.set(1 + 0.04 * k, 1, 1 + 0.04 * k)
      }),
    ),
    // The ring on the top disk rides up with it.
    lit(ring(0.62, 0.03, [0, 0, 0]), (m, t) => {
      const k = wrote(t, 0)
      m.position.y = 1.25 + 0.06 * k
      return 0.5 + 0.85 * k
    }),
    // The light between two disks shows as the upper one lifts.
    lit(cyl(0.82, 0.82, 0.13, [0, 0.845, 0]), (_, t) => 0.45 + 0.9 * Math.max(wrote(t, 0) * 0.6, wrote(t, 1))),
    lit(cyl(0.82, 0.82, 0.13, [0, 0.395, 0]), (_, t) => 0.45 + 0.9 * Math.max(wrote(t, 1) * 0.6, wrote(t, 2))),
  ],
}

// A conveyor carrying messages. Each one comes up at one end, rides across and sinks away at the
// other. They stop moving when the queue is in trouble.
const BELT = 2.5
const MESSAGES = 5
const queue: Shape = {
  h: 0.9,
  tint: '#a594ff',
  parts: [
    body(box(2.5, 0.2, 0.9, [0, 0.32, 0]), cyl(0.3, 0.3, 0.9, [-1.25, 0.3, 0], 16, [Math.PI / 2, 0, 0]), cyl(0.3, 0.3, 0.9, [1.25, 0.3, 0], 16, [Math.PI / 2, 0, 0]), box(0.12, 0.22, 0.7, [-0.8, 0.11, 0]), box(0.12, 0.22, 0.7, [0.8, 0.11, 0])),
    ...Array.from({ length: MESSAGES }, (_, i) =>
      ghost(box(0.34, 0.34, 0.5, [0, 0.17, 0]), (m, t) => {
        const ph = loop(t, BELT / 0.4, i / MESSAGES)
        const shown = ramp(ph, 0, 0.16) * (1 - ramp(ph, 0.84, 1))
        m.position.set((ph - 0.5) * BELT, 0.43 - (1 - shown) * 0.12, 0)
        m.scale.setScalar(0.72 + 0.28 * shown)
        return shown
      }),
    ),
  ],
}

// Someone else's system: a crystal hovering above its own pad, not standing on our floor.
const provider: Shape = {
  h: 2.2,
  tint: TIER_TINT.external,
  parts: [
    body(cyl(0.78, 0.9, 0.1, [0, 0.05, 0], 6)),
    lit(ring(0.66, 0.035, [0, 0.13, 0]), (_, t) => 0.65 + 0.5 * hump(loop(t, 3.2), 0, 0.7)),
    solid(put(new OctahedronGeometry(0.7, 0), [0, 1.36, 0], [0, 0, 0], [1, 1.3, 1]), (m, t) => {
      m.position.y = Math.sin(t * 0.9) * 0.13
      m.rotation.y = t * 0.32
    }),
  ],
}

// Anything the map does not know: a plain unit.
const unit: Shape = {
  h: 1.14,
  tint: TIER_TINT.app,
  parts: [body(box(1.5, 1.1, 1.5, [0, 0.55, 0])), glow(box(1.54, 0.06, 1.54, [0, 0.4, 0]))],
}

const BY_ID: Record<string, Shape> = {
  'edge-gateway': gateway,
  'storefront-web': storefront,
  'catalog-api': catalog,
  'checkout-api': checkout,
  'inventory-api': inventory,
  'auth-api': signin,
  'search-api': search,
  'payments-api': payments,
  'notify-worker': notify,
  'session-cache': cache,
  'search-index': index,
  'orders-db': database,
  'event-queue': queue,
  cardbridge: provider,
}
const BY_KIND: Record<string, Shape> = {
  gateway,
  web: storefront,
  worker: notify,
  postgres: database,
  opensearch: index,
  redis: cache,
  kafka: queue,
  provider,
}

export function shapeOf(service: Service): Shape {
  return BY_ID[service.id] ?? BY_KIND[service.kind] ?? unit
}
