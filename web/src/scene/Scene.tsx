// The night floor: services as blocks, dependencies as lines, and one light per agent.
// Loaded lazily so the panels paint first.

import { CameraControls, CameraControlsImpl, Html, Line } from '@react-three/drei'
import { Canvas, useFrame, useThree } from '@react-three/fiber'
import type { ThreeEvent } from '@react-three/fiber'
import { Bloom, EffectComposer } from '@react-three/postprocessing'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import {
  AdditiveBlending,
  Box3,
  BoxGeometry,
  Color,
  CylinderGeometry,
  DoubleSide,
  MathUtils,
  MeshBasicMaterial,
  PerspectiveCamera,
  PlaneGeometry,
  Quaternion,
  ShaderMaterial,
  TorusGeometry,
  Vector2,
  Vector3,
  Vector4,
} from 'three'
import type { Camera, Group, Mesh, Object3D } from 'three'
import { AGENTS, HEALTH_COLOR } from '../lib/agents'
import { healthNow, originNow, useStore } from '../store'
import { AGENT_IDS } from '../types'
import { SceneWait } from '../ui/bits'
import type { AgentId, Service, Task } from '../types'
import type { Worker } from './board'
import { SEAT, SEAT_REACH, SEAT_SIZE, aim, landed, noCarry } from './board'
import { drawable, frame, outline } from './fit'
import { hoverTracker } from './hover'
import { BEAM_FRAG, BEAM_VERT, BODY_FRAG, FLOOR_FRAG, FLOOR_VERT, GLOW_FRAG, NODE_VERT, PLAIN_VERT, POOL_FRAG, RING_FRAG, SCAN_FRAG, TRIP_FRAG } from './glsl'
import { CREW_Z, DESK, LAMP_HEIGHT, LEAN, LIB, TIER_LABEL, TIER_X, TIER_Z, place, settle, smooth, spot } from './layout'
import { TIER_TINT, shapeOf } from './shapes'
import type { Shape } from './shapes'
import { lineKey, spread } from './spread'
import { CAMERA_USED, crawl, frameStep, standAt, sway, viewBus } from './view'
import './scene.css'

/** The sky. The floor dissolves into exactly this colour. */
const SKY = '#04060b'
/** The middle of the map: what the camera turns about when nothing else is in focus. */
const CENTRE = new Vector3(-1.5, 0, -3)

const STILL = typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches

/** Shared per-frame values, kept outside React so nothing re-renders at 60 fps. */
const live = {
  time: 0,
  /** Where each agent's light currently lands, and how bright it is. */
  beam: Object.fromEntries(AGENT_IDS.map((id) => [id, { at: new Vector3(), power: 0 }])) as Record<AgentId, { at: Vector3; power: number }>,
  /** 1 normally; eases down while a decision is waiting so the lit service stands out. */
  dim: { x: 1, v: 0 },
  /** The direction along the floor that points towards the viewer: names sit on that side of things. */
  front: new Vector3(0, 0, 1),
  /** How much of each side of the window the panels cover, in pixels. */
  inset: { l: 0, r: 0, t: 0, b: 0 },
  /**
   * While the pointer rests on a service: that service and everything wired straight to it. The
   * rest of the map steps back so those connections can be read. Empty when nothing is singled out.
   */
  focus: { id: null as string | null, near: new Set<string>() },
  /** 1 at the moment a report reaches the incident board, fading out after. */
  report: 0,
  /** How brightly each worker's seat at the board is lit: 0 while that agent is out on the floor. */
  seat: { investigator: 0, librarian: 0, operator: 0, skeptic: 0 } as Record<Worker, number>,
}
/** True when this service should step back because another one is singled out. */
const aside = (id: string) => live.focus.near.size > 0 && !live.focus.near.has(id)

/** The colour of the crew's own row: neutral, so it belongs to no tier of the system. */
const CREW_TINT = '#c2cbe0'

const AGENT_COLORS = Object.fromEntries(AGENT_IDS.map((id) => [id, new Color(AGENTS[id].color)])) as Record<AgentId, Color>

/** Every HTML label is drawn into one overlay; a stable target keeps labels from being re-created. */
const labels = { current: null as HTMLDivElement | null }
const PORTAL = labels as unknown as React.RefObject<HTMLElement>

/** Moves a value to its target at once when motion is reduced, with a spring otherwise. */
function go(s: { x: number; v: number }, target: number, time: number, dt: number) {
  if (STILL) {
    s.x = target
    s.v = 0
    return target
  }
  return settle(s, target, time, Math.min(dt, 0.2))
}

// ---- floor -------------------------------------------------------------------------------------

function Floor({ services, pos }: { services: Service[]; pos: Map<string, Vector3> }) {
  const mat = useMemo(
    () =>
      new ShaderMaterial({
        vertexShader: FLOOR_VERT,
        fragmentShader: FLOOR_FRAG,
        uniforms: {
          uSpot: { value: Array.from({ length: 24 }, () => new Vector3()) },
          uSpotColor: { value: Array.from({ length: 24 }, () => new Vector4()) },
          uRow: { value: [TIER_TINT.edge, TIER_TINT.app, TIER_TINT.data, TIER_TINT.external].map((c) => new Color(c)) },
          uCrew: { value: new Color(CREW_TINT) },
          uBg: { value: new Color(SKY) },
          uCentre: { value: new Vector2(CENTRE.x, CENTRE.z) },
          uDim: { value: 1 },
          uTime: { value: 0 },
        },
      }),
    [],
  )
  const tints = useMemo(() => new Map(services.map((s) => [s.id, new Color(shapeOf(s).tint)])), [services])
  const hot = useMemo(() => ({ degraded: new Color(HEALTH_COLOR.degraded), failing: new Color(HEALTH_COLOR.failing) }), [])
  const heat = useRef(new Map<string, { x: number; v: number }>())
  useFrame((_, dt) => {
    const { run } = useStore.getState()
    const spots = mat.uniforms.uSpot.value as Vector3[]
    const colors = mat.uniforms.uSpotColor.value as Vector4[]
    let i = 0
    for (const id of AGENT_IDS) {
      const b = live.beam[id]
      const c = AGENT_COLORS[id]
      spots[i].set(b.at.x, b.at.z, b.power * 1.15)
      colors[i].set(c.r, c.g, c.b, 0)
      i++
    }
    const sick = healthNow(useStore.getState())
    for (const [id, p] of pos) {
      if (i >= 24) break
      const status = sick?.[id]?.status ?? 'ok'
      const seen = run ? !!run.seen[id] : true
      let h = heat.current.get(id)
      if (!h) heat.current.set(id, (h = { x: 0, v: 0 }))
      const trouble = go(h, status === 'failing' ? 1 : status === 'degraded' ? 0.5 : 0, 0.6, dt)
      const c = status === 'ok' ? tints.get(id)! : hot[status]
      let back = heat.current.get(`${id} back`)
      if (!back) heat.current.set(`${id} back`, (back = { x: 1, v: 0 }))
      const share = go(back, aside(id) ? 0.4 : 1, 0.3, dt)
      spots[i].set(p.x, p.z, Math.max((seen ? (run ? 0.5 : 0.36) : 0) * share, trouble * 0.9))
      colors[i].set(c.r, c.g, c.b, trouble)
      i++
    }
    for (; i < 24; i++) spots[i].set(0, 0, 0)
    mat.uniforms.uDim.value = live.dim.x
    mat.uniforms.uTime.value = live.time
  })
  return (
    // Much larger than anything the camera can reach: the shader fades it into the sky long before
    // its edge, so the floor reads as endless.
    <mesh rotation-x={-Math.PI / 2} position={[CENTRE.x, -0.02, CENTRE.z]} material={mat}>
      <planeGeometry args={[900, 900]} />
    </mesh>
  )
}

// ---- services ----------------------------------------------------------------------------------

const RING_GEO = new PlaneGeometry(1, 1)

/** The pair of materials every object on the floor is made of, sharing one set of values. */
function useMats(tint: string, height: number) {
  const mats = useMemo(() => {
    const u = {
      uBase: { value: new Color(tint) },
      uGlow: { value: new Color(tint) },
      uTint: { value: new Color(0, 0, 0) },
      uGain: { value: 1 },
      uHeat: { value: 0 },
      uSeen: { value: 1 },
      uLevel: { value: 1 },
      uHeight: { value: height },
      uTime: { value: 0 },
    }
    return {
      u,
      body: new ShaderMaterial({ vertexShader: NODE_VERT, fragmentShader: BODY_FRAG, uniforms: u }),
      glow: new ShaderMaterial({ vertexShader: NODE_VERT, fragmentShader: GLOW_FRAG, uniforms: u }),
    }
  }, [tint, height])
  useEffect(
    () => () => {
      mats.body.dispose()
      mats.glow.dispose()
    },
    [mats],
  )
  return mats
}

