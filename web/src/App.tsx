import { MotionConfig } from 'motion/react'
import { Suspense, lazy, useEffect } from 'react'
import { useStore } from './store'
import Dock from './ui/Dock'
import Drawer from './ui/Drawer'
import Writeup from './ui/Writeup'
import { SceneWait } from './ui/bits'
import KnowSheet from './ui/KnowSheet'
import PlanSheet from './ui/PlanSheet'
import Start from './ui/Start'
import { AGENTS } from './lib/agents'
import { AGENT_IDS } from './types'
import TopBar from './ui/TopBar'
import ViewControls from './ui/ViewControls'

// The 3D floor is loaded after the panels so the screen is usable before WebGL is ready.
const Scene = lazy(() => import('./scene/Scene'))

export default function App() {
  const load = useStore((s) => s.load)
  const running = useStore((s) => !!s.run)
  const error = useStore((s) => s.error)
  const clearError = useStore((s) => s.clearError)
  const replay = useStore((s) => s.replay)
  useEffect(() => {
    // ?replay=<run id>&at=<event number> opens a saved run, optionally paused at one moment.
    const query = new URLSearchParams(location.search)
    const id = query.get('replay')
    void load().then(() => {
      if (id) void replay(id, Number(query.get('at')) || undefined)
    })
  }, [load, replay])

  return (
    <MotionConfig reducedMotion="user">
      <Suspense
        fallback={
          <div className={`scene ${running ? '' : 'idle'}`}>
            <SceneWait />
          </div>
        }
      >
        <Scene />
      </Suspense>
      <ViewControls running={running} />
      {running ? (
        <>
          <TopBar />
          <Key />
          <PlanSheet />
          <KnowSheet />
          <Dock />
          <Writeup />
          <Drawer />
        </>
      ) : (
        <Start />
      )}
      {error && (
        <div className="toast" role="alert">
          <span>{error}</span>
          <button type="button" className="btn small ghost" onClick={clearError}>
            Dismiss
          </button>
        </div>
      )}
    </MotionConfig>
  )
}

/** How to read the floor, always on screen during a run: a replay link skips the start screen. */
function Key() {
  // A decision or the debrief takes over the middle of the screen and explains itself.
  const busy = useStore((s) => !!s.run && (!!s.run.outcome || s.run.approvals.some((a) => a.status === 'pending')))
  if (busy) return null
  return (
    <ul className="key" aria-label="How to read the map">
      <li className="lights">
        {AGENT_IDS.map((id) => (
          <i key={id} style={{ background: AGENTS[id].color }} />
        ))}
        light: an agent at work
      </li>
      <li>
        <i className="ring" /> red ring: failing
      </li>
      <li>
        <i className="ring warn" /> orange: degraded
      </li>
      <li title="A dot travels from the service that asks to the one it relies on">
        <i className="trip" /> dot: a request
      </li>
      <li title="Dashes travel outward from where the fault starts, along the lines between failing services">
        <i className="dash" /> dashes: trouble spreading
      </li>
      <li>
        <i className="chip">T3</i> a task
      </li>
      <li className="how">drag to turn, scroll to zoom</li>
    </ul>
  )
}
