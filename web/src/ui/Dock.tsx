// Bottom of the screen: the crew, and above them whatever is waiting on the human.

import { AnimatePresence, motion } from 'motion/react'
import { useEffect, useState } from 'react'
import { AGENTS } from '../lib/agents'
import { compact, describeAction, hhmm, minutesBetween, nameOf, paramList, plural } from '../lib/format'
import { useStore } from '../store'
import { AGENT_IDS } from '../types'
import type { Approval, Question, RunState } from '../types'
import { AgentName, Cite, Icon, Matrix } from './bits'

const EASE = [0.45, 0, 0.2, 1] as const

function Crew({ run }: { run: RunState }) {
  const setHover = useStore((s) => s.setHover)
  const services = useStore((s) => s.system?.services)
  return (
    <ul className="crew" aria-label="The crew">
      {AGENT_IDS.map((id) => {
        const a = run.agents[id]
        const on = a.state !== 'idle'
        const where = a.target && services?.some((s) => s.id === a.target) ? a.target : null
        return (
          <li
            key={id}
            className={`member ${on ? 'on' : ''} ${a.state}`}
            style={{ ['--c' as string]: AGENTS[id].color }}
            onMouseEnter={() => where && setHover(where)}
            onMouseLeave={() => where && setHover(null)}
          >
            <div className="member-head">
              <b>{AGENTS[id].name}</b>
              {a.state === 'thinking' && <Matrix />}
              {a.state === 'waiting' && <Icon name="wait" />}
            </div>
            <p className="doing">{on ? a.doing || 'thinking' : AGENTS[id].role}</p>
            <p className="where">
              {on ? [a.task, where ? nameOf(where) : a.target === 'lib' ? 'Knowledge base' : null].filter(Boolean).join('  ') || 'at the desk' : `${plural(a.calls, 'tool call')}`}
            </p>
          </li>
        )
      })}
    </ul>
  )
}

function Ask({ q, readOnly }: { q: Question; readOnly: boolean }) {
  const answer = useStore((s) => s.answer)
  const [text, setText] = useState('')
  const [sent, setSent] = useState(false)
  const send = (value: string) => {
    if (!value.trim() || sent) return
    setSent(true)
    void answer(q.id, value.trim())
  }
  return (
    <div className="turn ask">
      <div className="turn-head">
        <AgentName id="commander" />
        <span>needs an answer before planning further</span>
      </div>
      <h2>{q.question}</h2>
      {q.why && <p className="why">{q.why}</p>}
      {readOnly ? (
        <p className="replay-note">Replay: the person on call answers next.</p>
      ) : (
        <>
          {q.options?.length > 0 && (
            <div className="options">
              {q.options.map((o) => (
                <button key={o} type="button" className="btn" disabled={sent} onClick={() => send(o)}>
                  {o}
                </button>
              ))}
            </div>
          )}
          <form
            className="say"
            onSubmit={(e) => {
              e.preventDefault()
              send(text)
            }}
          >
            <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Or answer in your own words (say so if you do not know)" aria-label="Your answer" autoFocus />
            <button type="submit" className="btn primary" disabled={sent || !text.trim()}>
              Answer
            </button>
          </form>
        </>
      )}
    </div>
  )
}

function parse(value: string): unknown {
  try {
    return JSON.parse(value)
  } catch {
    return value
  }
}