/** Keeps a label on the viewer's side of the thing it names, whichever way the floor is turned. */
function Front({ r, children }: { r: number; children: ReactNode }) {
  const ref = useRef<Group>(null)
  useFrame(() => ref.current?.position.set(live.front.x * r, 0, live.front.z * r))
  return (
    <group ref={ref} position={[0, 0, r]}>
      {children}
    </group>
  )
}

/** An unseen box around each thing on the floor: the pointer lands on it, not on the gaps in the shape. */
const HIT = new BoxGeometry(1, 1, 1)
const HIT_MAT = new MeshBasicMaterial({ colorWrite: false, depthWrite: false })
/** The shell the scan rings climb. */
const SHELL = new CylinderGeometry(1, 1, 1, 44, 1, true).translate(0, 0.5, 0)

/** The size of the box that just holds a shape: width, height and depth. */
function boxOf(shape: Shape): [number, number, number] {
  const all = new Box3()
  for (const part of shape.parts) {
    part.geo.computeBoundingBox()
    all.union(part.geo.boundingBox!)
  }
  const pad = 0.16
  return [Math.max(Math.abs(all.min.x), all.max.x, 0.7) * 2 + pad * 2, Math.max(shape.h, all.max.y) + pad, Math.max(Math.abs(all.min.z), all.max.z, 0.5) * 2 + pad * 2]
}

// What the pointer is on, and the card that follows it after a short rest.
const pointer = hoverTracker(
  () => useStore.getState().hover,
  (id) => useStore.getState().setHover(id),
)
/**
 * Pointer handlers for a hit box. Moving over the box counts as arriving on it too, so a card
 * comes back after a drag ends or after anything else has put it away.
 */
function hit(id: string) {
  const arrive = (e: ThreeEvent<PointerEvent>) => {
    e.stopPropagation()
    // Not while the map is being dragged.
    if (e.nativeEvent.buttons === 0) pointer.arrive(id)
  }
  return { onPointerOver: arrive, onPointerMove: arrive, onPointerOut: () => pointer.leave(id) }
}

function ServiceNode({ service, at }: { service: Service; at: Vector3 }) {
  const shape = useMemo(() => shapeOf(service), [service])
  const mats = useMats(shape.tint, shape.h)
  const ring = useRef<Mesh>(null)
  const meshes = useRef<(Mesh | null)[]>([])
  const own = useMemo(() => new Color(shape.tint), [shape])
  const target = useMemo(() => new Color(shape.tint), [shape])
  const tintTarget = useMemo(() => new Color(0, 0, 0), [])
  // A glowing part that moves or takes its turn has its own brightness; everything else about it
  // is shared with the rest of the shape.
  const partMats = useMemo(
    () =>
      shape.parts.map((part) =>
        part.mat === 'glow' && (part.move || part.fade)
          ? new ShaderMaterial({
              vertexShader: NODE_VERT,
              fragmentShader: GLOW_FRAG,
              uniforms: { ...mats.u, uLevel: { value: 1 } },
              ...(part.fade ? { transparent: true, depthWrite: false, blending: AdditiveBlending } : {}),
            })
          : null,
      ),
    [shape, mats],
  )
  useEffect(() => () => partMats.forEach((m) => m?.dispose()), [partMats])
  const ringMat = useMemo(
    () =>
      new ShaderMaterial({
        vertexShader: PLAIN_VERT,
        fragmentShader: RING_FRAG,
        transparent: true,
        depthWrite: false,
        blending: AdditiveBlending,
        uniforms: { uColor: { value: new Color(HEALTH_COLOR.failing) }, uPhase: { value: 0 }, uPower: { value: 0 } },
      }),
    [],
  )
  const scan = useRef<Mesh>(null)
  const scanMat = useMemo(
    () =>
      new ShaderMaterial({
        vertexShader: PLAIN_VERT,
        fragmentShader: SCAN_FRAG,
        transparent: true,
        depthWrite: false,
        side: DoubleSide,
        blending: AdditiveBlending,
        uniforms: { uColor: { value: new Color('#ffffff') }, uPower: { value: 0 }, uTime: { value: 0 } },
      }),
    [],
  )
  useEffect(() => () => scanMat.dispose(), [scanMat])
  const state = useRef({ alarm: { x: 0, v: 0 }, gain: { x: 1, v: 0 }, seen: { x: 1, v: 0 }, busy: { x: 0, v: 0 }, phase: Math.random(), turn: STILL ? 0 : Math.random() * 12, posed: false })

  useFrame((_, dt) => {
    const { run, hover } = useStore.getState()
    const u = mats.u
    const health = healthNow(useStore.getState())?.[service.id]
    const status = health?.status ?? 'ok'
    const seen = run ? !!run.seen[service.id] : true
    target.set(status === 'ok' ? own : HEALTH_COLOR[status])
    u.uGlow.value.lerp(target, 1 - Math.exp(-4 * dt))

    // The colour of whichever agent light is on this service. An unhealthy service keeps its health
    // colour: the agent's colour stays on the floor around it.
    tintTarget.setRGB(0, 0, 0)
    let lit = 0
    let most = 0
    for (const id of AGENT_IDS) {
      const b = live.beam[id]
      if (b.power > 0.02 && b.at.distanceToSquared(at) < 1.2) {
        lit += b.power
        if (b.power > most) {
          most = b.power
          ;(scanMat.uniforms.uColor.value as Color).copy(AGENT_COLORS[id])
        }
        const share = b.power * (status === 'ok' ? 0.34 : 0.08)
        tintTarget.r += AGENT_COLORS[id].r * share
        tintTarget.g += AGENT_COLORS[id].g * share
        tintTarget.b += AGENT_COLORS[id].b * share
      }
    }
    u.uTint.value.lerp(tintTarget, 1 - Math.exp(-5 * dt))

    const s = state.current
    const focusGain = status !== 'ok' || lit > 0.1 ? 1 : live.dim.x
    // A healthy service steps back while another one is singled out; trouble never does.
    const back = status === 'ok' && aside(service.id) ? 0.3 : 1
    u.uGain.value = go(s.gain, (hover === service.id ? 1.4 : 1) * focusGain * back, 0.3, dt)
    u.uSeen.value = go(s.seen, seen || status !== 'ok' ? 1 : 0, 0.7, dt)
    u.uTime.value = live.time

    const alarm = go(s.alarm, status === 'failing' ? 1 : status === 'degraded' ? 0.45 : 0, 0.5, dt)
    u.uHeat.value = alarm
    // An agent working here: the shape goes about its business faster and rings climb it. While a
    // decision is waiting every light is turned this way, which is not the same as being worked on.
    const gated = run?.approvals.some((a) => a.status === 'pending') ?? false
    const busy = go(s.busy, gated ? 0 : Math.min(lit, 1), 0.5, dt)
    if (!STILL) {
      s.phase = (s.phase + dt / (status === 'failing' ? 2.2 : 3.4)) % 1
      // Whatever a shape does, it slows down and stops as the service gets into trouble.
      s.turn += dt * (1 - Math.min(alarm, 1) * 0.95) * (1 + busy * 1.7)
    }
    scanMat.uniforms.uPower.value = busy * 0.5
    scanMat.uniforms.uTime.value = live.time
    if (scan.current) scan.current.visible = busy > 0.02
    // With motion reduced the parts are put in their resting places once and left there.
    if (!STILL || !s.posed) {
      s.posed = true
      shape.parts.forEach((part, i) => {
        const m = meshes.current[i]
        if (!m || !part.move) return
        const level = part.move(m, s.turn)
        const mine = partMats[i]
        if (mine) mine.uniforms.uLevel.value = level ?? 1
      })
    }
    ringMat.uniforms.uPhase.value = STILL ? 0.55 : s.phase
    ringMat.uniforms.uPower.value = alarm * (STILL ? 0.7 : 1)
    ;(ringMat.uniforms.uColor.value as Color).set(status === 'degraded' ? HEALTH_COLOR.degraded : HEALTH_COLOR.failing)
    if (ring.current) ring.current.visible = alarm > 0.02
  })

  const reach = shape.h + 0.3
  const size = useMemo(() => boxOf(shape), [shape])
  const handlers = useMemo(() => hit(service.id), [service.id])
  return (
    <group position={at}>
      {shape.parts.map((part, i) => (
        <mesh key={i} ref={(m) => void (meshes.current[i] = m)} geometry={part.geo} material={partMats[i] ?? mats[part.mat]} />
      ))}
      <mesh geometry={HIT} material={HIT_MAT} position-y={size[1] / 2} scale={size} {...handlers} />
      <mesh ref={ring} geometry={RING_GEO} material={ringMat} rotation-x={-Math.PI / 2} position-y={0.03} scale={5.6} />
      <mesh ref={scan} geometry={SHELL} material={scanMat} position-y={0.04} scale={[1.42, reach + 0.1, 1.42]} visible={false} renderOrder={3} />
      <Front r={1.95}>
        <ServiceLabel service={service} />
      </Front>
    </group>
  )
}

