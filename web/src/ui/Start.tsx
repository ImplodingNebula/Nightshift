// The first screen: what this is, the incidents you can run, and saved runs you can replay.

import { useEffect, useState } from 'react'
import { AGENTS } from '../lib/agents'
import { useStore } from '../store'
import { AGENT_IDS } from '../types'

const OUTCOME: Record<string, string> = {
  resolved: 'resolved',
  handed_over: 'handed over',
  stopped: 'stopped',
  error: 'did not finish',
  running: 'running',
}

export default function Start() {
  const scenarios = useStore((s) => s.scenarios)
  const saved = useStore((s) => s.saved)
  const provider = useStore((s) => s.provider)
  const system = useStore((s) => s.system)
  const start = useStore((s) => s.start)
  const replay = useStore((s) => s.replay)
  const [pick, setPick] = useState('')
  const [page, setPage] = useState('')
  const [busy, setBusy] = useState(false)
  const chosen = scenarios.find((s) => s.id === pick) ?? scenarios[0]
  useEffect(() => {
    if (chosen) setPage(chosen.page)
  }, [chosen])
  const finished = saved.filter((r) => !r.live)

  return (
    <>
      <main className="sheet start">
        <div className="intro">
          <h1>Nightshift</h1>
          <p>
            Five AI agents work a simulated production incident at {system?.company ?? 'an online shop'}, an invented company. You are the engineer on call: they ask you what they
            cannot know, you can redirect them at any time, and nothing in the system changes without your approval.
          </p>
        </div>

        <section>
          <h2>Pick an incident</h2>
          <ul className="scenarios" role="radiogroup" aria-label="Incident">
            {scenarios.map((s) => (
              <li key={s.id}>
                <button type="button" role="radio" aria-checked={chosen?.id === s.id} onClick={() => setPick(s.id)}>
                  <b>{s.title}</b>
                  <em>Tests: {s.demonstrates.join(', ').toLowerCase()}</em>
                </button>
              </li>
            ))}
          </ul>
        </section>

        <section>
          <h2>
            <label htmlFor="page">The page you were woken with</label>
          </h2>
          <textarea id="page" rows={3} value={page} onChange={(e) => setPage(e.target.value)} />
          <p className="hint">It is vague on purpose. Edit it to change what the crew is told.</p>
          <div className="actions">
            <button
              type="button"
              className="btn primary big"
              disabled={!chosen || !provider?.configured || busy || !page.trim()}
              onClick={() => {
                setBusy(true)
                void start(chosen!.id, page.trim()).finally(() => setBusy(false))
              }}
            >
              {busy ? 'Starting' : 'Start the shift'}
            </button>
            {provider &&
              (provider.configured ? (
                <span className="hint num">live on {provider.model}</span>
              ) : (
                <span className="hint warn">No model key is set, so new runs are off. Add one to .env, or replay a saved run below.</span>
              ))}
          </div>
        </section>

        {finished.length > 0 && (
          <section>
            <h2>Replay a saved run</h2>
            <ul className="saved">
              {finished.slice(0, 8).map((r) => (
                <li key={r.id}>
                  <button type="button" onClick={() => void replay(r.id)}>
                    <b>{r.title}</b>
                    <span className={`num outcome ${r.outcome}`}>{OUTCOME[r.outcome] ?? r.outcome}</span>
                    <span className="num">
                      {r.events} events, {r.model}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
            <p className="hint">Replays need no model key: they play back the recorded events exactly.</p>
          </section>
        )}
      </main>

      <aside className="sheet legend" aria-label="The crew">
        <h2>The crew</h2>
        <ul>
          {AGENT_IDS.map((id) => (
            <li key={id}>
              <i style={{ background: AGENTS[id].color }} />
              <b style={{ color: AGENTS[id].color }}>{AGENTS[id].name}</b>
              <span>{AGENTS[id].role}</span>
            </li>
          ))}
        </ul>
        <p className="hint">Each agent is a light of its own colour. Where its light lands on the map is what it is working on.</p>
      </aside>
    </>
  )
}
