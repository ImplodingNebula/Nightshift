// The night floor: services as blocks, dependencies as lines, and one light per agent.
// Loaded lazily so the panels paint first.

import { Html, Line } from '@react-three/drei'
import { Canvas, useFrame, useThree } from '@react-three/fiber'
import { Bloom, EffectComposer } from '@react-three/postprocessing'
import { useEffect, useMemo, useRef } from 'react'
import {
  AdditiveBlending,
  BoxGeometry,
  Color,
  CylinderGeometry,
  DoubleSide,
  OctahedronGeometry,
  PlaneGeometry,
  Quaternion,
  ShaderMaterial,
  Vector3,
} from 'three'
import type { BufferGeometry, Group, Mesh } from 'three'
import { AGENTS, HEALTH_COLOR } from '../lib/agents'
import { useStore } from '../store'
import { AGENT_IDS } from '../types'
import type { AgentId, Service, Task } from '../types'
import { BEAM_FRAG, BEAM_VERT, FLOOR_FRAG, FLOOR_VERT, NODE_FRAG, NODE_VERT, PLAIN_VERT, POOL_FRAG, RING_FRAG } from './glsl'
import { DESK, LIB, RIGS, TIER_LABEL, TIER_X, TIER_Z, place, settle, smooth, spot } from './layout'
import './scene.css'

const STILL = typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches

/** Shared per-frame values, kept outside React so nothing re-renders at 60 fps. */
const live = {
  time: 0,
  /** Where each agent's light currently lands, and how bright it is. */
  beam: Object.fromEntries(AGENT_IDS.map((id) => [id, { at: new Vector3(), power: 0 }])) as Record<AgentId, { at: Vector3; power: number }>,
  /** 1 normally; eases down while a decision is waiting so the lit service stands out. */
  dim: { x: 1, v: 0 },
}

const UNSEEN = '#3b4868'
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

function Floor({ pos }: { pos: Map<string, Vector3> }) {
  const mat = useMemo(
    () =>
      new ShaderMaterial({
        vertexShader: FLOOR_VERT,
        fragmentShader: FLOOR_FRAG,
        uniforms: {
          uSpot: { value: Array.from({ length: 24 }, () => new Vector3()) },
          uSpotColor: { value: Array.from({ length: 24 }, () => new Color('#8aa0c8')) },
          uDim: { value: 1 },
          uTime: { value: 0 },
        },
      }),
    [],
  )
  const neutral = useMemo(() => new Color('#8aa0c8'), [])
  useFrame(() => {
    const { run } = useStore.getState()
    const spots = mat.uniforms.uSpot.value as Vector3[]
    const colors = mat.uniforms.uSpotColor.value as Color[]
    let i = 0
    for (const id of AGENT_IDS) {
      const b = live.beam[id]
      spots[i].set(b.at.x, b.at.z, b.power * 1.15)
      colors[i].copy(AGENT_COLORS[id])
      i++
    }
    for (const [id, p] of pos) {
      if (i >= 24) break
      const seen = run ? run.seen[id] : true
      spots[i].set(p.x, p.z, seen ? (run ? 0.5 : 0.3) : 0.0)
      colors[i].copy(neutral)
      i++
    }
    for (; i < 24; i++) spots[i].set(0, 0, 0)
    mat.uniforms.uDim.value = live.dim.x
    mat.uniforms.uTime.value = live.time
  })
  return (
    <mesh rotation-x={-Math.PI / 2} position-y={-0.02} material={mat}>
      <planeGeometry args={[120, 90]} />
    </mesh>
  )
}

// ---- services ----------------------------------------------------------------------------------

const SHAPES: Record<string, { geo: BufferGeometry; h: number }> = {
  box: { geo: new BoxGeometry(1.5, 1.1, 1.5), h: 1.1 },
  wide: { geo: new BoxGeometry(2.3, 0.9, 1.5), h: 0.9 },
  small: { geo: new BoxGeometry(1.2, 0.8, 1.2), h: 0.8 },
  drum: { geo: new CylinderGeometry(0.95, 0.95, 1.0, 28), h: 1.0 },
  disc: { geo: new CylinderGeometry(1.05, 1.05, 0.6, 28), h: 0.6 },
  gem: { geo: new OctahedronGeometry(0.95, 0), h: 1.9 },
}
function shapeOf(kind: string) {
  if (kind === 'gateway' || kind === 'web') return SHAPES.wide
  if (kind === 'worker') return SHAPES.small
  if (kind === 'postgres' || kind === 'opensearch') return SHAPES.drum
  if (kind === 'redis' || kind === 'kafka') return SHAPES.disc
  if (kind === 'provider') return SHAPES.gem
  return SHAPES.box
}
const RING_GEO = new PlaneGeometry(1, 1)