function ServiceLabel({ service }: { service: Service }) {
  const health = useStore((s) => healthNow(s)?.[service.id])
  // On the first screen, the service where the previewed incident starts.
  const origin = useStore((s) => !s.run && s.preview?.root === service.id)
  const seen = useStore((s) => (s.run ? !!s.run.seen[service.id] : true))
  const hover = useStore((s) => s.hover === service.id)
  // Another service is singled out and this one is not wired to it.
  const far = useStore((s) => {
    const other = s.hover ? s.system?.services.find((x) => x.id === s.hover) : undefined
    return !!other && other.id !== service.id && !other.depends_on.includes(service.id) && !service.depends_on.includes(other.id)
  })
  const tasks = useStore((s) => s.run?.tasks)
  const here = useMemo(() => (tasks ?? []).filter((t) => t.service === service.id && t.status !== 'cancelled'), [tasks, service.id])
  // A change that has just landed here is named for a few seconds, next to the ring it sets off.
  const landed = useStore((s) => (s.run?.lastAction?.service === service.id ? s.run.lastAction : null))
  const [fresh, setFresh] = useState(0)
  useEffect(() => {
    if (!landed) return
    setFresh(landed.seq)
    const timer = window.setTimeout(() => setFresh(0), 5200)
    return () => window.clearTimeout(timer)
  }, [landed])
  const status = health?.status ?? 'ok'
  return (
    <Html portal={PORTAL} center zIndexRange={[20, 0]} className="svc-wrap">
      <div className={`svc ${status} ${seen ? 'seen' : 'unseen'} ${hover ? 'hover' : ''} ${far && status === 'ok' ? 'far' : ''}`}>
        <span className="name">{service.label}</span>
        {origin && <span className="origin">the fault starts here</span>}
        {status !== 'ok' && health && (
          <span className="vital">{health.error_rate >= 1 ? `${health.error_rate.toFixed(0)}% errors` : `${Math.round(health.latency_p95)} ms`}</span>
        )}
        {landed && fresh === landed.seq && <span className={`landed ${landed.accepted ? '' : 'no'}`}>{landed.accepted ? 'change applied' : 'change refused'}</span>}
        {here.length > 0 && (
          <div className="flags">
            {here.slice(-5).map((t) => (
              <Flag key={t.id} task={t} />
            ))}
          </div>
        )}
      </div>
    </Html>
  )
}

const probe2 = new Vector3()
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))

/** Things drawn over the map that a card must not slide under: the crew list, the key, the view buttons. */
const COVERS = '.sheet.legend, .key, .brief, .viewctl-btns, .toast'
/**
 * The line from a service to its card first runs out at an angle, then straight into the card. Two
 * lengths, each given as the angled part and the straight part: the short one is used wherever it
 * will do, the long one lets a card step over the neighbours of a service in the thick of the map.
 */
const LEADS = [
  [30, 26],
  [70, 34],
]
/**
 * Every place a card may stand, in no particular order: beside the service (the line ends level,
 * in the card's side) or above or below it (the line ends upright, in the card's top or bottom),
 * on either hand, near or far.
 */
const SPOTS = LEADS.flatMap((_, far) => [true, false].flatMap((beside) => [1, -1].flatMap((sx) => [1, -1].map((sy) => ({ far, beside, sx, sy })))))
type Rect = { x0: number; y0: number; x1: number; y1: number; weight: number }

/**
 * What a service is, how it is doing and what it is wired to, shown while the pointer rests on it
 * or on a task about it. The card stands off to one side of the service, on the side that faces
 * away from the middle of the map, so cards open outwards and leave the map itself clear. It never
 * goes under a panel, and an angled line ties it to the service.
 */
