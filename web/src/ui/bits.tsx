// Small pieces shared by the panels.

import { useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { AGENTS } from '../lib/agents'
import { findingTitle, theoryTitle } from '../lib/format'
import { useStore } from '../store'
import { AGENT_IDS } from '../types'
import type { AgentId } from '../types'

export function AgentName({ id, plain }: { id: AgentId; plain?: boolean }) {
  return (
    <span className="agent-name" style={{ color: plain ? undefined : AGENTS[id].color }}>
      <i style={{ background: AGENTS[id].color }} />
      {AGENTS[id].name}
    </span>
  )
}

// Readings (21%, 3000 ms, 21:05, v7.4.0) and names of things in the system (bulk_reserve_v2,
// checkout-api) are what the eye looks for in a finding, so they are set apart from the sentence.
const MARK =
  /(\bv?\d+(?:[.:,]\d+)*(?:\s?(?:%|ms|s|x|k|min|minutes?|seconds?|hours?|replicas?|errors?)\b|%)?|\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b|\b[a-z]+(?:-[a-z0-9]+)*-(?:api|db|web|worker|cache|queue|index|gateway)\b)/gi

export function Emph({ text }: { text: string }) {
  // split() with one capture group puts every match at an odd index.
  const parts = text.split(MARK)
  return (
    <>
      {parts.map((part, i) =>
        i % 2 ? (
          /^v?\d/i.test(part) ? (
            <b key={i} className="fig">
              {part}
            </b>
          ) : (
            <code key={i} className="tok">
              {part}
            </code>
          )
        ) : (
          part
        ),
      )}
    </>
  )
}

/**
 * A paragraph cut to a few lines. When there is more, its last line fades out under a "More"
 * button; the button (or a click anywhere on the paragraph) opens it, and "Less" closes it.
 */
export function Fold({ text, lines = 3, className = '' }: { text: string; lines?: number; className?: string }) {
  const ref = useRef<HTMLSpanElement>(null)
  const [open, setOpen] = useState(false)
  const [long, setLong] = useState(false)
  useLayoutEffect(() => {
    const el = ref.current
    if (el && !open) setLong(el.scrollHeight > el.clientHeight + 2)
  }, [text, open, lines])
  const can = long || open
  return (
    <p className={`fold ${open ? 'open' : ''} ${can ? 'long' : ''} ${className}`} style={{ ['--lines' as string]: lines }} onClick={can ? () => setOpen(!open) : undefined}>
      <span ref={ref} className="fold-text">
        <Emph text={text} />
      </span>
      {can && (
        <button
          type="button"
          className="fold-more"
          aria-expanded={open}
          onClick={(e) => {
            e.stopPropagation()
            setOpen(!open)
          }}
        >
          {open ? 'Less' : 'More'}
          <Icon name="more" />
        </button>
      )}
    </p>
  )
}

/** A citation chip. Opens the source it points to, when the crew actually fetched one. */
export function Cite({ id }: { id: string }) {
  const known = useStore((s) => !!s.run?.sources[id])
  // What a bare E3 or H1 stands for: the finding's claim or the theory's statement.
  const plain = useStore((s) =>
    id.startsWith('H') ? theoryTitle(s.run?.hypotheses ?? [], id) : findingTitle(s.run?.evidence ?? [], id),
  )
  const openDoc = useStore((s) => s.openDoc)
  const label = id.replace(/^KB:/, '')
  // Findings (E3) and theories (H1) are the crew's own; there is no document behind them to open.
  if (/^[EH]\d+$/.test(id))
    return (
      <span className="cite plain" title={plain}>
        {id}
      </span>
    )
  if (!known)
    return (
      <span className="cite missing" title="Nobody on the crew fetched this source">
        {label}
      </span>
    )
  return (
    <button type="button" className={`cite ${id.startsWith('KB:') ? 'kb' : ''}`} onClick={() => openDoc(id)} title="Open this source">
      {label}
    </button>
  )
}

/** Shown in place of the floor until it is ready: one light per agent, coming on in turn. */
export function SceneWait() {
  return (
    <p className="scene-wait" role="status">
      <span aria-hidden="true">
        {AGENT_IDS.map((id, i) => (
          <i key={id} style={{ ['--c' as string]: AGENTS[id].color, animationDelay: `${i * 0.16}s` }} />
        ))}
      </span>
      Lighting the floor
    </p>
  )
}

/**
 * One mark per agent, for what it does: a compass for the one who plans, a magnifier over a trace
 * for the one who reads telemetry, a book for the one who reads documents, controls for the one
 * who changes things, and scales for the one who weighs the theory.
 */
const AGENT_MARK: Record<AgentId, ReactNode> = {
  commander: <path d="M8 2a6 6 0 1 0 0 12A6 6 0 0 0 8 2ZM10.6 5.4 9.1 9.1 5.4 10.6 6.9 6.9Z" />,
  investigator: <path d="M7 2.6a4.4 4.4 0 1 0 0 8.8 4.4 4.4 0 0 0 0-8.8ZM10.2 10.2l3.3 3.3M4.6 7.2h1.2l.9-1.7 1 3 .8-1.3h1" />,
  librarian: <path d="M8 4.3C6.6 3.3 4.6 3 2.5 3.4v8.5c2.1-.4 4.1-.1 5.5.9 1.4-1 3.4-1.3 5.5-.9V3.4C11.4 3 9.4 3.3 8 4.3ZM8 4.3v8.5" />,
  operator: <path d="M2.5 4.5h5.4M11.1 4.5h2.4M2.5 11.5h2.4M8.1 11.5h5.4M9.5 3a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3ZM6.5 10a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3ZM2.5 8h11" />,
  skeptic: <path d="M8 2.5v11M5 13.5h6M3.4 4.6 8 3.6l4.6 1M3.4 4.6 1.8 8.8a1.8 1.8 0 0 0 3.2 0ZM12.6 4.6 11 8.8a1.8 1.8 0 0 0 3.2 0Z" />,
}
export function AgentIcon({ id }: { id: AgentId }) {
  return (
    <svg className="icon agent-icon" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {AGENT_MARK[id]}
    </svg>
  )
}

/** Nine dots that take turns lighting up: shown while an agent is thinking. */
export function Matrix({ color }: { color?: string }) {
  return (
    <span className="matrix" style={{ color }} aria-hidden="true">
      {Array.from({ length: 9 }, (_, i) => (
        <i key={i} style={{ animationDelay: `${((i % 3) + Math.floor(i / 3)) * 0.14}s` }} />
      ))}
    </span>
  )
}

type IconName = 'check' | 'cross' | 'dot' | 'wait' | 'block' | 'arrow' | 'back' | 'close' | 'why' | 'risk' | 'undo' | 'more' | 'ask' | 'steer' | 'gate' | 'page' | 'end' | 'seen' | 'unseen'

export function Icon({ name }: { name: IconName }) {
  const d: Record<IconName, ReactNode> = {
    check: <path d="M3.5 8.5 6.5 11.5 12.5 4.5" />,
    cross: <path d="M4 4 12 12M12 4 4 12" />,
    close: <path d="M4 4 12 12M12 4 4 12" />,
    dot: <circle cx="8" cy="8" r="3" fill="currentColor" stroke="none" />,
    wait: <path d="M8 4.5V8l2.5 1.5M8 2a6 6 0 1 0 0 12A6 6 0 0 0 8 2Z" />,
    block: <path d="M3.8 3.8 12.2 12.2M8 2a6 6 0 1 0 0 12A6 6 0 0 0 8 2Z" />,
    arrow: <path d="M3 8h10M9 4l4 4-4 4" />,
    why: <path d="M8 2a6 6 0 1 0 0 12A6 6 0 0 0 8 2ZM8 7.4v3.6M8 5v.2" />,
    risk: <path d="M8 2.4 14 13H2ZM8 6.6v3M8 11.2v.2" />,
    undo: <path d="M5.5 3 2.5 6l3 3M2.5 6h7a4 4 0 0 1 0 8H7" />,
    more: <path d="M4 6.5 8 10.5 12 6.5" />,
    back: <path d="M13 8H3M7 4 3 8l4 4" />,
    ask: <path d="M2.5 3.5h11v7.5H8L5 13.5V11H2.5ZM6.6 6.1a1.5 1.5 0 1 1 2 1.4c-.4.2-.6.4-.6.9M8 9.6v.1" />,
    steer: <path d="M3 13V9.5a4 4 0 0 1 4-4h6M10 2.5l3 3-3 3" />,
    gate: <path d="M8 1.8 13 3.6v4c0 3-2.1 5.3-5 6.6C5.1 12.9 3 10.6 3 7.6v-4ZM5.8 7.9l1.6 1.6 2.9-3.2" />,
    end: <path d="M3.5 4 9 8l-5.5 4ZM12.5 4v8" />,
    seen: <path d="M1.8 8s2.3-4.2 6.2-4.2S14.2 8 14.2 8s-2.3 4.2-6.2 4.2S1.8 8 1.8 8ZM8 6.2a1.8 1.8 0 1 0 0 3.6 1.8 1.8 0 0 0 0-3.6Z" />,
    unseen: <path d="M6.3 4.1A6 6 0 0 1 8 3.8c3.9 0 6.2 4.2 6.2 4.2s-.6 1.1-1.7 2.2M10.6 11.6a6 6 0 0 1-2.6.6C4.1 12.2 1.8 8 1.8 8s.8-1.5 2.3-2.7M2.8 2.8l10.4 10.4" />,
    page: <path d="M8 2.2a3.6 3.6 0 0 0-3.6 3.6c0 3-1.4 4.2-1.4 4.2h10s-1.4-1.2-1.4-4.2A3.6 3.6 0 0 0 8 2.2ZM6.6 12.6a1.5 1.5 0 0 0 2.8 0" />,
  }
  return (
    <svg className="icon" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {d[name]}
    </svg>
  )
}
