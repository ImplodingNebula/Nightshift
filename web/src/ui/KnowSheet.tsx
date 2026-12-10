// Right sheet: what the crew knows and where each fact came from, and the step-by-step activity log.

import { useMemo, useState } from 'react'
import { hhmm } from '../lib/format'
import { useStore } from '../store'
import type { Challenge, Conflict, Evidence } from '../types'
import { AgentName, Cite } from './bits'

type Item =
  | { kind: 'evidence'; seq: number; e: Evidence }
  | { kind: 'conflict'; seq: number; c: Conflict }
  | { kind: 'challenge'; seq: number; c: Challenge }

function EvidenceCard({ e }: { e: Evidence }) {
  const noSource = e.refs.length === 0
  return (
    <li className={`fact ${e.verified ? '' : 'unverified'}`}>
      <div className="fact-head">
        <AgentName id={e.by} />
        <span className="num">{hhmm(e.clock)}</span>
        {e.hypothesis && e.stance !== 'neutral' && (
          <span className={`stance ${e.stance}`}>
            {e.stance} {e.hypothesis}
          </span>
        )}
      </div>
      <p>{e.claim}</p>
      <div className="cites">
        {e.refs.map((r) => (
          <Cite key={r} id={r} />
        ))}
        {!e.verified && (
          <span className="flag-unverified">{noSource ? 'No source cited: treated as unverified' : 'Cites a source nobody fetched: unverified'}</span>
        )}
      </div>
    </li>
  )
}

export default function KnowSheet() {
  const run = useStore((s) => s.run)!
  const [tab, setTab] = useState<'evidence' | 'activity'>('evidence')
  const items = useMemo(() => {
    const all: Item[] = [
      ...run.evidence.map((e) => ({ kind: 'evidence' as const, seq: e.seq, e })),
      ...run.conflicts.map((c) => ({ kind: 'conflict' as const, seq: c.seq, c })),
      ...run.challenges.map((c) => ({ kind: 'challenge' as const, seq: c.seq, c })),
    ]
    return all.sort((a, b) => b.seq - a.seq)
  }, [run.evidence, run.conflicts, run.challenges])
  const sourced = run.evidence.filter((e) => e.verified).length
  const feed = useMemo(() => [...run.feed].reverse(), [run.feed])

  return (
    <aside className="sheet right" aria-label="Evidence and activity">
      <div className="tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === 'evidence'} onClick={() => setTab('evidence')}>
          Evidence <span className="num">{run.evidence.length}</span>
        </button>
        <button type="button" role="tab" aria-selected={tab === 'activity'} onClick={() => setTab('activity')}>
          Activity <span className="num">{run.feed.length}</span>
        </button>
        {tab === 'evidence' && run.evidence.length > 0 && (
          <span className={`sourced num ${sourced < run.evidence.length ? 'some' : ''}`}>
            {sourced}/{run.evidence.length} sourced
          </span>
        )}
      </div>

      {tab === 'evidence' ? (
        <ul className="scroll facts">
          {items.length === 0 && <li className="quiet">Findings appear here as agents report. Each one carries the sources it rests on.</li>}
          {items.map((it) =>
            it.kind === 'evidence' ? (
              <EvidenceCard key={`e${it.e.id}`} e={it.e} />
            ) : it.kind === 'conflict' ? (
              <li key={`c${it.seq}`} className="fact conflict">
                <div className="fact-head">
                  <strong>Sources disagree</strong>
                  <span className="num">{hhmm(it.c.clock)}</span>
                  <AgentName id={it.c.by} />
                </div>
                <p>{it.c.explanation}</p>
                <p className="resolve">{it.c.recommendation}</p>
                <div className="cites">
                  {it.c.between.map((r) => (
                    <Cite key={r} id={r} />
                  ))}
                </div>
              </li>
            ) : (
              <li key={`v${it.seq}`} className={`fact challenge ${it.c.verdict}`}>
                <div className="fact-head">
                  <AgentName id="skeptic" />
                  <span className="num">{hhmm(it.c.clock)}</span>
                  <span className={`verdict ${it.c.verdict}`}>
                    {it.c.hypothesis} {it.c.verdict}
                  </span>
                </div>
                <p>{it.c.summary}</p>
              </li>
            ),
          )}
        </ul>
      ) : (
        <ul className="scroll feed">
          {feed.length === 0 && <li className="quiet">Every tool call, decision and plan change is logged here.</li>}
          {feed.map((f) => (
            <li key={`${f.seq}-${f.kind}`} className={f.kind}>
              <span className="num">{hhmm(f.clock)}</span>
              <span className="who">{f.agent ? <AgentName id={f.agent} /> : <span className="agent-name you">You</span>}</span>
              <span className="what">{f.text}</span>
            </li>
          ))}
        </ul>
      )}
    </aside>
  )
}