function HoverCard({ pos }: { pos: Map<string, Vector3> }) {
  const id = useStore((s) => s.hover)
  const system = useStore((s) => s.system)
  const kb = useStore((s) => s.kb.length)
  const opened = useStore((s) => (s.run ? Object.keys(s.run.docs).length : -1))
  const health = useStore((s) => (s.hover ? healthNow(s)?.[s.hover] : undefined))
  const unseen = useStore((s) => !!s.run && !!s.hover && !s.run.seen[s.hover])
  const card = useRef<HTMLDivElement>(null)
  const lead = useRef<SVGSVGElement>(null)
  const service = id ? system?.services.find((x) => x.id === id) : undefined
  const crew = id === 'lib' || id === 'desk'
  const at = id === 'lib' ? LIB : id === 'desk' ? DESK : id ? pos.get(id) : undefined
  const mid = service ? shapeOf(service).h * 0.55 : 0.7

  const place = useMemo(() => {
    // Which place the card took last time, and for which service: it stays there unless another
    // place is clearly better, so a card does not hop about as the floor sways.
    const kept = { id: '', spot: -1 }
    const covers = { at: -1, boxes: [] as DOMRect[] }
    const taken: Rect[] = []
    return (el: Object3D, camera: Camera, size: { width: number; height: number }) => {
      const onScreen = (px: number, py: number, pz: number): [number, number] => {
        probe2.set(px, py, pz).project(camera)
        return [(probe2.x * 0.5 + 0.5) * size.width, (-probe2.y * 0.5 + 0.5) * size.height]
      }
      probe2.setFromMatrixPosition(el.matrixWorld)
      const [x, y] = onScreen(probe2.x, probe2.y, probe2.z)
      const [cx, cy] = onScreen(CENTRE.x, CENTRE.y, CENTRE.z)
      const c = card.current
      const w = c?.offsetWidth ?? 280
      const h = c?.offsetHeight ?? 190
      const now = performance.now()
      if (now - covers.at > 400) {
        covers.at = now
        covers.boxes = Array.from(document.querySelectorAll(COVERS), (e) => e.getBoundingClientRect()).filter((r) => r.width > 0)
      }
      const { l, r, t, b } = live.inset
      const x0 = l + 10
      const x1 = Math.max(x0, size.width - r - 10 - w)
      const y0 = t + 10
      const y1 = Math.max(y0, size.height - b - 10 - h)

      // Everything else standing on the floor, as boxes on screen: each shape, and the name in
      // front of it. A card should cover as little of them as it can, and least of all the
      // services wired to the one it describes, which are lit up at the same moment.
      taken.length = 0
      const note = (id: string, p: Vector3, half: number, top: number, name: number) => {
        const mine = id === live.focus.id
        const near = live.focus.near.has(id)
        if (!mine) {
          const [ax, ay] = onScreen(p.x - half, 0, p.z)
          const [bx, by] = onScreen(p.x + half, 0, p.z)
          const [, ty] = onScreen(p.x, top, p.z)
          taken.push({ x0: Math.min(ax, bx), x1: Math.max(ax, bx), y0: ty, y1: Math.max(ay, by) + 4, weight: near ? 420 : 80 })
        }
        const [nx, ny] = onScreen(p.x + live.front.x * name, 0, p.z + live.front.z * name)
        taken.push({ x0: nx - 52, x1: nx + 52, y0: ny - 12, y1: ny + 14, weight: mine ? 70 : near ? 260 : 45 })
      }
      for (const [other, p] of pos) note(other, p, 1.15, 1.6, 1.95)
      note('lib', LIB, 2.1, 1.5, 2.3)
      note('desk', DESK, 1.6, 0.6, 2.1)

      const key = `${el.id}`
      if (kept.id !== key) {
        kept.id = key
        kept.spot = -1
      }
      const outX = x >= cx ? 1 : -1
      const outY = y >= cy ? 1 : -1
      let best = { cost: Infinity, spot: 0, left: 0, top: 0 }
      SPOTS.forEach(({ far, beside, sx, sy }, spot) => {
        const [slant, straight] = LEADS[far]
        // Beside: the line meets the card near its top when the card hangs below the service and
        // near its bottom when it stands above. Above or below: the same, turned on its side.
        const wantLeft = beside ? (sx > 0 ? x + slant + straight : x - slant - straight - w) : x + sx * slant - (sx > 0 ? 30 : w - 30)
        const wantTop = beside ? y + sy * slant - (sy > 0 ? 26 : h - 26) : sy > 0 ? y + slant + straight : y - slant - straight - h
        const left = clamp(wantLeft, x0, x1)
        const top = clamp(wantTop, y0, y1)
        // Opening away from the middle of the map comes first, standing beside comes before
        // standing above or below, and a short line comes before a long one.
        let cost = far * 30 + (beside ? 0 : 18)
        cost += (beside ? sx !== outX : sy !== outY) ? 60 : 0
        cost += (beside ? sy !== outY : sx !== outX) ? 25 : 0
        // Sliding along the line's last stretch is cheap; being pushed back towards the service is not.
        cost += Math.abs(left - wantLeft) * (beside ? 6 : 1) + Math.abs(top - wantTop) * (beside ? 1 : 6)
        // Pushed back over the service it describes: as bad as it gets.
        if (x > left - 16 && x < left + w + 16 && y > top - 16 && y < top + h + 16) cost += 6000
        for (const box of covers.boxes) {
          const ox = Math.min(left + w, box.right + 8) - Math.max(left, box.left - 8)
          const oy = Math.min(top + h, box.bottom + 8) - Math.max(top, box.top - 8)
          if (ox > 0 && oy > 0) cost += 600 + (ox * oy) / 12
        }
        for (const box of taken) {
          const ox = Math.min(left + w + 6, box.x1) - Math.max(left - 6, box.x0)
          const oy = Math.min(top + h + 6, box.y1) - Math.max(top - 6, box.y0)
          if (ox > 0 && oy > 0) cost += box.weight * (0.3 + (0.7 * ox * oy) / Math.max((box.x1 - box.x0) * (box.y1 - box.y0), 1))
        }
        if (kept.spot === spot) cost -= 90
        if (cost < best.cost) best = { cost, spot, left, top }
      })
      kept.spot = best.spot

      const { left, top } = best
      const { far, beside, sx, sy } = SPOTS[best.spot]
      const slant = LEADS[far][0]
      // All in the card's own coordinates: from the service, out at an angle, then straight in.
      const ax = x - left
      const ay = y - top
      let d = ''
      let tie = 0
      let room = 0
      if (beside) {
        tie = clamp(ay + sy * slant, 18, h - 18)
        const ex = sx > 0 ? 0 : w
        room = Math.abs(ex - ax)
        const run = Math.min(Math.abs(tie - ay), Math.max(room - 12, 0))
        d = `M${ax.toFixed(1)} ${ay.toFixed(1)}L${(ax + sx * run).toFixed(1)} ${tie.toFixed(1)}L${ex} ${tie.toFixed(1)}`
      } else {
        tie = clamp(ax + sx * slant, 18, w - 18)
        const ey = sy > 0 ? 0 : h
        room = Math.abs(ey - ay)
        const run = Math.min(Math.abs(tie - ax), Math.max(room - 12, 0))
        d = `M${ax.toFixed(1)} ${ay.toFixed(1)}L${tie.toFixed(1)} ${(ay + sy * run).toFixed(1)}L${tie.toFixed(1)} ${ey}`
      }
      if (c) {
        c.dataset.side = beside ? (sx > 0 ? 'right' : 'left') : sy > 0 ? 'below' : 'above'
        c.style.setProperty('--tie', `${tie.toFixed(1)}px`)
      }
      const svg = lead.current
      if (svg) {
        svg.style.display = room < 16 ? 'none' : ''
        for (const node of svg.children) {
          if (node.tagName === 'path') node.setAttribute('d', d)
          else {
            node.setAttribute('cx', ax.toFixed(1))
            node.setAttribute('cy', ay.toFixed(1))
          }
        }
      }
      return [left, top]
    }
  }, [pos])

  if (!at || !system || (!service && !crew)) return null
  const label = (other: string) => system.services.find((x) => x.id === other)?.label ?? other
  const needs = service ? service.depends_on.map(label) : []
  const neededBy = service ? system.services.filter((x) => x.depends_on.includes(service.id)).map((x) => x.label) : []
  const status = health?.status ?? 'ok'
  const tint = service ? shapeOf(service).tint : id === 'lib' ? AGENTS.librarian.color : AGENTS.commander.color
  return (
    <Html key={id ?? ''} portal={PORTAL} position={[at.x, mid, at.z]} zIndexRange={[95, 90]} className="card-wrap" calculatePosition={place}>
      <div className={`cardbox ${service ? status : ''}`} style={{ ['--c' as string]: tint }}>
        <svg ref={lead} className="lead" aria-hidden="true">
          <path className="under" pathLength={1} />
          <path className="over" pathLength={1} />
          <circle className="halo" r="8" />
          <circle className="spot" r="3.6" />
        </svg>
        {service ? (
          <div ref={card} className="hovercard">
            <header>
              <b>{service.label}</b>
              <i>{TIER_LABEL[service.tier]}</i>
            </header>
            <code>{service.id}</code>
            <p>{service.about}</p>
            {health && (
              <dl>
                <div className={health.error_rate >= 1 ? 'off' : ''}>
                  <dt>Errors</dt>
                  <dd>{health.error_rate.toFixed(health.error_rate >= 10 ? 0 : 1)}%</dd>
                </div>
                <div className={status !== 'ok' && health.error_rate < 1 ? 'off' : ''}>
                  <dt>Response</dt>
                  <dd>{Math.round(health.latency_p95)} ms</dd>
                </div>
                <div>
                  <dt>Version</dt>
                  <dd>{health.version || '-'}</dd>
                </div>
                <div>
                  <dt>Copies</dt>
                  <dd>{health.replicas}</dd>
                </div>
              </dl>
            )}
            {needs.length > 0 && (
              <p className="wires">
                <span>Relies on</span> {needs.join(', ')}
              </p>
            )}
            {neededBy.length > 0 && (
              <p className="wires">
                <span>Used by</span> {neededBy.join(', ')}
              </p>
            )}
            {unseen && status === 'ok' && <p className="wires quiet">The crew has not looked here yet.</p>}
          </div>
        ) : (
          <div ref={card} className="hovercard">
            <header>
              <b>{id === 'lib' ? 'Knowledge base' : 'Incident board'}</b>
              <i>The crew</i>
            </header>
            <p>
              {id === 'lib'
                ? `Where the Librarian looks things up: ${kb} runbooks, service notes and write-ups of past incidents. A document lights up once the crew has opened it.`
                : 'The one thing the crew shares: the plan, the theories and the evidence. The Commander writes the plan here. The others read it before a task and bring back what they found; each rests at its own seat in between.'}
            </p>
            <p className="wires quiet">
              Not part of {system.company}'s system: this is the crew's own side of the floor.{id === 'lib' && opened >= 0 ? ` ${opened} opened in this run.` : ''}
            </p>
          </div>
        )}
      </div>
    </Html>
  )
}

function Flag({ task }: { task: Task }) {
  const c = AGENTS[task.owner].color
  const active = task.status === 'running' || task.status === 'waiting'
  return (
    <i
      className={`flag ${task.status}`}
      style={{ borderColor: c, color: active ? '#05070d' : c, background: active ? c : 'transparent' }}
      title={`${task.id}: ${task.title}`}
    >
      {task.id}
    </i>
  )
}

// ---- dependencies ------------------------------------------------------------------------------

function Edges({ services, pos }: { services: Service[]; pos: Map<string, Vector3> }) {
  const pairs = useMemo(
    () => services.flatMap((s) => s.depends_on.filter((d) => pos.has(d)).map((d) => ({ from: s.id, to: d }))),
    [services, pos],
  )
  // Which end of each failing line the trouble leaves from: outward from where the fault starts.
  const health = useStore(healthNow)
  const origin = useStore(originNow)
  const leaves = useMemo(() => spread(services, health, origin), [services, health, origin])
  return (
    <group position-y={0.02}>
      {pairs.map((p) => (
        <Edge key={`${p.from}>${p.to}`} from={p.from} to={p.to} a={pos.get(p.from)!} b={pos.get(p.to)!} down={leaves.get(lineKey(p.from, p.to)) === p.from} />
      ))}
    </group>
  )
}

/** A request on its way: a flat strip lying along the line, lit by its own shader. */
const TRIP = new PlaneGeometry(1, 1).rotateX(-Math.PI / 2)
const TRIP_LENGTH = 1.5
const TRIP_WIDTH = 0.6
const TRIP_COLOR = new Color(0.5, 0.66, 1.25)

/**
 * One line between two services. `down` says the trouble on it travels from the service that asks
 * to the one it relies on (the fault started on the asking side); otherwise it travels the usual
 * way, from the service relied on to its user.
 */
