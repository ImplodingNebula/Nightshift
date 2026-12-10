// Small pieces shared by the panels.

import type { ReactNode } from 'react'
import { AGENTS } from '../lib/agents'
import { useStore } from '../store'
import type { AgentId } from '../types'

export function AgentName({ id, plain }: { id: AgentId; plain?: boolean }) {
  return (
    <span className="agent-name" style={{ color: plain ? undefined : AGENTS[id].color }}>
      <i style={{ background: AGENTS[id].color }} />
      {AGENTS[id].name}
    </span>
  )
}

/** A citation chip. Opens the source it points to, when the crew actually fetched one. */
export function Cite({ id }: { id: string }) {
  const known = useStore((s) => !!s.run?.sources[id])
  const openDoc = useStore((s) => s.openDoc)
  const label = id.replace(/^KB:/, '')
  if (/^E\d+$/.test(id)) return <span className="cite plain">{id}</span>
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

export function Icon({ name }: { name: 'check' | 'cross' | 'dot' | 'wait' | 'block' | 'arrow' | 'close' }) {
  const d: Record<string, ReactNode> = {
    check: <path d="M3.5 8.5 6.5 11.5 12.5 4.5" />,
    cross: <path d="M4 4 12 12M12 4 4 12" />,
    close: <path d="M4 4 12 12M12 4 4 12" />,
    dot: <circle cx="8" cy="8" r="3" fill="currentColor" stroke="none" />,
    wait: <path d="M8 4.5V8l2.5 1.5M8 2a6 6 0 1 0 0 12A6 6 0 0 0 8 2Z" />,
    block: <path d="M3.8 3.8 12.2 12.2M8 2a6 6 0 1 0 0 12A6 6 0 0 0 8 2Z" />,
    arrow: <path d="M3 8h10M9 4l4 4-4 4" />,
  }
  return (
    <svg className="icon" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {d[name]}
    </svg>
  )
}
