// The first screen: what this is, the incidents you can run, and saved runs you can replay.

import { AnimatePresence, motion } from 'motion/react'
import { useEffect, useRef, useState } from 'react'
import { AGENTS } from '../lib/agents'
import { hhmm } from '../lib/format'
import { useStore } from '../store'
import { AGENT_IDS } from '../types'
import { AgentIcon, Icon } from './bits'

/** How long an incident stays on the map after the pointer has left it (milliseconds). */
const LINGER = 2200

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
  // The incident under the pointer is shown on the map and explained over it. It stays for a
  // moment after the pointer leaves (so picking one and moving on still shows it), then the map
  // goes back to its quiet state.
  const setPreview = useStore((s) => s.setPreview)
  const [look, setLook] = useState('')
  const fade = useRef(0)
  const lookAt = (id: string) => {
    window.clearTimeout(fade.current)
    setLook(id)
  }
  const lookAway = () => {
    window.clearTimeout(fade.current)
    fade.current = window.setTimeout(() => setLook(''), LINGER)
  }
  const shown = scenarios.find((s) => s.id === look)
  useEffect(() => {
    setPreview(shown ?? null)
  }, [shown, setPreview])
  useEffect(
    () => () => {
      window.clearTimeout(fade.current)
      setPreview(null)
    },
    [setPreview],
  )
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

        {/* Two inputs of different kinds: the fault that is planted, which the crew never sees,
            and the message it is woken with, which is all it gets. */}
        <section>
          <h2>
            <i className="step">1</i>What is really broken
            <span className="who hidden">
              <Icon name="unseen" />
              hidden from the crew
            </span>
          </h2>
          <p className="lede">Point at one to see it on the map. The crew has to find it.</p>
          <ul className="scenarios" role="radiogroup" aria-label="What is really broken">
            {scenarios.map((s) => (
              <li key={s.id}>
                <button
                  type="button"
                  role="radio"
                  aria-checked={chosen?.id === s.id}
                  onClick={() => {
                    setPick(s.id)
                    lookAt(s.id)
                    // Nothing hovers on a touch screen, so the look starts to fade straight away.
                    if (!window.matchMedia('(hover: hover)').matches) lookAway()
                  }}
                  onPointerEnter={(e) => void (e.pointerType === 'mouse' && lookAt(s.id))}
                  onPointerLeave={(e) => void (e.pointerType === 'mouse' && lookAway())}
                  onFocus={() => lookAt(s.id)}
                  onBlur={lookAway}
                >
                  <b>{s.title}</b>
                  {/* What the incident puts to the test, shown for the one that is picked. (What is
                      wrong is said in the brief over the map; here only where there is no room for it.) */}
                  {chosen?.id === s.id && (
                    <>
                      <span className="what">{s.summary}</span>
                      <span className="tests">
                        <em>Tests the crew on</em>
                        {s.demonstrates.map((d) => (
                          <i key={d}>{d.toLowerCase()}</i>
                        ))}
                      </span>
                    </>
                  )}
                </button>
              </li>
            ))}
          </ul>
        </section>

        <p className="wall">
          <span>
            <Icon name="unseen" />
            the crew sees nothing above this line
          </span>
        </p>

        <section>
          <h2>
            <i className="step">2</i>
            <label htmlFor="page">What the crew is told</label>
            <span className="who told">
              <Icon name="seen" />
              all it gets
            </span>
          </h2>
          <p className="lede">Vague on purpose: reword it to test the crew.</p>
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

      {/* The incident the map is showing, in words: the one under the pointer, else the one picked. */}
      <AnimatePresence>
        {shown && (
          <motion.aside
            className="brief"
            aria-label="The incident on the map"
            initial={{ opacity: 0, y: -8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6, transition: { duration: 0.45 } }}
            transition={{ duration: 0.25, ease: [0.2, 0.7, 0.2, 1] }}
          >
            <p className="kick">
              <Icon name="unseen" />
              What is really broken
              <em>{shown.id === chosen?.id ? 'picked' : 'looking'}</em>
            </p>
            <div key={shown.id}>
              <h3>{shown.title}</h3>
              <p>{shown.summary}</p>
            </div>
            <ul>
              <li>
                <i className="origin" /> where the fault starts
              </li>
              <li>
                <i className="ring" /> failing
              </li>
              <li>
                <i className="ring warn" /> degraded
              </li>
              <li>
                <i className="dash" /> spreading
              </li>
              <li className="when">as the page goes out{shown.start_clock ? `, ${hhmm(shown.start_clock)}` : ''}</li>
            </ul>
          </motion.aside>
        )}
      </AnimatePresence>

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