function Edge({ from, to, a, b, down }: { from: string; to: string; a: Vector3; b: Vector3; down: boolean }) {
  // A dependency carries trouble when the thing depended on is unhealthy and so is its user.
  const hot = useStore((s) => {
    const h = healthNow(s)
    return !!h && !!h[to] && !!h[from] && h[to].status !== 'ok' && h[from].status !== 'ok'
  })
  const lit = useStore((s) => (s.run ? !!s.run.seen[from] && !!s.run.seen[to] : true))
  const running = useStore((s) => !!s.run)
  // A request only travels where both ends are well.
  const calm = useStore((s) => {
    const h = healthNow(s)
    return !h || ((h[to]?.status ?? 'ok') === 'ok' && (h[from]?.status ?? 'ok') === 'ok')
  })
  // 1 when this line belongs to the service under the pointer, -1 when another service is singled
  // out and this line has nothing to do with it, 0 when nothing is singled out.
  const focus = useStore((s) => {
    if (!s.hover || !s.system?.services.some((x) => x.id === s.hover)) return 0
    return s.hover === from || s.hover === to ? 1 : -1
  })
  const ref = useRef<{ material: { dashOffset: number; color: Color; linewidth: number; opacity: number } }>(null)
  const light = useRef<Mesh>(null)
  const lightMat = useMemo(
    () =>
      new ShaderMaterial({
        vertexShader: PLAIN_VERT,
        fragmentShader: TRIP_FRAG,
        transparent: true,
        depthWrite: false,
        blending: AdditiveBlending,
        uniforms: { uColor: { value: TRIP_COLOR }, uPower: { value: 0 }, uShape: { value: new Vector2(TRIP_LENGTH, TRIP_WIDTH) } },
      }),
    [],
  )
  useEffect(() => () => lightMat.dispose(), [lightMat])
  const trip = useMemo(() => {
    const along = b.clone().sub(a)
    const length = along.length()
    return { length, dir: along.divideScalar(length || 1), turn: Math.atan2(-along.z, along.x), at: Math.random(), wait: 1.2 + Math.random() * 2.4, power: { x: 1, v: 0 } }
  }, [a, b])
  useFrame((_, dt) => {
    // The line eases to its new colour and weight over about a third of a second, in step with
    // the services themselves, so the lines of a service come up and the rest step back together
    // instead of switching.
    const line = ref.current?.material
    if (line) {
      const k = STILL ? 1 : 1 - Math.exp(-dt * 9)
      line.color.lerp(look.color, k)
      line.linewidth += (look.width - line.linewidth) * k
      line.opacity += (look.opacity - line.opacity) * k
      if (hot && !STILL) line.dashOffset = crawl(line.dashOffset, dt)
    }
    const m = light.current
    if (!m) return
    // From the service that asks to the one it relies on, leaving and arriving at their edges.
    // On the lines of a service that is singled out, requests follow each other closely.
    const span = Math.max(trip.length - 2.4, 0.1)
    const whole = span / 3.1 + (focus > 0 ? 0.3 : trip.wait)
    trip.at = (trip.at + dt / whole) % 1
    const along = (trip.at * whole * 3.1) / span
    const shown = along < 1 ? Math.min(along * 5, (1 - along) * 5, 1) : 0
    const power = go(trip.power, focus > 0 ? 1.5 : focus < 0 ? 0.12 : 0.9, 0.3, dt)
    m.visible = shown > 0.01
    if (!m.visible) return
    lightMat.uniforms.uPower.value = shown * power
    // The light itself sits a little ahead of the middle of its strip.
    const reach = 1.2 + along * span - TRIP_LENGTH * 0.3
    m.position.set(a.x + trip.dir.x * reach, 0.04, a.z + trip.dir.z * reach)
  })
  // Drawn from the end the trouble leaves, so the dashes crawl away from it.
  const points = useMemo(() => (down ? [a.clone(), b.clone()] : [b.clone(), a.clone()]), [a, b, down])
  // What the line should look like now; the frame loop above takes it there.
  const look = useMemo(
    () => ({
      color: new Color(hot ? HEALTH_COLOR.failing : focus > 0 ? '#b4c5ff' : focus < 0 ? '#121a2f' : lit ? (running ? '#4a5d86' : '#2c3a5a') : '#17203a'),
      width: hot ? 1.8 : focus > 0 ? 2.1 : lit && focus === 0 ? 1.2 : 0.9,
      opacity: hot ? (focus < 0 ? 0.5 : 0.95) : 1,
    }),
    [hot, focus, lit, running],
  )
  // Given to the line once, when it is made: after that only the frame loop changes them.
  const first = useRef(look).current
  return (
    <>
      {calm && lit && !STILL && <mesh ref={light} geometry={TRIP} material={lightMat} rotation-y={trip.turn} scale={[TRIP_LENGTH, 1, TRIP_WIDTH]} visible={false} renderOrder={2} />}
      <Line
        ref={ref as never}
        points={points}
        color={first.color}
        lineWidth={first.width}
        dashed={hot}
        dashSize={0.5}
        gapSize={0.38}
        transparent
        opacity={first.opacity}
      />
    </>
  )
}

// ---- the knowledge base and the incident board -------------------------------------------------

const BOOK = new BoxGeometry(0.26, 1, 0.6)
const SHELF = new BoxGeometry(4.2, 0.12, 2.9)
const PLINTH = new CylinderGeometry(1.5, 1.7, 0.4, 6)
const DESK_RING = new TorusGeometry(1.16, 0.045, 8, 6).rotateX(Math.PI / 2)
const DESK_CORE = new CylinderGeometry(0.3, 0.3, 0.05, 6)
/** The height of the top of the board, which the chairs stand on. */
const SEAT_HEIGHT = 0.42
// A chair, built facing +z: four legs, a seat and a back.
const CHAIR_LEG = 0.2
const CHAIR_SEAT = new BoxGeometry(SEAT_SIZE, 0.07, SEAT_SIZE).translate(0, CHAIR_LEG + 0.035, 0)
const CHAIR_BACK = new BoxGeometry(SEAT_SIZE, 0.4, 0.07).translate(0, CHAIR_LEG + 0.07 + 0.2, -SEAT_SIZE / 2 + 0.035)
const CHAIR_LEGS = [-1, 1].flatMap((x) => [-1, 1].map((z) => new BoxGeometry(0.06, CHAIR_LEG, 0.06).translate(x * (SEAT_SIZE / 2 - 0.03), CHAIR_LEG / 2, z * (SEAT_SIZE / 2 - 0.03))))

const LIB_HIT = hit('lib')
const DESK_HIT = hit('desk')

function Library() {
  const kb = useStore((s) => s.kb)
  const docs = useStore((s) => s.run?.docs)
  const opened = docs ? Object.keys(docs).length : 0
  const mats = useMats(AGENTS.librarian.color, 1.4)
  useFrame(() => void (mats.u.uTime.value = live.time))
  const per = 9
  return (
    <group position={LIB}>
      <mesh geometry={HIT} material={HIT_MAT} position-y={0.8} scale={[4.5, 1.6, 3.2]} {...LIB_HIT} />
      <mesh position={[0, 0.06, 0]} geometry={SHELF} material={mats.body} />
      {kb.map((d, i) => {
        const row = Math.floor(i / per)
        const h = 0.9 + ((i * 7) % 5) * 0.09
        // A document the crew has opened lights up.
        return <mesh key={d.id} geometry={BOOK} material={docs?.[d.id] ? mats.glow : mats.body} position={[-1.6 + (i % per) * 0.4, 0.12 + h / 2, -0.9 + row * 0.9]} scale-y={h} />
      })}
      <Front r={2.3}>
        <Html portal={PORTAL} center zIndexRange={[20, 0]} className="svc-wrap">
          <div className="svc seen place">
            <span className="name">Knowledge base</span>
            <span className="vital quiet">
              {kb.length} documents{docs ? `, ${opened} opened` : ''}
            </span>
          </div>
        </Html>
      </Front>
    </group>
  )
}

/**
 * One worker's chair on the board, in its colour and facing the middle: faint while the agent is
 * out on the floor, lit while it is home.
 */
function Seat({ id }: { id: Worker }) {
  const mats = useMats(AGENTS[id].color, 1.1)
  useFrame(() => {
    mats.u.uSeen.value = live.seat[id]
    mats.u.uTime.value = live.time
  })
  const [x, z] = SEAT[id]
  return (
    <group position={[x, SEAT_HEIGHT - 0.02, z]} rotation-y={Math.atan2(-x, -z)}>
      <mesh geometry={CHAIR_SEAT} material={mats.glow} />
      <mesh geometry={CHAIR_BACK} material={mats.glow} />
      {CHAIR_LEGS.map((leg, i) => (
        <mesh key={i} geometry={leg} material={mats.body} />
      ))}
    </group>
  )
}

function Desk() {
  const mats = useMats(AGENTS.commander.color, 0.5)
  const lit = useRef({ x: 0, v: 0 })
  useFrame((_, dt) => {
    const run = useStore.getState().run
    const active = run ? run.agents.commander.state !== 'idle' : false
    // The board brightens for a moment when a report reaches it.
    live.report = Math.max(0, live.report - dt / 0.9)
    mats.u.uSeen.value = Math.max(go(lit.current, active ? 1 : run ? 0.25 : 0.6, 0.6, dt), STILL ? 0 : live.report)
    mats.u.uTime.value = live.time
  })
  return (
    <group position={DESK}>
      <mesh geometry={HIT} material={HIT_MAT} position-y={0.3} scale={[3.3, 0.6, 3.3]} {...DESK_HIT} />
      <mesh position-y={0.2} geometry={PLINTH} material={mats.body} />
      <mesh position-y={0.43} geometry={DESK_RING} material={mats.glow} />
      <mesh position-y={0.42} geometry={DESK_CORE} material={mats.glow} />
      {(Object.keys(SEAT) as Worker[]).map((id) => (
        <Seat key={id} id={id} />
      ))}
      <Front r={2.1}>
        <Html portal={PORTAL} center zIndexRange={[20, 0]} className="svc-wrap">
          <div className="svc seen place">
            <span className="name">Incident board</span>
          </div>
        </Html>
      </Front>
    </group>
  )
}