function ServiceNode({ service, at }: { service: Service; at: Vector3 }) {
  const shape = shapeOf(service.kind)
  const body = useRef<Mesh>(null)
  const ring = useRef<Mesh>(null)
  const color = useMemo(() => new Color(UNSEEN), [])
  const target = useMemo(() => new Color(UNSEEN), [])
  const tint = useMemo(() => new Color(0, 0, 0), [])
  const tintTarget = useMemo(() => new Color(0, 0, 0), [])
  const mat = useMemo(
    () =>
      new ShaderMaterial({
        vertexShader: NODE_VERT,
        fragmentShader: NODE_FRAG,
        uniforms: { uColor: { value: color }, uTint: { value: tint }, uGain: { value: 1 }, uHeight: { value: shape.h } },
      }),
    [color, tint, shape.h],
  )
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
  const state = useRef({ alarm: { x: 0, v: 0 }, gain: { x: 1, v: 0 }, phase: Math.random() })
  const setHover = useStore((s) => s.setHover)

  useFrame((_, dt) => {
    const { run, hover } = useStore.getState()
    const health = run?.health[service.id]
    const status = health?.status ?? 'ok'
    const seen = run ? !!run.seen[service.id] : true
    if (status !== 'ok') target.set(HEALTH_COLOR[status])
    else target.set(seen ? (run ? HEALTH_COLOR.ok : '#7f8db0') : UNSEEN)
    color.lerp(target, 1 - Math.exp(-4 * dt))

    // The colour of whichever agent light is on this service. An unhealthy block keeps its health
    // colour: the agent's colour stays on the floor around it.
    tintTarget.setRGB(0, 0, 0)
    let lit = 0
    for (const id of AGENT_IDS) {
      const b = live.beam[id]
      if (b.power > 0.02 && b.at.distanceToSquared(at) < 1.2) {
        lit += b.power
        const share = b.power * (status === 'ok' ? 0.42 : 0.1)
        tintTarget.r += AGENT_COLORS[id].r * share
        tintTarget.g += AGENT_COLORS[id].g * share
        tintTarget.b += AGENT_COLORS[id].b * share
      }
    }
    tint.lerp(tintTarget, 1 - Math.exp(-5 * dt))

    const s = state.current
    const focusGain = status !== 'ok' || lit > 0.1 ? 1 : live.dim.x
    mat.uniforms.uGain.value = go(s.gain, (hover === service.id ? 1.3 : 1) * focusGain, 0.3, dt)

    const alarm = go(s.alarm, status === 'failing' ? 1 : status === 'degraded' ? 0.45 : 0, 0.5, dt)
    if (!STILL) s.phase = (s.phase + dt / (status === 'failing' ? 2.2 : 3.4)) % 1
    ringMat.uniforms.uPhase.value = STILL ? 0.55 : s.phase
    ringMat.uniforms.uPower.value = alarm * (STILL ? 0.7 : 1)
    ;(ringMat.uniforms.uColor.value as Color).set(status === 'degraded' ? HEALTH_COLOR.degraded : HEALTH_COLOR.failing)
    if (ring.current) ring.current.visible = alarm > 0.02
  })

  return (
    <group position={at}>
      <mesh
        ref={body}
        geometry={shape.geo}
        material={mat}
        position-y={shape.h / 2}
        onPointerOver={(e) => {
          e.stopPropagation()
          setHover(service.id)
        }}
        onPointerOut={() => setHover(null)}
      />
      <mesh ref={ring} geometry={RING_GEO} material={ringMat} rotation-x={-Math.PI / 2} position-y={0.03} scale={5.6} />
      <ServiceLabel service={service} />
    </group>
  )
}

