// Left sheet: the leading theory, the plan as it grows and changes, and the health of the system.

import { useEffect, useMemo, useRef, useState } from 'react'
import { AGENTS, HEALTH_COLOR } from '../lib/agents'
import { describeAction, hhmm, nameOf, rankTheories } from '../lib/format'
import { useStore } from '../store'
import type { Health, RunState, Task } from '../types'
import { AgentName, Fold, Icon, Matrix } from './bits'

const STATUS: Record<Task['status'], string> = {
  pending: 'queued',
  running: 'working',
  waiting: 'waiting for you',
  done: 'done',
  failed: 'failed',
  blocked: 'blocked',
  cancelled: 'cancelled',
}

function Theory({ run }: { run: RunState }) {
  const ranked = rankTheories(run.hypotheses)
  const lead = ranked[0]
  if (!lead) return <p className="quiet">No theory yet. The Commander forms one once the first facts are in.</p>
  const pct = Math.round(lead.confidence * 100)
  return (
    <div className="theory">
      <Fold className="statement" text={lead.statement} lines={4} />
      <div className="confidence">
        <span className="conf-word">Confidence</span>
        <div className="meter" role="img" aria-label={`Confidence ${pct} percent`}>
          <i style={{ transform: `scaleX(${pct / 100})` }} />
        </div>
        <b className="pct num">
          {pct}
          <small>%</small>
        </b>
      </div>
      {ranked.length > 1 && (
        <div className="rivals">
          <h3>Other theories</h3>
          <ul>
            {ranked.slice(1).map((h) => (
              <li key={h.id} className={h.status}>
                <span className="hid">{h.id}</span>
                <span className="rival-state">{h.status === 'rejected' ? 'ruled out' : `${Math.round(h.confidence * 100)}% confidence`}</span>
                <Fold className="rival-text" text={h.statement} lines={2} />
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}

function TaskRow({ task }: { task: Task }) {
  const [open, setOpen] = useState(false)
  const setHover = useStore((s) => s.setHover)
  const active = task.status === 'running' || task.status === 'waiting'
  const color = AGENTS[task.owner].color
  // A finished task folds down to its title, so the live part of the plan stays in view.
  const folded = !open && (task.status === 'done' || task.status === 'cancelled')
  return (
    <li
      data-task={task.id}
      className={`task ${task.status} ${active ? 'active' : ''} ${folded ? 'folded' : ''}`}
      style={{ ['--c' as string]: color }}
      onMouseEnter={() => task.service && setHover(task.service)}
      onMouseLeave={() => task.service && setHover(null)}
    >
      <button type="button" className="task-head" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span className="tid">{task.id}</span>
        <span className="title">{task.title}</span>
        <span className="state">
          {task.status === 'running' ? (
            <Matrix color={color} />
          ) : (
            <Icon name={task.status === 'done' ? 'check' : task.status === 'waiting' ? 'wait' : task.status === 'pending' ? 'dot' : task.status === 'cancelled' ? 'block' : 'cross'} />
          )}
        </span>
      </button>
      {!folded && (
        <div className="task-meta">
          <AgentName id={task.owner} />
          {task.service && <span className="where">{nameOf(task.service)}</span>}
          {task.depends_on.length > 0 && <span className="num">after {task.depends_on.join(' ')}</span>}
          <span className="status-word">{STATUS[task.status]}</span>
        </div>
      )}
      {open && task.detail && <p className="task-detail">{task.detail}</p>}
      {!open && active && task.detail && <Fold className="task-detail" text={task.detail} lines={2} />}
      {task.result && (open || (task.status !== 'done' && task.status !== 'cancelled')) && <Fold className="task-result" text={task.result} lines={open ? 40 : 2} />}
      {task.status === 'cancelled' && open && task.reason && <p className="task-result">{task.reason}</p>}
    </li>
  )
}

function reading(h: Health) {
  if (h.status === 'ok') return 'ok'
  return h.error_rate >= 1 ? `${h.error_rate.toFixed(0)}% errors` : `${Math.round(h.latency_p95)} ms`
}

function HealthBlock({ run }: { run: RunState }) {
  const labels = useStore((s) => s.system?.services)
  const setHover = useStore((s) => s.setHover)
  const rows = useMemo(
    () =>
      (labels ?? [])
        .map((s) => ({ s, h: run.health[s.id], hist: run.history[s.id] ?? [] }))
        .filter((r) => r.h && (r.h.status !== 'ok' || r.hist.some((v) => v > 0.2)))
        .sort((a, b) => Math.max(...b.hist, 0) - Math.max(...a.hist, 0))
        .slice(0, 6),
    [labels, run.health, run.history],
  )
  const total = labels?.length ?? 0
  const bad = Object.values(run.health).filter((h) => h.status !== 'ok').length
  return (
    <section className="health">
      <header>
        <h2>System health</h2>
        <span className={bad ? 'some-bad' : ''}>{bad ? `${bad} of ${total} unhealthy` : `all ${total} healthy`}</span>
      </header>
      {rows.length === 0 && <p className="quiet">Nothing has been unhealthy in the last 40 minutes.</p>}
      {rows.map(({ s, h, hist }) => (
        <div key={s.id} className="hrow" onMouseEnter={() => setHover(s.id)} onMouseLeave={() => setHover(null)}>
          <span className="hname">{s.label}</span>
          <span className="heat" role="img" aria-label={`${s.label} over the last 40 minutes, now ${reading(h)}`}>
            {hist.map((v, i) => (
              <i key={i} style={{ background: v < 0.12 ? '#1a233b' : v < 0.5 ? HEALTH_COLOR.degraded : HEALTH_COLOR.failing, opacity: v < 0.12 ? 1 : 0.45 + Math.min(v, 1) * 0.55 }} />
            ))}
          </span>
          <span className={`hnow ${h.status}`}>{reading(h)}</span>
        </div>
      ))}
      {rows.length > 0 && <p className="axis">40 min ago<span>now</span></p>}
    </section>
  )
}

export default function PlanSheet() {
  const run = useStore((s) => s.run)!
  const live = run.tasks.filter((t) => t.status !== 'cancelled')
  const done = live.filter((t) => t.status === 'done').length
  const revision = run.changes.length ? run.changes[run.changes.length - 1].revision : 0
  // What the human has told the crew so far: messages and the reasons given with rejections.
  const orders = [
    ...run.humanNotes,
    ...run.approvals.filter((a) => a.status === 'rejected').map((a) => ({ clock: a.clock, text: `Rejected "${a.kind === 'status_update' ? 'post a status update' : describeAction(a.action, a.service, a.params ?? {})}"${a.note ? `: ${a.note}` : ''}` })),
  ].sort((a, b) => a.clock.localeCompare(b.clock))
  // Tasks grouped under the plan version that introduced them, so each re-plan is visible.
  const groups = useMemo(() => {
    const out: { revision: number; tasks: Task[] }[] = []
    for (const t of run.tasks) {
      const g = out.find((x) => x.revision === t.revision)
      if (g) g.tasks.push(t)
      else out.push({ revision: t.revision, tasks: [t] })
    }
    return out.sort((a, b) => a.revision - b.revision)
  }, [run.tasks])

  // Keep the live part of the plan in view: the task being worked on, or the newest re-plan.
  const scroller = useRef<HTMLDivElement>(null)
  const ranked = rankTheories(run.hypotheses)
  const verdict = ranked[0] ? [...run.challenges].reverse().find((c) => c.hypothesis === ranked[0].id) : undefined
  const focus = run.tasks.find((t) => t.status === 'waiting')?.id ?? run.tasks.find((t) => t.status === 'running')?.id ?? null
  useEffect(() => {
    const box = scroller.current
    if (!box) return
    const el = (focus && box.querySelector(`[data-task="${focus}"]`)) || box.querySelector('.rev:last-child')
    const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    el?.scrollIntoView({ block: 'nearest', behavior: calm ? 'auto' : 'smooth' })
  }, [focus, revision, run.tasks.length])

  return (
    <aside className="sheet left" aria-label="Plan">
      <section className="block theory-block">
        <header>
          <h2>
            Leading theory
            {ranked[0] && (
              <span className="hid" title="Theories are numbered in the order the crew formed them. Findings and the Skeptic's verdicts refer to them by this number.">
                {ranked[0].id}
              </span>
            )}
          </h2>
          {ranked[0] && <span className={`verdict ${verdict?.verdict ?? 'none'}`}>{verdict ? `Skeptic: ${verdict.verdict}` : 'Not yet challenged'}</span>}
        </header>
        <Theory run={run} />
      </section>

      <section className="block grow">
        <header>
          <h2>Plan</h2>
          <span className="plan-count">
            {revision ? <b className="num">v{revision}</b> : 'no plan yet'}
            {live.length > 0 && (
              <>
                <b className="num">
                  {done}/{live.length}
                </b>{' '}
                done
              </>
            )}
          </span>
        </header>
        {live.length > 0 && (
          <div className="strip" role="img" aria-label={`${done} of ${live.length} tasks done`}>
            {live.map((t) => (
              <i key={t.id} className={t.status} style={{ ['--c' as string]: AGENTS[t.owner].color }} title={`${t.id}: ${t.title}`} />
            ))}
          </div>
        )}
        {run.assessment && (
          <div className="reading">
            <h3>The Commander's reading</h3>
            <Fold text={run.assessment} lines={2} />
          </div>
        )}
        {orders.length > 0 && (
          <div className="orders">
            <h3>Your instructions</h3>
            <ul>
              {orders.map((o, i) => (
                <li key={i}>
                  <span className="num">{hhmm(o.clock)}</span>
                  <Fold text={o.text} lines={2} />
                </li>
              ))}
            </ul>
          </div>
        )}
        <div className="scroll" ref={scroller}>
          {groups.length === 0 && <p className="quiet">The Commander is reading the page.</p>}
          {groups.map((g) => {
            const change = run.changes.find((c) => c.revision === g.revision)
            const cancelled = change?.cancelled ?? []
            return (
              <div key={g.revision} className="rev">
                <div className={`rev-head ${g.revision > 1 ? 'replan' : ''}`}>
                  <span>
                    {g.revision > 1 ? `Re-plan v${g.revision}` : 'First plan'}
                    {change && <i className="num">{hhmm(change.clock)}</i>}
                  </span>
                  {change?.byHuman && <span className="by-human">after your message</span>}
                </div>
                {change?.reason && <Fold className="rev-why" text={`${change.reason}${cancelled.length > 0 ? ` Dropped ${cancelled.join(', ')}.` : ''}`} lines={2} />}
                <ul>
                  {g.tasks.map((t) => (
                    <TaskRow key={t.id} task={t} />
                  ))}
                </ul>
              </div>
            )
          })}
        </div>
      </section>

      <HealthBlock run={run} />
    </aside>
  )
}