// ---- the lights --------------------------------------------------------------------------------

const CONE = new CylinderGeometry(0.02, 1, 1, 48, 1, true).translate(0, -0.5, 0)
const DOWN = new Vector3(0, -1, 0)
/** The width of a light on the floor, and how high a parked one sits: on top of the board. */
const POOL_SIZE = 5.4
/** Each worker's seat at the incident board, where its light rests when it has nothing to look at. */
const SEATS = Object.fromEntries(Object.entries(SEAT).map(([id, [x, z]]) => [id, new Vector3(DESK.x + x, 0, DESK.z + z)])) as Record<Worker, Vector3>

function Beam({ id, pos, tops }: { id: AgentId; pos: Map<string, Vector3>; tops: Map<string, number> }) {
  const cone = useRef<Mesh>(null)
  const pool = useRef<Group>(null)
  const disc = useRef<Mesh>(null)
  const ripple = useRef<Mesh>(null)
  const stand = useRef<Group>(null)
  const color = AGENTS[id].color
  const seat = id === 'commander' ? null : SEATS[id]
  const s = useRef({
    at: (seat ?? DESK).clone(),
    vel: new Vector3(),
    power: { x: 0, v: 0 },
    // 1 while the light sits in its seat at the board, 0 while it is out on the floor.
    park: { x: seat ? 1 : 0, v: 0 },
    carry: noCarry(),
    ripple: 1,
    flash: { x: 0, v: 0 },
    top: { x: 1.2, v: 0 },
    hold: 0,
    calls: 0,
    quat: new Quaternion(),
  })
  const beamMat = useMemo(
    () =>
      new ShaderMaterial({
        vertexShader: BEAM_VERT,
        fragmentShader: BEAM_FRAG,
        transparent: true,
        depthWrite: false,
        side: DoubleSide,
        blending: AdditiveBlending,
        uniforms: { uColor: { value: new Color(color) }, uPower: { value: 0 }, uTime: { value: 0 }, uFlash: { value: 0 } },
      }),
    [color],
  )
  const poolMat = useMemo(
    () =>
      new ShaderMaterial({
        vertexShader: PLAIN_VERT,
        fragmentShader: POOL_FRAG,
        transparent: true,
        depthWrite: false,
        blending: AdditiveBlending,
        uniforms: { uColor: { value: new Color(color) }, uPower: { value: 0 }, uFlash: { value: 0 } },
      }),
    [color],
  )
  const rippleMat = useMemo(
    () =>
      new ShaderMaterial({
        vertexShader: PLAIN_VERT,
        fragmentShader: RING_FRAG,
        transparent: true,
        depthWrite: false,
        blending: AdditiveBlending,
        uniforms: { uColor: { value: new Color(color) }, uPhase: { value: 1 }, uPower: { value: 0 } },
      }),
    [color],
  )
  useEffect(() => () => rippleMat.dispose(), [rippleMat])
  const dir = useMemo(() => new Vector3(), [])

  useFrame((_, dt) => {
    const { run } = useStore.getState()
    const st = s.current
    const agent = run?.agents[id]
    const gate = run?.approvals.find((a) => a.status === 'pending')
    const gateAt = gate?.service ? pos.get(gate.service) : null
    const busy = !!agent && agent.state !== 'idle'

    const own = agent ? spot(agent.target, pos) : null
    const { where, power } = aim(!!seat, busy, !!own, !gateAt ? 'none' : gate?.by === id ? 'mine' : 'other')
    const home = where === 'seat'
    const want = where === 'gate' ? gateAt : home ? seat : own
    const on = where === 'gate' ? gate!.service : where === 'target' ? agent!.target : null
    // The tag's stem ends on top of the thing being worked on, not in the air above it.
    const top = go(st.top, on ? (tops.get(on) ?? 1.2) : st.top.x, 0.5, dt)
    if (stand.current) stand.current.position.y = top + 0.1
    if (want) {
      if (STILL) st.at.copy(want)
      else smooth(st.at, want, st.vel, 0.55, Math.min(dt, 0.2))
    }
    const lit = go(st.power, power, 0.45, dt)
    // Parked, the light is gone and its seat on the board is lit instead, so several agents at
    // the board never add up to a blaze.
    const seated = home && st.at.distanceTo(seat!) < SEAT_REACH
    const park = go(st.park, seated ? 1 : 0, 0.4, dt)
    const out = lit * (1 - park)
    if (seat && landed(st.carry, busy, !!agent?.task, seated)) {
      st.ripple = 0
      live.report = 1
    }
    // Each tool call makes the light swell briefly.
    if (agent && agent.calls !== st.calls) {
      st.calls = agent.calls
      st.hold = 0.22
    }
    st.hold = Math.max(0, st.hold - dt)
    const flash = STILL ? 0 : go(st.flash, st.hold > 0 ? 1 : 0, 0.22, dt)
    live.beam[id].at.copy(st.at)
    live.beam[id].power = out

    const breathe = STILL ? 1 : 0.94 + 0.06 * Math.sin(live.time * 1.7 + LEAN[id][0] * 4)
    beamMat.uniforms.uPower.value = out * breathe
    beamMat.uniforms.uTime.value = live.time
    beamMat.uniforms.uFlash.value = flash
    poolMat.uniforms.uPower.value = out * breathe
    poolMat.uniforms.uFlash.value = flash
    // The pool draws in to its seat as it arrives. A waiting agent's seat glows low; one reading
    // the board for its next task glows full.
    if (disc.current) {
      disc.current.scale.setScalar(MathUtils.lerp(POOL_SIZE, SEAT_SIZE, park))
      disc.current.position.y = SEAT_HEIGHT * park
    }
    if (seat) live.seat[id as Worker] = park * (busy ? 1 : 0.5)
    // A report reaching the board: one ring of the agent's colour spreads out from it.
    if (ripple.current) {
      if (st.ripple < 1) st.ripple = STILL ? 1 : Math.min(1, st.ripple + dt / 1.1)
      rippleMat.uniforms.uPhase.value = st.ripple
      rippleMat.uniforms.uPower.value = st.ripple < 1 ? 1.5 : 0
      ripple.current.visible = st.ripple < 1
    }
    if (cone.current) {
      // The lamp travels with its light, a little to its own side of whatever it is lighting.
      cone.current.position.set(st.at.x + LEAN[id][0], LAMP_HEIGHT, st.at.z + LEAN[id][1])
      dir.copy(st.at).sub(cone.current.position)
      const len = dir.length()
      st.quat.setFromUnitVectors(DOWN, dir.normalize())
      cone.current.quaternion.copy(st.quat)
      cone.current.scale.set(1.6, len, 1.6)
      cone.current.visible = out > 0.01
    }
    if (pool.current) {
      pool.current.position.set(st.at.x, 0.04, st.at.z)
      pool.current.visible = out > 0.01
    }
  })

  return (
    <>
      <mesh ref={cone} geometry={CONE} material={beamMat} renderOrder={5} />
      <group ref={pool}>
        <mesh ref={disc} geometry={RING_GEO} material={poolMat} rotation-x={-Math.PI / 2} scale={POOL_SIZE} renderOrder={4} />
        <group ref={stand} position-y={1.3}>
          <AgentTag id={id} />
        </group>
      </group>
      {seat && <mesh ref={ripple} geometry={RING_GEO} material={rippleMat} position={[DESK.x, 0.05, DESK.z]} rotation-x={-Math.PI / 2} scale={7.2} visible={false} renderOrder={4} />}
    </>
  )
}

/** Says who is here and what they are doing, on a stem that ends on the thing they are working on. */
function AgentTag({ id }: { id: AgentId }) {
  const agent = useStore((s) => s.run?.agents[id])
  const gateBy = useStore((s) => s.run?.approvals.find((a) => a.status === 'pending')?.by)
  const place = useStore((s) => {
    const target = s.run?.agents[id].target
    if (!target || target === 'desk') return ''
    if (target === 'lib') return 'Knowledge base'
    return s.system?.services.find((x) => x.id === target)?.label ?? ''
  })
  // Agents on the same spot stack their tags instead of covering each other.
  const stack = useStore((s) => {
    const run = s.run
    if (!run) return 0
    const me = run.agents[id]
    if (me.state === 'idle' || !me.target) return 0
    let n = 0
    for (const other of AGENT_IDS) {
      if (other === id) break
      const o = run.agents[other]
      if (o.state !== 'idle' && o.target === me.target) n++
    }
    return n
  })
  const on = !!agent && agent.state !== 'idle' && !!agent.target && (!gateBy || gateBy === id || id === 'commander')
  return (
    <Html portal={PORTAL} zIndexRange={[60, 30]} className="tag-wrap">
      <div className={`tag ${on ? 'on' : ''}`} style={{ ['--c' as string]: AGENTS[id].color, ['--lift' as string]: `${stack * 46}px` }}>
        <b>
          {AGENTS[id].name}
          {place && <em> at {place}</em>}
        </b>
        <span>{agent?.doing || 'standing by'}</span>
      </div>
    </Html>
  )
}