function ServiceLabel({ service }: { service: Service }) {
  const health = useStore((s) => s.run?.health[service.id])
  const seen = useStore((s) => (s.run ? !!s.run.seen[service.id] : true))
  const running = useStore((s) => !!s.run)
  const hover = useStore((s) => s.hover === service.id)
  const tasks = useStore((s) => s.run?.tasks)
  const here = useMemo(() => (tasks ?? []).filter((t) => t.service === service.id && t.status !== 'cancelled'), [tasks, service.id])
  const status = health?.status ?? 'ok'
  return (
    <Html portal={PORTAL} position={[0, 0, 1.95]} center zIndexRange={[20, 0]} className="svc-wrap">
      <div className={`svc ${status} ${seen ? 'seen' : 'unseen'} ${hover ? 'hover' : ''}`}>
        <span className="name">{service.label}</span>
        {running && status !== 'ok' && health && (
          <span className="vital">{health.error_rate >= 1 ? `${health.error_rate.toFixed(0)}% errors` : `${Math.round(health.latency_p95)} ms`}</span>
        )}
        {here.length > 0 && (
          <div className="flags">
            {here.slice(-5).map((t) => (
              <Flag key={t.id} task={t} />
            ))}
          </div>
        )}
        {hover && <span className="about">{service.about}</span>}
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
  return (
    <group position-y={0.02}>
      {pairs.map((p) => (
        <Edge key={`${p.from}>${p.to}`} from={p.from} to={p.to} a={pos.get(p.from)!} b={pos.get(p.to)!} />
      ))}
    </group>
  )
}

function Edge({ from, to, a, b }: { from: string; to: string; a: Vector3; b: Vector3 }) {
  // A dependency carries trouble when the thing depended on is unhealthy and so is its user.
  const hot = useStore((s) => {
    const h = s.run?.health
    return !!h && !!h[to] && !!h[from] && h[to].status !== 'ok' && h[from].status !== 'ok'
  })
  const lit = useStore((s) => (s.run ? !!s.run.seen[from] && !!s.run.seen[to] : true))
  const running = useStore((s) => !!s.run)
  const ref = useRef<{ material: { dashOffset: number } }>(null)
  useFrame((_, dt) => {
    if (hot && ref.current && !STILL) ref.current.material.dashOffset += dt * 1.6
  })
  // Trouble travels from the dependency towards whoever uses it.
  const points = useMemo(() => [b.clone(), a.clone()], [a, b])
  return (
    <Line
      ref={ref as never}
      points={points}
      color={hot ? HEALTH_COLOR.failing : lit ? (running ? '#4a5d86' : '#2c3a5a') : '#17203a'}
      lineWidth={hot ? 1.8 : lit ? 1.2 : 0.9}
      dashed={hot}
      dashSize={0.5}
      gapSize={0.38}
      transparent
      opacity={hot ? 0.95 : 1}
    />
  )
}

// ---- the knowledge base and the desk ------------------------------------------------------------

function Library() {
  const kb = useStore((s) => s.kb)
  const docs = useStore((s) => s.run?.docs)
  const opened = docs ? Object.keys(docs).length : 0
  const per = 9
  return (
    <group position={LIB}>
      <mesh position={[0, 0.06, 0]}>
        <boxGeometry args={[4.2, 0.12, 2.9]} />
        <meshBasicMaterial color="#141c2e" />
      </mesh>
      {kb.map((d, i) => {
        const row = Math.floor(i / per)
        const lit = !!docs?.[d.id]
        const h = 0.9 + ((i * 7) % 5) * 0.09
        return (
          <mesh key={d.id} position={[-1.6 + (i % per) * 0.4, 0.12 + h / 2, -0.9 + row * 0.9]}>
            <boxGeometry args={[0.26, h, 0.6]} />
            <meshBasicMaterial color={lit ? '#9a86d6' : '#27324d'} />
          </mesh>
        )
      })}
      <Html portal={PORTAL} position={[0, 0, 2.3]} center zIndexRange={[20, 0]} className="svc-wrap">
        <div className="svc seen place">
          <span className="name">Knowledge base</span>
          <span className="vital quiet">
            {kb.length} documents{docs ? `, ${opened} opened` : ''}
          </span>
        </div>
      </Html>
    </group>
  )
}

function Desk() {
  const active = useStore((s) => (s.run ? s.run.agents.commander.state !== 'idle' : false))
  return (
    <group position={DESK}>
      <mesh position-y={0.2}>
        <cylinderGeometry args={[1.5, 1.7, 0.4, 6]} />
        <meshBasicMaterial color={active ? '#6b5a2a' : '#1c2436'} />
      </mesh>
      <Html portal={PORTAL} position={[0, 0, 2.1]} center zIndexRange={[20, 0]} className="svc-wrap">
        <div className="svc seen place">
          <span className="name">Commander's desk</span>
        </div>
      </Html>
    </group>
  )
}

// ---- the lights --------------------------------------------------------------------------------

const CONE = new CylinderGeometry(0.02, 1, 1, 48, 1, true).translate(0, -0.5, 0)
const DOWN = new Vector3(0, -1, 0)

function Beam({ id, pos }: { id: AgentId; pos: Map<string, Vector3> }) {
  const cone = useRef<Mesh>(null)
  const pool = useRef<Group>(null)
  const color = AGENTS[id].color
  const s = useRef({
    at: (spot(id === 'commander' ? 'desk' : id === 'librarian' ? 'lib' : null, pos) ?? new Vector3(RIGS[id].x * 0.5, 0, 2)).clone(),
    vel: new Vector3(),
    power: { x: 0, v: 0 },
    flash: { x: 0, v: 0 },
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
  const dir = useMemo(() => new Vector3(), [])

  useFrame((_, dt) => {
    const { run } = useStore.getState()
    const st = s.current
    const agent = run?.agents[id]
    const gate = run?.approvals.find((a) => a.status === 'pending')
    const gateAt = gate?.service ? pos.get(gate.service) : null

    let want = agent ? spot(agent.target, pos) : null
    let power = agent && agent.state !== 'idle' && want ? 1 : 0
    // While a decision is waiting, every light turns to the service in question.
    if (gateAt && id !== 'commander') {
      if (!want || power === 0) power = 0.62
      want = gateAt
      if (gate?.by === id) power = 1.25
    }
    if (want) {
      if (STILL) st.at.copy(want)
      else smooth(st.at, want, st.vel, 0.55, Math.min(dt, 0.2))
    }
    const lit = go(st.power, power, 0.45, dt)
    // Each tool call makes the light swell briefly.
    if (agent && agent.calls !== st.calls) {
      st.calls = agent.calls
      st.hold = 0.22
    }
    st.hold = Math.max(0, st.hold - dt)
    const flash = STILL ? 0 : go(st.flash, st.hold > 0 ? 1 : 0, 0.22, dt)
    live.beam[id].at.copy(st.at)
    live.beam[id].power = lit

    const breathe = STILL ? 1 : 0.94 + 0.06 * Math.sin(live.time * 1.7 + RIGS[id].x)
    beamMat.uniforms.uPower.value = lit * breathe
    beamMat.uniforms.uTime.value = live.time
    beamMat.uniforms.uFlash.value = flash
    poolMat.uniforms.uPower.value = lit * breathe
    poolMat.uniforms.uFlash.value = flash
    if (cone.current) {
      dir.copy(st.at).sub(RIGS[id])
      const len = dir.length()
      st.quat.setFromUnitVectors(DOWN, dir.normalize())
      cone.current.quaternion.copy(st.quat)
      cone.current.scale.set(1.75, len, 1.75)
      cone.current.visible = lit > 0.01
    }
    if (pool.current) {
      pool.current.position.set(st.at.x, 0.04, st.at.z)
      pool.current.visible = lit > 0.01
    }
  })

  return (
    <>
      <mesh ref={cone} geometry={CONE} material={beamMat} position={RIGS[id]} renderOrder={5} />
      <group ref={pool}>
        <mesh geometry={RING_GEO} material={poolMat} rotation-x={-Math.PI / 2} scale={5.4} renderOrder={4} />
        <AgentTag id={id} />
      </group>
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
    <Html portal={PORTAL} position={[0, 1.7, 0]} zIndexRange={[60, 30]} className="tag-wrap">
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

function Rig({ pos }: { pos: Map<string, Vector3> }) {
  const camera = useThree((s) => s.camera)
  const size = useThree((s) => s.size)
  const look = useRef(new Vector3(-1.3, 0, 0.2))
  const lookVel = useRef(new Vector3())
  const drift = useRef({ x: 0, v: 0 })
  const zoom = useRef({ x: 1, v: 0 })
  const home = useMemo(() => new Vector3(-1.3, 0, 0.2), [])
  const start = useMemo(() => new Vector3(-7.4, 0, 0.5), [])
  const aim = useMemo(() => new Vector3(), [])
  useFrame((state, dt) => {
    if (!STILL) live.time += dt // nothing drifts when motion is reduced
    const { run } = useStore.getState()
    const gate = run?.approvals.find((a) => a.status === 'pending')
    const focus = gate?.service ? pos.get(gate.service) : null
    go(live.dim, focus ? 0.5 : 1, 0.6, dt)
    // Narrow windows pull the camera back so the whole floor stays in view between the side sheets.
    const free = Math.max(size.width - 740, 360)
    const pull = Math.min(Math.max(1120 / free, 0.9), 2.4) * (size.height < 760 ? 1.08 : 1)
    const sway = STILL ? 0 : Math.sin(live.time * 0.13) * 0.07
    const rest = run ? home : start
    // A panel covers the lower half during a decision and at the end of a run, so the floor is
    // framed above it: the service in question for a decision, the whole floor at the end.
    let want = rest
    if (focus) want = aim.set(focus.x * 0.4 + rest.x * 0.6, 0, focus.z + 12)
    else if (run?.outcome) want = aim.set(rest.x, 0, rest.z + 10.5)
    if (STILL) look.current.copy(want)
    else smooth(look.current, want, lookVel.current, 1.1, Math.min(dt, 0.2))
    const dist = go(zoom.current, focus ? 0.94 : run ? (run.outcome ? 1.12 : 1) : 1.12, 0.9, dt) * pull
    const lean = STILL ? 0 : go(drift.current, state.pointer.x * 0.9, 0.6, dt)
    camera.position.set(look.current.x + Math.sin(sway) * 34 * dist + lean, 30 * dist, Math.cos(sway) * 28 * dist + 3)
    camera.lookAt(look.current.x, 0, look.current.z + 1.2 * pull)
  })
  return null
}

function TierLabels() {
  return (
    <>
      {(Object.keys(TIER_Z) as (keyof typeof TIER_Z)[]).map((tier) => (
        <Html portal={PORTAL} key={tier} position={[TIER_X, 0, TIER_Z[tier]]} center zIndexRange={[10, 0]} className="svc-wrap">
          <span className="tier">{TIER_LABEL[tier]}</span>
        </Html>
      ))}
    </>
  )
}

/** A white ring spreads from a service when an approved change lands on it. */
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
        uniforms: { uColor: { value: new Color('#ffffff') }, uPhase: { value: 1 }, uPower: { value: 0 } },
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
    ;(mat.uniforms.uColor.value as Color).set(action.accepted ? '#ffffff' : HEALTH_COLOR.degraded)
  }, [action, pos, mat])
  useFrame((_, dt) => {
    const u = mat.uniforms
    if (u.uPhase.value < 1) u.uPhase.value = STILL ? 1 : Math.min(1, u.uPhase.value + dt / 2)
    if (mesh.current) mesh.current.visible = u.uPhase.value < 1
  })
  return <mesh ref={mesh} geometry={RING_GEO} material={mat} rotation-x={-Math.PI / 2} scale={22} />
}

export default function Scene() {
  const system = useStore((s) => s.system)
  const pos = useMemo(() => (system ? place(system) : new Map<string, Vector3>()), [system])
  return (
    <div className="scene">
      <div className="labels" ref={(el) => void (labels.current = el)} />
      <Canvas
        flat
        dpr={[1, 1.5]}
        camera={{ fov: 30, near: 0.5, far: 300, position: [0, 30, 31] }}
        gl={{ antialias: true, powerPreference: 'high-performance' }}
      >
        <color attach="background" args={['#04060b']} />
        <Rig pos={pos} />
        <Floor pos={pos} />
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
            {AGENT_IDS.map((id) => (
              <Beam key={id} id={id} pos={pos} />
            ))}
          </>
        )}
        <EffectComposer multisampling={4}>
          <Bloom mipmapBlur intensity={0.85} luminanceThreshold={0.62} luminanceSmoothing={0.25} radius={0.7} />
        </EffectComposer>
      </Canvas>
    </div>
  )
}