function Gate({ a, readOnly }: { a: Approval; readOnly: boolean }) {
  const decide = useStore((s) => s.decide)
  const actions = useStore((s) => s.system?.actions)
  const [mode, setMode] = useState<'view' | 'edit' | 'reject'>('view')
  const [note, setNote] = useState('')
  const [params, setParams] = useState<Record<string, string>>(() =>
    Object.fromEntries(Object.entries(a.params ?? {}).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)])),
  )
  const [sent, setSent] = useState(false)
  const isUpdate = a.kind === 'status_update'
  const keys = Object.keys(params)
  const edited = Object.fromEntries(Object.entries(params).map(([k, v]) => [k, isUpdate ? v : parse(v)]))
  const go = (decision: 'approved' | 'modified' | 'rejected') => {
    if (sent) return
    setSent(true)
    void decide(a.id, decision, decision === 'modified' ? edited : undefined, note.trim())
  }
  return (
    <div className="turn gate">
      <div className="turn-head">
        <AgentName id={a.by} />
        <span>{isUpdate ? 'wants to post a status update' : 'wants to change the system'}. Nothing happens until you decide.</span>
      </div>
      <h2>
        {isUpdate ? `Post to ${String(a.params?.audience ?? 'the status page')}` : describeAction(a.action, a.service, edited)}
        {!isUpdate && paramList(edited).length > 0 && <span className="params num">{paramList(edited).join('   ')}</span>}
      </h2>
      {!isUpdate && actions?.[a.action] && <p className="why">{actions[a.action].replace(/\s*params:.*$/, '')}</p>}
      {isUpdate && mode !== 'edit' && <p className="draft">{String(a.params?.text ?? '')}</p>}
      <dl className="case">
        <div>
          <dt>Why</dt>
          <dd>{a.rationale || 'No reason given.'}</dd>
        </div>
        {!isUpdate && (
          <>
            <div>
              <dt>Risk</dt>
              <dd>{a.risk || 'Not stated.'}</dd>
            </div>
            <div>
              <dt>How to undo</dt>
              <dd>{a.rollback_plan || 'Not stated.'}</dd>
            </div>
          </>
        )}
      </dl>
      {a.refs.length > 0 && (
        <div className="cites">
          <span className="rests">Rests on</span>
          {a.refs.map((r) => (
            <Cite key={r} id={r} />
          ))}
        </div>
      )}
      {mode === 'edit' && (
        <div className="edit">
          {keys.map((k) =>
            k === 'text' ? (
              <label key={k}>
                <span>{k}</span>
                <textarea rows={3} value={params[k]} onChange={(e) => setParams({ ...params, [k]: e.target.value })} />
              </label>
            ) : (
              <label key={k}>
                <span className="num">{k}</span>
                <input value={params[k]} onChange={(e) => setParams({ ...params, [k]: e.target.value })} />
              </label>
            ),
          )}
        </div>
      )}
      {mode !== 'view' && (
        <label className="note">
          <span>{mode === 'reject' ? 'Tell the crew why. They will re-plan around it.' : 'Note for the crew (optional)'}</span>
          <input value={note} onChange={(e) => setNote(e.target.value)} autoFocus placeholder={mode === 'reject' ? 'For example: no rollbacks tonight, the release has a database change' : ''} />
        </label>
      )}
      {readOnly ? (
        <p className="replay-note">Replay: the decision made at the time follows.</p>
      ) : mode === 'view' ? (
        <div className="actions">
          <button type="button" className="btn primary" disabled={sent} onClick={() => go('approved')}>
            Approve
          </button>
          {keys.length > 0 && (
            <button type="button" className="btn" disabled={sent} onClick={() => setMode('edit')}>
              Edit first
            </button>
          )}
          <button type="button" className="btn danger" disabled={sent} onClick={() => setMode('reject')}>
            Reject
          </button>
        </div>
      ) : (
        <div className="actions">
          <button type="button" className={`btn ${mode === 'reject' ? 'danger' : 'primary'}`} disabled={sent} onClick={() => go(mode === 'reject' ? 'rejected' : 'modified')}>
            {mode === 'reject' ? 'Reject it' : 'Approve with my changes'}
          </button>
          <button type="button" className="btn ghost" disabled={sent} onClick={() => setMode('view')}>
            Back
          </button>
        </div>
      )}
    </div>
  )
}

function Say() {
  const say = useStore((s) => s.say)
  const [text, setText] = useState('')
  return (
    <form
      className="say bar"
      onSubmit={(e) => {
        e.preventDefault()
        if (!text.trim()) return
        void say(text.trim())
        setText('')
      }}
    >
      <input
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder="Tell the crew something new: a constraint, a correction, a change of goal"
        aria-label="Message to the crew"
      />
      <button type="submit" className="btn" disabled={!text.trim()}>
        Send
      </button>
    </form>
  )
}