// ---- camera ------------------------------------------------------------------------------------

const { ACTION } = CameraControlsImpl
/** Angle down from straight above, in radians: the floor is seen from a little under 60 degrees. */
const POLAR = 0.98
/** The point the camera looks at can be moved, but not off the floor. */
const BOUNDS = new Box3(new Vector3(-17, 0, -19), new Vector3(15, 0, 14))
const probe = new Vector3()
const width = (selector: string) => (document.querySelector(selector) as HTMLElement | null)?.offsetWidth ?? 0
const height = (selector: string) => (document.querySelector(selector) as HTMLElement | null)?.offsetHeight ?? 0

/**
 * Drag to turn, right-drag (or Shift-drag, or the arrow keys) to move, wheel to zoom towards the
 * pointer. Whenever what is on screen changes (a run starts, a question or a decision opens, the
 * run ends, a source is opened) the camera re-frames the floor, or the service in question, in the
 * middle of whatever space the panels leave free.
 */
function Rig({ pos, onPlaced }: { pos: Map<string, Vector3>; onPlaced: () => void }) {
  const controls = useRef<CameraControlsImpl>(null)
  const size = useThree((s) => s.size)
  const camera = useThree((s) => s.camera) as PerspectiveCamera
  const events = useThree((s) => s.events)
  const st = useRef({ shown: 0, look: 0, lastInput: -100, used: false, placed: false, reset: 0, key: '', check: 0, l: 0, r: 0, t: 0, b: 0, sx: 0, sy: 0, home: 60 })
  const floor = useMemo(() => {
    const out: Vector3[] = []
    for (const p of pos.values()) outline(out, p.x, p.z, 1.3, 3.2, 1.9)
    outline(out, LIB.x, LIB.z, 2.2, 3.4, 2)
    outline(out, DESK.x, DESK.z, 1.7, 3.4, 1.5)
    out.push(new Vector3(TIER_X - 1.9, 0, CREW_Z), new Vector3(TIER_X - 1.7, 0, TIER_Z.external))
    return out
  }, [pos])

  useEffect(() => {
    const c = controls.current
    if (!c) return
    const touch = () => {
      pointer.off()
      st.current.lastInput = performance.now() / 1000
      if (!st.current.used) {
        st.current.used = true
        window.dispatchEvent(new Event(CAMERA_USED))
      }
    }
    c.addEventListener('control', touch)

    // Holding Shift turns a left-drag into a move; the arrow keys move too.
    const typing = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null
      return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.tagName === 'BUTTON' || el.isContentEditable)
    }
    const down = (e: KeyboardEvent) => {
      if (e.key === 'Shift') c.mouseButtons.left = ACTION.TRUCK
      if (typing(e) || e.ctrlKey || e.metaKey || e.altKey) return
      const step = c.distance * 0.05
      if (e.key === 'ArrowLeft') void c.truck(-step, 0, true)
      else if (e.key === 'ArrowRight') void c.truck(step, 0, true)
      else if (e.key === 'ArrowUp') void c.forward(step, true)
      else if (e.key === 'ArrowDown') void c.forward(-step, true)
      else if (e.key === '+' || e.key === '=') viewBus.zoom += 1
      else if (e.key === '-') viewBus.zoom -= 1
      else if (e.key === '0') viewBus.reset++
      else return
      touch()
    }
    const up = (e: KeyboardEvent) => {
      if (e.key === 'Shift') c.mouseButtons.left = ACTION.ROTATE
    }
    const blur = () => {
      c.mouseButtons.left = ACTION.ROTATE
    }
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    window.addEventListener('blur', blur)
    return () => {
      c.removeEventListener('control', touch)
      window.removeEventListener('keydown', down)
      window.removeEventListener('keyup', up)
      window.removeEventListener('blur', blur)
    }
  }, [])

  useFrame((_, raw) => {
    // The first frame after the tab was hidden reports the whole time away as one step.
    const dt = frameStep(raw)
    if (!STILL) live.time += dt // nothing drifts when motion is reduced
    const c = controls.current
    // With no window to draw in there is nothing to frame, and the sums below would divide by zero.
    if (!c || !drawable(size.width, size.height)) return
    const s = st.current
    const { run, system, hover } = useStore.getState()
    const gate = run?.approvals.find((a) => a.status === 'pending')
    const focus = gate?.service ? (pos.get(gate.service) ?? null) : null
    go(live.dim, focus ? 0.5 : 1, 0.6, dt)

    // The service singled out by the pointer, with everything wired straight to it.
    if (hover !== live.focus.id) {
      live.focus.id = hover
      live.focus.near.clear()
      const mine = hover ? system?.services.find((x) => x.id === hover) : undefined
      if (mine) {
        live.focus.near.add(mine.id)
        for (const other of mine.depends_on) live.focus.near.add(other)
        for (const other of system!.services) if (other.depends_on.includes(mine.id)) live.focus.near.add(other.id)
      }
    }
    // The floor moves under a pointer that is resting (the camera glides and sways), so what the
    // pointer is on is looked up again a few times a second, not only when the pointer moves.
    s.look -= dt
    if (s.look <= 0) {
      s.look = 0.25
      if (pointer.inside) events.update?.()
    }

    // How much of the window the panels cover, read from the page a few times a second.
    s.check -= dt
    if (s.check <= 0) {
      s.check = 0.15
      const wide = size.width >= 900
      s.l = wide ? width('.sheet.left, .sheet.start') + (run ? 24 : 30) : 0
      s.r = wide && run ? Math.max(width('.sheet.right'), width('.drawer')) + 24 : 0
      // During a run the key sits under the top bar; on the first screen the view reminder runs
      // along the bottom. (The crew list in the top right corner is steered round below.)
      s.t = run ? height('.topbar') + 40 : 8
      s.b = run ? height('.dock') + 12 : 34
      live.inset.l = s.l
      live.inset.r = s.r
      live.inset.t = run ? height('.topbar') : 0
      live.inset.b = s.b
    }

    // Re-frame whenever what is on screen changes. Small changes in panel size are ignored, so the
    // camera does not breathe every time a line of text appears.
    const mode = !run ? 'start' : focus ? `gate ${gate!.id}` : run.outcome ? 'outcome' : 'run'
    const step = (v: number) => Math.round(v / 28)
    const key = [mode, pos.size, step(size.width), step(size.height), step(s.l), step(s.r), step(s.t), step(s.b), s.reset === viewBus.reset ? '' : 'reset'].join(' ')
    if (key !== s.key && pos.size > 0) {
      const first = !s.placed
      const reset = s.reset !== viewBus.reset
      s.key = key.replace(/ reset$/, ' ')
      s.reset = viewBus.reset
      // A reset goes back to the home angle; any other change keeps the angle the viewer chose.
      const azimuth = first || reset ? 0 : c.azimuthAngle
      const polar = first || reset ? POLAR : c.polarAngle
      const inset = { l: s.l, r: s.r, t: s.t, b: s.b }
      let whole = frame(floor, CENTRE, azimuth, polar, camera.fov, size.width, size.height, inset, 24)
      // On the first screen the crew list sits in the top right corner. If the floor would run
      // under it, the floor is moved down and to the left in small steps, and the position that
      // clears the list while keeping the floor largest wins.
      const list = !run ? (document.querySelector('.sheet.legend') as HTMLElement | null)?.getBoundingClientRect() : null
      if (list && list.width > 0) {
        const clear = { x0: list.left - 12, y0: list.top, x1: list.right, y1: list.bottom + 12 }
        let best: typeof whole | null = null
        for (let i = 0; i <= 4; i++) {
          for (let j = 0; j <= 4; j++) {
            const tried = frame(floor, CENTRE, azimuth, polar, camera.fov, size.width, size.height, { ...inset, r: ((size.width - list.left) * i) / 4, t: inset.t + ((list.bottom - inset.t) * j) / 4 }, 24, clear)
            if (!tried.hit && (!best || tried.d < best.d - 0.01)) best = tried
          }
        }
        if (best) whole = best
      }
      let target = CENTRE
      let fit = whole
      if (focus) {
        // A decision: frame the service in question together with what it talks to.
        const near: Vector3[] = []
        outline(near, focus.x, focus.z, 2.2, 4.4, 2.2)
        for (const svc of system?.services ?? []) {
          const linked = svc.id !== gate!.service && (svc.depends_on.includes(gate!.service!) || !!system?.services.find((x) => x.id === gate!.service)?.depends_on.includes(svc.id))
          const at = linked ? pos.get(svc.id) : undefined
          if (at) outline(near, at.x, at.z, 1.3, 2.4, 1.9)
        }
        target = focus
        fit = frame(near, focus, azimuth, polar, camera.fov, size.width, size.height, inset, whole.d * 0.5)
      }
      s.sx = fit.sx
      s.sy = fit.sy
      s.home = fit.d
      // The viewer can pull back to see the whole floor with room to spare, and no further.
      c.maxDistance = MathUtils.clamp(whole.d * 1.35, 70, 210)
      // Where the camera stands, given where it looks, from which side, how steeply and how far.
      // Position and target are set together: setting them one at a time lets the second undo
      // the angle the first one asked for.
      const stand = (d: number, glide: boolean) =>
        standAt(c, target.x + d * Math.sin(polar) * Math.sin(azimuth), d * Math.cos(polar), target.z + d * Math.sin(polar) * Math.cos(azimuth), target.x, 0, target.z, glide)
      if (first) {
        c.setBoundary(BOUNDS)
        // Start a little further out and settle in.
        void stand(STILL ? fit.d : fit.d * 1.18, false)
        const unitsPerPx = (2 * c.distance * Math.tan(MathUtils.degToRad(camera.fov) / 2)) / size.height
        void c.setFocalOffset(-s.sx * unitsPerPx, s.sy * unitsPerPx, 0, false)
        s.placed = true
      }
      void stand(fit.d, true)
      // Hold the idle sway back until the move has finished.
      s.lastInput = performance.now() / 1000 - 8.5
    } else if (s.reset !== viewBus.reset && pos.size === 0) {
      s.reset = viewBus.reset
    }
    if (!s.placed) return
    // The floor is shown once the camera is in place and the first frames have been drawn, so
    // nobody sees it being set up.
    if (s.shown < 4 && ++s.shown === 4) onPlaced()

    // The shift is kept in pixels, so the picture stays put under the panels at any zoom.
    const unitsPerPx = (2 * c.distance * Math.tan(MathUtils.degToRad(camera.fov) / 2)) / size.height
    void c.setFocalOffset(-s.sx * unitsPerPx, s.sy * unitsPerPx, 0, !STILL)

    // Requests from the on-screen view buttons.
    if (viewBus.zoom !== 0) {
      void c.dolly(viewBus.zoom * c.distance * 0.22, true)
      viewBus.zoom = 0
    }

    // Left alone, the floor sways a few degrees either way so the lights and shapes keep moving.
    const idle = performance.now() / 1000 - s.lastInput > 12
    // Asked for as an eased move: a move without easing would cut short any glide in progress.
    if (!STILL && idle) void c.rotate(sway(live.time, raw), 0, true)

    c.getTarget(probe)
    probe.set(camera.position.x - probe.x, 0, camera.position.z - probe.z)
    if (probe.lengthSq() > 0.0001) live.front.copy(probe.normalize())
  })

  return (
    <CameraControls
      ref={controls}
      makeDefault
      minDistance={12}
      maxDistance={120}
      minPolarAngle={0.12}
      maxPolarAngle={1.36}
      smoothTime={STILL ? 0.001 : 0.6}
      draggingSmoothTime={0.12}
      dollySpeed={0.6}
      dollyToCursor
      truckSpeed={1.6}
      mouseButtons={{ left: ACTION.ROTATE, middle: ACTION.TRUCK, right: ACTION.TRUCK, wheel: ACTION.DOLLY }}
      touches={{ one: ACTION.TOUCH_ROTATE, two: ACTION.TOUCH_DOLLY_TRUCK, three: ACTION.TOUCH_TRUCK }}
    />
  )
}

