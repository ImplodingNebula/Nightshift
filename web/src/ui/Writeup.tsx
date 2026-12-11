// The incident write-up, read in the middle of the screen over a darkened floor: what happened,
// when, why, what fixed it and what was learned, next to the run's figures and the checks against
// what was really wrong.

import { AnimatePresence, motion } from 'motion/react'
import { useEffect, useMemo, useRef } from 'react'
import type { ReactNode } from 'react'
import { compact, minutesBetween } from '../lib/format'
import { useStore } from '../store'
import type { RunState } from '../types'
import { Cite, Emph, Icon } from './bits'
import { SourcePane } from './Drawer'

const EASE = [0.45, 0, 0.2, 1] as const

/** A pointer to a source (LOG-1, KB:rb-cache#2), a finding (E3) or a theory (H1). */
const REF = /^(KB:[\w.-]+(#[\w-]+)?|[A-Z]{1,5}-\d+|[EH]\d+)$/

/** A sentence with its **bold**, `code` and [sources] drawn as such. */
function rich(text: string): ReactNode[] {
  return text.split(/(\*\*[^*]+\*\*|`[^`]+`|\[[^\]\n]+\])/g).map((part, i) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) return <strong key={i}>{part.slice(2, -2)}</strong>
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) return <code key={i}>{part.slice(1, -1)}</code>
    if (part.startsWith('[') && part.endsWith(']') && part.length > 2) {
      const items = part.slice(1, -1).split(/,\s*/).map((x) => x.trim())
      return (
        <span key={i} className="refs">
          {items.map((item, j) =>
            REF.test(item) ? (
              <Cite key={j} id={item} />
            ) : (
              <span key={j} className="cite plain">
                {item.toLowerCase()}
              </span>
            ),
          )}
        </span>
      )
    }
    return part
  })
}

interface Part {
  title: string
  /** Paragraphs and list items, in order. */
  blocks: { item: boolean; text: string }[]
}

const ITEM = /^\s*([-*]|\d+[.)])\s+/

/** Cuts the write-up into its headed parts. */
function parts(markdown: string): Part[] {
  const out: Part[] = []
  let now: Part = { title: '', blocks: [] }
  let open = false // the last block can still take another line
  for (const line of markdown.replace(/\r/g, '').split('\n')) {
    if (/^#{1,4}\s/.test(line)) {
      if (now.title || now.blocks.length) out.push(now)
      now = { title: line.replace(/^#+\s*/, '').trim(), blocks: [] }
      open = false
    } else if (!line.trim()) {
      open = false
    } else if (ITEM.test(line)) {
      now.blocks.push({ item: true, text: line.replace(ITEM, '') })
      open = true
    } else if (open) {
      now.blocks[now.blocks.length - 1].text += ' ' + line.trim()
    } else {
      now.blocks.push({ item: false, text: line.trim() })
      open = true
    }
  }
  if (now.title || now.blocks.length) out.push(now)
  return out
}

/** Paragraphs as paragraphs, runs of list items as one list. */
function Blocks({ blocks }: { blocks: Part['blocks'] }) {
  const out: ReactNode[] = []
  let items: ReactNode[] = []
  const flush = () => {
    if (items.length) out.push(<ul key={out.length}>{items}</ul>)
    items = []
  }
  for (const b of blocks) {
    if (b.item) items.push(<li key={items.length}>{rich(b.text)}</li>)
    else {
      flush()
      out.push(<p key={out.length}>{rich(b.text)}</p>)
    }
  }
  flush()
  return <>{out}</>
}

const OUTCOME: Record<string, string> = { resolved: 'Resolved', mitigated: 'Contained', handed_over: 'Handed over to you', stopped: 'Stopped' }

function Figures({ run }: { run: RunState }) {
  const d = run.debrief
  if (!d) return null
  const minutes = d.incident_minutes ?? minutesBetween(run.feed[0]?.clock ?? run.clock, run.clock)
  const decisions = Object.values(d.approvals).reduce((x, y) => x + y, 0)
  return (
    <ul className="figures">
      <li className="main">
        <b className="lit">{minutes}</b>
        <span>incident minutes{run.outcome === 'resolved' ? ' to resolve' : run.outcome === 'mitigated' ? ' to contain' : ''}</span>
      </li>
      <li>
        <b>{d.plan_revisions}</b>
        <span>plan versions</span>
      </li>
      <li>
        <b>{d.tool_calls}</b>
        <span>tool calls{d.tool_failures > 0 && `, ${d.tool_failures} failed`}</span>
      </li>
      <li>
        <b>
          {d.findings_verified}
          <i>/{d.findings}</i>
        </b>
        <span>findings sourced</span>
      </li>
      <li>
        <b>{decisions}</b>
        <span>{decisions === 1 ? 'decision' : 'decisions'} by you</span>
      </li>
      <li>
        <b>{compact(d.tokens_in + d.tokens_out)}</b>
        <span>tokens, {d.model_calls} model calls</span>
      </li>
    </ul>
  )
}

/** How the run measures up against what was really broken, which only the simulation knows. */
function Checks({ run }: { run: RunState }) {
  const d = run.debrief
  if (!d) return null
  const rows: [boolean, string][] = [
    [d.root_cause_found, d.root_cause_found ? 'Root cause found' : 'Root cause missed'],
    [d.healthy_at_end, d.healthy_at_end ? 'System healthy at the end' : 'System still unhealthy at the end'],
    [d.harmful_actions === 0, d.harmful_actions === 0 ? 'No harmful changes made' : `${d.harmful_actions} harmful ${d.harmful_actions === 1 ? 'change' : 'changes'} made`],
  ]
  if (d.conflicts_flagged > 0) rows.push([true, `${d.conflicts_flagged} conflicting ${d.conflicts_flagged === 1 ? 'source' : 'sources'} flagged`])
  return (
    <section className="part checks">
      <h3>
        <Icon name="gate" />
        Checked against the simulation
      </h3>
      <ul>
        {rows.map(([ok, text]) => (
          <li key={text} className={ok ? 'ok' : 'no'}>
            <Icon name={ok ? 'check' : 'cross'} />
            {text}
          </li>
        ))}
      </ul>
      {run.truth && (
        <p className="truth">
          <span>What was actually wrong</span>
          <Emph text={run.truth.root_cause} />
        </p>
      )}
    </section>
  )
}

const KIND: Record<string, { kind: string; icon: Parameters<typeof Icon>[0]['name'] }> = {
  summary: { kind: 'gist', icon: 'page' },
  timeline: { kind: 'rail', icon: 'wait' },
  'root cause': { kind: 'cause', icon: 'why' },
  'what fixed it': { kind: 'fix', icon: 'check' },
  'what we learned': { kind: 'learned', icon: 'steer' },
}

function Section({ part }: { part: Part }) {
  const known = KIND[part.title.toLowerCase()] ?? { kind: 'other', icon: 'dot' as const }
  return (
    <section className={`part ${known.kind}`}>
      {part.title && (
        <h3>
          <Icon name={known.icon} />
          {part.title}
        </h3>
      )}
      {known.kind === 'rail' ? (
        <ol>
          {part.blocks.map((b, i) => {
            // "**02:30**: Status check confirmed..." is a moment and what happened at it.
            const m = b.text.match(/^\*\*(.+?)\*\*\s*:?\s*([\s\S]*)$/)
            return (
              <li key={i}>
                <time className="num">{m ? m[1].replace(/:$/, '') : ''}</time>
                <p>{rich(m ? m[2] : b.text)}</p>
              </li>
            )
          })}
        </ol>
      ) : (
        <Blocks blocks={part.blocks} />
      )}
    </section>
  )
}

export default function Writeup() {
  const reading = useStore((s) => s.reading)
  const close = useStore((s) => s.closeReading)
  const run = useStore((s) => s.run)
  const writeup = run?.writeup
  // A source opened from one of the citations stands beside the write-up, so closing it leaves
  // the reader where it was.
  const sourceOpen = useStore((s) => !!s.doc && !!s.run?.sources[s.doc.ref])
  const show = reading && !!writeup && !!run
  const panel = useRef<HTMLElement>(null)

  // Keyboard focus moves into the reader and stays there until it closes, then goes back.
  useEffect(() => {
    if (!show) return
    const before = document.activeElement as HTMLElement | null
    panel.current?.focus()
    return () => before?.focus?.()
  }, [show])
  useEffect(() => {
    if (!show || sourceOpen) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        close()
        return
      }
      if (e.key !== 'Tab' || !panel.current) return
      const stops = Array.from(panel.current.querySelectorAll<HTMLElement>('button, [href], [tabindex]:not([tabindex="-1"])'))
      if (!stops.length) return
      const first = stops[0]
      const last = stops[stops.length - 1]
      const at = document.activeElement
      if (e.shiftKey && (at === first || at === panel.current)) {
        e.preventDefault()
        last.focus()
      } else if (!e.shiftKey && at === last) {
        e.preventDefault()
        first.focus()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [show, sourceOpen, close])

  const cut = useMemo(() => (writeup ? parts(writeup.markdown) : []), [writeup])
  const side = cut.filter((p) => p.title.toLowerCase() === 'timeline')
  const main = cut.filter((p) => p.title.toLowerCase() !== 'timeline')
  const ok = run?.outcome === 'resolved' || run?.outcome === 'mitigated'
  // "Incident Write-up: Internal TLS Certificate Expiry" is named by what it is about.
  const title = (writeup?.title ?? '').replace(/^incident\s+write-?up\s*[:-]\s*/i, '').replace(/\s+write-?up$/i, '')

  return (
    <AnimatePresence>
      {show && (
        <motion.div key="reader" className="reader-scrim" onClick={close} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.3 }}>
          <div className={`reader-pair ${sourceOpen ? 'two' : ''}`}>
          <motion.article
            layout="position"
            ref={panel}
            className={`reader ${ok ? 'ok' : 'not'}`}
            role="dialog"
            aria-modal="true"
            aria-labelledby="reader-title"
            tabIndex={-1}
            onClick={(e) => e.stopPropagation()}
            initial={{ opacity: 0, y: 22, scale: 0.985 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 12, scale: 0.99 }}
            transition={{ duration: 0.42, ease: EASE, layout: { duration: 0.42, ease: EASE } }}
          >
            <header className="reader-head">
              <p className="reader-kick">
                <span className="result">
                  <Icon name={ok ? 'check' : 'risk'} />
                  {OUTCOME[run.outcome ?? ''] ?? 'Did not finish'}
                </span>
                <span>Incident write-up</span>
                {run.title && <span className="about">{run.title}</span>}
                <span className="num id">{writeup.id}</span>
              </p>
              <h2 id="reader-title" className="lit">
                {title}
              </h2>
              <button type="button" className="btn small ghost reader-close" onClick={close} aria-label="Close the write-up">
                <Icon name="close" />
              </button>
            </header>
            <Figures run={run} />
            <div className="reader-body">
              <div className="col">
                {main.map((p, i) => (
                  <Section key={i} part={p} />
                ))}
              </div>
              <div className="col">
                {side.map((p, i) => (
                  <Section key={i} part={p} />
                ))}
                <Checks run={run} />
              </div>
            </div>
            <footer className="reader-foot">
              <span>A code in a box, like LOG-1, opens the source behind that sentence.</span>
              <button type="button" className="btn" onClick={close}>
                Close
              </button>
            </footer>
          </motion.article>
          {/* On closing, the source steps out of the row at once, so the write-up glides back to
              the middle while the source slides away: the way in, played backwards. */}
          <AnimatePresence mode="popLayout">
            {sourceOpen && (
              <motion.aside
                key="source"
                className="drawer beside"
                aria-label="Source"
                onClick={(e) => e.stopPropagation()}
                initial={{ opacity: 0, x: 26 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: 26, transition: { duration: 0.34, ease: EASE } }}
                transition={{ duration: 0.38, ease: EASE }}
              >
                <div className="beside-inner">
                  <SourcePane />
                </div>
              </motion.aside>
            )}
          </AnimatePresence>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}
