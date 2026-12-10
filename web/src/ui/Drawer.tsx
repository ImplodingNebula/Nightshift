// Opens the source behind a citation: a knowledge base document with the cited passage marked,
// or the telemetry a tool returned. Also shows the incident write-up.

import { AnimatePresence, motion } from 'motion/react'
import { useEffect, useRef, useState } from 'react'
import { words } from '../lib/format'
import { Markdown } from '../lib/md'
import { api, useStore } from '../store'
import type { Source } from '../types'
import { AgentName, Icon } from './bits'

interface Doc {
  id: string
  title: string
  kind: string
  updated: string
  owner: string
  sections: { ref: string; heading: string; text: string }[]
}

function Value({ value }: { value: unknown }) {
  if (value === null || value === undefined) return <span className="quiet">none</span>
  if (Array.isArray(value)) {
    if (value.every((v) => typeof v !== 'object' || v === null)) return <pre>{value.join('\n')}</pre>
    return (
      <div className="rows">
        {value.map((v, i) => (
          <Value key={i} value={v} />
        ))}
      </div>
    )
  }
  if (typeof value === 'object') {
    return (
      <dl className="kv">
        {Object.entries(value as Record<string, unknown>).map(([k, v]) => (
          <div key={k}>
            <dt className="num">{words(k)}</dt>
            <dd>{typeof v === 'object' && v !== null ? <Value value={v} /> : String(v)}</dd>
          </div>
        ))}
      </dl>
    )
  }
  return <span>{String(value)}</span>
}

function KbView({ source }: { source: Source }) {
  const docId = source.ref.replace(/^KB:/, '').split('#')[0]
  const [doc, setDoc] = useState<Doc | null>(null)
  const [failed, setFailed] = useState(false)
  const mark = useRef<HTMLElement>(null)
  useEffect(() => {
    setDoc(null)
    setFailed(false)
    api<Doc>(`/api/kb/${docId}`).then(setDoc, () => setFailed(true))
  }, [docId])
  useEffect(() => {
    mark.current?.scrollIntoView({ block: 'start', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
  }, [doc, source.ref])
  const detail = source.detail as { text?: string; heading?: string; kind?: string; updated?: string } | undefined
  if (!doc)
    return (
      <>
        <p className="doc-meta num">
          {detail?.kind} {detail?.updated && `updated ${detail.updated}`}
        </p>
        <section className="passage cited">
          <h3>{detail?.heading}</h3>
          <Markdown text={detail?.text ?? ''} />
        </section>
        {failed && <p className="quiet">The full document could not be loaded, so only the cited passage is shown.</p>}
      </>
    )
  return (
    <>
      <p className="doc-meta num">
        {doc.kind}, updated {doc.updated}, owned by {doc.owner}
      </p>
      {doc.sections.map((s) => (
        <section key={s.ref} ref={s.ref === source.ref ? mark : undefined} className={`passage ${s.ref === source.ref ? 'cited' : ''}`}>
          <h3>
            {s.heading}
            <span className="num">{s.ref.split('#')[1] ? `#${s.ref.split('#')[1]}` : ''}</span>
          </h3>
          <Markdown text={s.text} />
        </section>
      ))}
    </>
  )
}

export default function Drawer() {
  const doc = useStore((s) => s.doc)
  const openDoc = useStore((s) => s.openDoc)
  const source = useStore((s) => (s.doc ? s.run?.sources[s.doc.ref] : undefined))
  const writeup = useStore((s) => s.run?.writeup)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && openDoc(null)
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [openDoc])
  const isWriteup = doc?.ref === 'writeup'
  const show = !!doc && (isWriteup ? !!writeup : !!source)
  return (
    <AnimatePresence>
      {show && (
        <motion.aside
          key="drawer"
          className="drawer"
          aria-label="Source"
          initial={{ opacity: 0, x: 28 }}
          animate={{ opacity: 1, x: 0 }}
          exit={{ opacity: 0, x: 28 }}
          transition={{ duration: 0.4, ease: [0.45, 0, 0.2, 1] }}
        >
          <header>
            <div>
              <h2>{isWriteup ? writeup!.title : source!.summary}</h2>
              <p className="num ref">{isWriteup ? writeup!.id : doc!.ref.replace(/^KB:/, '')}</p>
            </div>
            <button type="button" className="btn small ghost" onClick={() => openDoc(null)} aria-label="Close">
              <Icon name="close" />
            </button>
          </header>
          <div className="scroll">
            {isWriteup ? (
              <Markdown text={writeup!.markdown} />
            ) : source!.ref.startsWith('KB:') ? (
              <KbView source={source!} />
            ) : (
              <>
                <p className="doc-meta">
                  <span className="num">{words(source!.tool)}</span> fetched by <AgentName id={source!.by} />
                  {source!.service && <span className="num"> on {source!.service}</span>}
                </p>
                <Value value={source!.detail} />
              </>
            )}
          </div>
        </motion.aside>
      )}
    </AnimatePresence>
  )
}
