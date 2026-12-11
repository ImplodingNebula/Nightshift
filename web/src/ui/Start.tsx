// The first screen: what this is, the incidents you can run, and saved runs you can replay.

import { useEffect, useState } from 'react'
import { AGENTS } from '../lib/agents'
import { hhmm } from '../lib/format'
import { useStore } from '../store'
import { AGENT_IDS } from '../types'
import { AgentIcon, Icon } from './bits'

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
  const edited = !!chosen && page.trim() !== chosen.page.trim()

  return (
    <>
      <main className="sheet start">
        <div className="intro">
          <h1 className="lit">Nightshift</h1>
          <p>
            Five AI agents work a simulated production incident at {system?.company ?? 'an online shop'}, an invented company. You are the engineer on call.
          </p>
        </div>

        {/* The three things that make this a shift and not a chat. */}
        <ul className="rules">
          <li>
            <Icon name="ask" />
            <b>They ask</b>
            <span>when only you can know</span>
          </li>
          <li>
            <Icon name="steer" />
            <b>You steer</b>
            <span>redirect them at any time</span>
          </li>
          <li>
            <Icon name="gate" />
            <b>You approve</b>
            <span>before anything changes</span>
          </li>
        </ul>

        <section>
          <h2>
            <i className="step">1</i>Pick an incident
          </h2>
          <p className="lede">What is really broken. The crew is not told: it has to find out.</p>
          <ul className="scenarios" role="radiogroup" aria-label="Incident">
            {scenarios.map((s) => (
              <li key={s.id}>
                <button type="button" role="radio" aria-checked={chosen?.id === s.id} onClick={() => setPick(s.id)}>
                  <b>{s.title}</b>
                  {/* What the incident puts to the test, shown for the one that is picked. */}
                  {chosen?.id === s.id && (
                    <span className="tests">
                      {s.demonstrates.map((d) => (
                        <i key={d}>{d.toLowerCase()}</i>
                      ))}
                    </span>
                  )}
                </button>
              </li>
            ))}
          </ul>
        </section>

        <section>
          <h2>
            <i className="step">2</i>
            <label htmlFor="page">Send the page</label>
          </h2>
          <p className="lede">The only thing the crew is told at the start. It is vague on purpose; change it to test them.</p>
          <div className={`pager ${edited ? 'edited' : ''}`}>
            <div className="pager-head">
              <Icon name="page" />
              <b>Page</b>
              <span>to the engineer on call{chosen?.start_clock ? `, ${hhmm(chosen.start_clock)}` : ''}</span>
              {edited && (
                <button type="button" onClick={() => setPage(chosen!.page)}>
                  Restore
                </button>
              )}
            </div>
            <textarea id="page" rows={3} value={page} onChange={(e) => setPage(e.target.value)} />
          </div>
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
                      {r.events} events <i>{r.model}</i>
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
        <header>
          <h2>The crew</h2>
          <span className="count">five agents, one light each</span>
        </header>
        <ul>
          {AGENT_IDS.map((id, i) => (
            <li key={id} style={{ ['--c' as string]: AGENTS[id].color, animationDelay: `${0.2 + i * 0.07}s` }}>
              <span className="mark">
                <AgentIcon id={id} />
              </span>
              <b>{AGENTS[id].name}</b>
              <span className="role">{AGENTS[id].role}</span>
            </li>
          ))}
        </ul>
        <p className="reads">
          <i aria-hidden="true" />
          Where a light lands on the map is what that agent is working on.
        </p>
      </aside>
    </>
  )
}