function TierLabels() {
  const divide = useMemo(() => [new Vector3(TIER_X - 1.2, 0.02, CREW_Z + 3.1), new Vector3(11.6, 0.02, CREW_Z + 3.1)], [])
  return (
    <>
      {(Object.keys(TIER_Z) as (keyof typeof TIER_Z)[]).map((tier) => (
        <Html portal={PORTAL} key={tier} position={[TIER_X, 0, TIER_Z[tier]]} center zIndexRange={[10, 0]} className="svc-wrap">
          <span className="tier" style={{ ['--c' as string]: TIER_TINT[tier] }}>
            {TIER_LABEL[tier]}
          </span>
        </Html>
      ))}
      {/* The crew's own places stand behind the system, across a dashed line. */}
      <Html portal={PORTAL} position={[TIER_X, 0, CREW_Z]} center zIndexRange={[10, 0]} className="svc-wrap">
        <span className="tier crew" style={{ ['--c' as string]: CREW_TINT }}>
          The crew
        </span>
      </Html>
      <Line points={divide} color="#46547c" lineWidth={1} dashed dashSize={0.32} gapSize={0.3} transparent opacity={0.8} />
    </>
  )
}

/**
 * A ring in the Operator's colour spreads from a service at the moment a change you approved is
 * applied to it (orange if the system refused the change). The service's name says so as well.
 */
function ChangeRing({ pos }: { pos: Map<string, Vector3> }) {
  const mesh = useRef<Mesh>(null)
  const mat = useMemo(
    () =>
      new ShaderMaterial({
        vertexShader: PLAIN_VERT,
        fragmentShader: RING_FRAG,
        transparent: true,
        depthWrite: false,
        blending: AdditiveBlending,
        uniforms: { uColor: { value: new Color(AGENTS.operator.color) }, uPhase: { value: 1 }, uPower: { value: 0 } },
      }),
    [],
  )
  const seen = useRef(0)
  const action = useStore((s) => s.run?.lastAction)
  useEffect(() => {
    if (!action || action.seq === seen.current || !mesh.current) return
    seen.current = action.seq
    const at = pos.get(action.service)
    if (!at) return
    mesh.current.position.set(at.x, 0.05, at.z)
    mat.uniforms.uPhase.value = 0
    mat.uniforms.uPower.value = 1.6
    ;(mat.uniforms.uColor.value as Color).set(action.accepted ? AGENTS.operator.color : HEALTH_COLOR.degraded)
  }, [action, pos, mat])
  useFrame((_, dt) => {
    const u = mat.uniforms
    if (u.uPhase.value < 1) u.uPhase.value = STILL ? 1 : Math.min(1, u.uPhase.value + dt / 2)
    if (mesh.current) mesh.current.visible = u.uPhase.value < 1
  })
  return <mesh ref={mesh} geometry={RING_GEO} material={mat} rotation-x={-Math.PI / 2} scale={22} />
}

const NONE: Service[] = []

export default function Scene() {
  const [ready, setReady] = useState(false)
  const running = useStore((s) => !!s.run)
  const system = useStore((s) => s.system)
  const pos = useMemo(() => (system ? place(system) : new Map<string, Vector3>()), [system])
  // How tall each thing on the floor is, so a light's tag can stand on top of it.
  const tops = useMemo(() => {
    const out = new Map<string, number>([
      ['lib', 1.5],
      ['desk', 0.5],
    ])
    for (const s of system?.services ?? []) out.set(s.id, shapeOf(s).h)
    return out
  }, [system])
  return (
    <div
      className={`scene ${ready ? 'ready' : ''} ${running ? '' : 'idle'}`}
      onDoubleClick={() => viewBus.reset++}
      onContextMenu={(e) => e.preventDefault()}
      onPointerEnter={() => void (pointer.inside = true)}
      onPointerLeave={() => {
        pointer.inside = false
        pointer.off()
      }}
    >
      <SceneWait />
      <div className="stage">
      <div className="labels" ref={(el) => void (labels.current = el)} />
      <Canvas
        flat
        dpr={[1, 1.5]}
        camera={{ fov: 30, near: 0.5, far: 900, position: [0, 30, 31] }}
        gl={{ antialias: true, powerPreference: 'high-performance' }}
      >
        <color attach="background" args={[SKY]} />
        <Rig pos={pos} onPlaced={() => setReady(true)} />
        <Floor services={system?.services ?? NONE} pos={pos} />
        {system && (
          <>
            <Edges services={system.services} pos={pos} />
            {system.services.map((s) => (
              <ServiceNode key={s.id} service={s} at={pos.get(s.id)!} />
            ))}
            <Library />
            <Desk />
            <TierLabels />
            <ChangeRing pos={pos} />
            <HoverCard pos={pos} />
            {AGENT_IDS.map((id) => (
              <Beam key={id} id={id} pos={pos} tops={tops} />
            ))}
          </>
        )}
        <EffectComposer multisampling={4}>
          <Bloom mipmapBlur intensity={0.85} luminanceThreshold={0.62} luminanceSmoothing={0.25} radius={0.7} />
        </EffectComposer>
      </Canvas>
      </div>
    </div>
  )
}