function Debrief({ run }: { run: RunState }) {
  const openDoc = useStore((s) => s.openDoc)
  const leave = useStore((s) => s.leave)
  const d = run.debrief
  const ok = run.outcome === 'resolved' || run.outcome === 'mitigated'
  const decisions = d ? Object.values(d.approvals).reduce((x, y) => x + y, 0) : 0
  const start = run.feed[0]?.clock ?? run.clock
  const head =
    run.outcome === 'resolved'
      ? `Resolved in ${plural(d?.incident_minutes ?? minutesBetween(start, run.clock), 'incident minute')}`
      : run.outcome === 'mitigated'
        ? `Contained in ${plural(d?.incident_minutes ?? minutesBetween(start, run.clock), 'incident minute')}; the cause is outside our system`
        : run.outcome === 'handed_over'
          ? 'Handed over to you'
        : run.outcome === 'stopped'
          ? 'Stopped'
          : 'The run could not continue'
  return (
    <div className={`turn debrief ${ok ? 'ok' : 'not'}`}>
      <h2>{head}</h2>
      <p className="why">{run.resolved?.summary || run.summary}</p>
      {run.needs && <p className="needs">{run.needs}</p>}
      <dl className="case">
        {run.resolved && (
          <>
            <div>
              <dt>The crew's root cause</dt>
              <dd>{run.resolved.root_cause}</dd>
            </div>
            <div>
              <dt>The fix</dt>
              <dd>{run.resolved.fix}</dd>
            </div>
          </>
        )}
        {run.truth && (
          <div>
            <dt>What was actually wrong</dt>
            <dd>{run.truth.root_cause}</dd>
          </div>
        )}
      </dl>
      {d && (
        <ul className="stats">
          <li><b>{d.plan_revisions}</b> plan versions</li>
          <li><b>{d.tool_calls}</b> tool calls{d.tool_failures > 0 && `, ${d.tool_failures} failed`}</li>
          <li><b>{d.findings_verified}/{d.findings}</b> findings sourced</li>
          <li><b>{decisions}</b> {decisions === 1 ? 'decision' : 'decisions'} by you</li>
          <li><b>{d.model_calls}</b> model calls</li>
          <li><b>{compact(d.tokens_in + d.tokens_out)}</b> tokens</li>
        </ul>
      )}
      <div className="actions">
        {run.writeup && (
          <button type="button" className="btn primary" onClick={() => openDoc('writeup')}>
            Read the write-up
          </button>
        )}
        <button type="button" className="btn" onClick={leave}>
          Back to incidents
        </button>
      </div>
    </div>
  )
}

export default function Dock() {
  const run = useStore((s) => s.run)!
  const mode = useStore((s) => s.mode)
  const readOnly = mode !== 'live'
  const question = run.questions.find((q) => !q.answer)
  const approval = run.approvals.find((a) => a.status === 'pending')
  const [last, setLast] = useState<{ clock: string; text: string } | null>(null)
  // Show the human's latest message for a moment so it is clear it was heard.
  useEffect(() => {
    const note = run.humanNotes[run.humanNotes.length - 1]
    if (!note) return
    setLast(note)
    const t = setTimeout(() => setLast(null), 9000)
    return () => clearTimeout(t)
  }, [run.humanNotes])

  const key = run.outcome ? 'debrief' : approval ? approval.id : question ? question.id : 'none'
  return (
    <div className="dock">
      <AnimatePresence mode="wait" initial={false}>
        {key !== 'none' && (
          <motion.div
            key={key}
            initial={{ opacity: 0, y: 14 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 8 }}
            transition={{ duration: 0.42, ease: EASE }}
          >
            {run.outcome ? <Debrief run={run} /> : approval ? <Gate a={approval} readOnly={readOnly} /> : question ? <Ask q={question} readOnly={readOnly} /> : null}
          </motion.div>
        )}
      </AnimatePresence>
      {last && key === 'none' && (
        <p className="heard">
          <span className="num">{hhmm(last.clock)}</span> You told the crew: {last.text}
        </p>
      )}
      {!run.outcome && key === 'none' && !readOnly && <Say />}
      <Crew run={run} />
    </div>
  )
}
