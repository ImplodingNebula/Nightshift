// Zoom and reset buttons for the map, plus a reminder of how to move around that steps back once
// the viewer has moved the camera themselves.

import { useEffect, useState } from 'react'
import { CAMERA_USED, viewBus } from '../scene/view'

export default function ViewControls({ running }: { running: boolean }) {
  const [used, setUsed] = useState(false)
  useEffect(() => {
    const on = () => setUsed(true)
    window.addEventListener(CAMERA_USED, on, { once: true })
    return () => window.removeEventListener(CAMERA_USED, on)
  }, [])
  return (
    <div className={`viewctl ${running ? 'in-run' : ''} ${used ? 'used' : ''}`}>
      <div className="viewctl-btns" role="group" aria-label="Map view">
        <button type="button" aria-label="Zoom in" title="Zoom in" onClick={() => (viewBus.zoom += 1)}>
          <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
            <path d="M8 3v10M3 8h10" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
          </svg>
        </button>
        <button type="button" aria-label="Zoom out" title="Zoom out" onClick={() => (viewBus.zoom -= 1)}>
          <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
            <path d="M3 8h10" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
          </svg>
        </button>
        <button type="button" aria-label="Reset the view" title="Reset the view" onClick={() => viewBus.reset++}>
          <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
            <circle cx="8" cy="8" r="2.1" fill="currentColor" />
            <path d="M8 1.6v2.6M8 11.8v2.6M1.6 8h2.6M11.8 8h2.6" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
          </svg>
        </button>
      </div>
      <p className="viewctl-hint">
        <span>
          <b>Drag</b> to turn
        </span>
        <span>
          <b>Right-drag</b> or <b>Shift-drag</b> to move
        </span>
        <span>
          <b>Scroll</b> to zoom
        </span>
        <span>
          <b>Double-click</b> to reset
        </span>
      </p>
    </div>
  )
}
