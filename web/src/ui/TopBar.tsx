import { compact, hhmm } from '../lib/format'
import { useStore } from '../store'
import { Icon } from './bits'

export default function TopBar() {
  const run = useStore((s) => s.run)!
  const mode = useStore((s) => s.mode)
  const speed = useStore((s) => s.speed)
  const setSpeed = useStore((s) => s.setSpeed)
  const paused = useStore((s) => s.paused)
  const togglePause = useStore((s) => s.togglePause)
  const stop = useStore((s) => s.stop)
  const leave = useStore((s) => s.leave)
  const replay = useStore((s) => s.replay)
  const skipToEnd = useStore((s) => s.skipToEnd)
  const used = Math.min(run.model.calls / Math.max(run.limits.model_calls, 1), 1)
  return (
    <header className="topbar">
      {/* The way back to the first screen sits where a back button is expected: far left, and it
          looks like a button before the pointer gets there. */}
      <button type="button" className="home" onClick={leave}>
        <Icon name="back" />
        All incidents
      </button>
      <div className="brand">
        <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true">
          <path d="M10 1.5 15.5 17h-11Z" fill="#4cc9f0" opacity=".5" />
          <circle cx="10" cy="15.5" r="2.6" fill="#ffd166" />
        </svg>
        <span>Nightshift</span>
      </div>
      <h1>{run.title || 'Starting'}</h1>
      <div className="readouts">
        <span className="readout clock" title="Time inside the simulated incident">
          <b className="num">{run.clock ? hhmm(run.clock) : '--:--'}</b> incident clock
        </span>
        <span className="readout" title={`The run stops and hands over to you at ${run.limits.model_calls} model calls`}>
          <b className="num">
            {run.model.calls}/{run.limits.model_calls}
          </b>{' '}
          model calls
          <i className="budget"><i style={{ transform: `scaleX(${used})` }} /></i>
        </span>
        {run.model.name && (
          <span className="readout">
            <b className="num">{run.model.name}</b> {compact(run.model.tokensIn + run.model.tokensOut)} tokens
          </span>
        )}
      </div>
      <div className="controls">
        {mode === 'replay' && (
          <div className="speed" role="group" aria-label="Replay speed">
            {/* A status, not a button: what the saved run is doing right now. */}
            <span className={run.outcome ? 'over' : paused ? 'held' : 'going'}>{run.outcome ? 'Replay over' : paused ? 'Paused' : 'Replaying'}</span>
            {run.outcome ? (
              <button type="button" className="toggle" disabled={!run.id} onClick={() => void replay(run.id)}>
                Play again
              </button>
            ) : (
              <>
                <button type="button" className="toggle" onClick={togglePause}>
                  {paused ? 'Play' : 'Pause'}
                </button>
                <button type="button" className="toggle" onClick={skipToEnd} title="Go straight to how this run ended">
                  <Icon name="end" />
                  Skip to end
                </button>
              </>
            )}
            {[1, 2, 4, 8].map((s) => (
              <button key={s} type="button" aria-pressed={speed === s} aria-label={`${s} times speed`} onClick={() => setSpeed(s)}>
                {s}x
              </button>
            ))}
          </div>
        )}
        {mode === 'live' && !run.outcome && (
          <button type="button" className="btn small" onClick={() => void stop()}>
            Stop the run
          </button>
        )}
      </div>
    </header>
  )
}
