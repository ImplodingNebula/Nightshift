// Requests from the on-screen view buttons to the camera. Plain mutable state: the camera reads it
// once per frame, so pressing a button re-renders nothing.

export const viewBus = {
  /** Incremented to ask the camera to return to its home framing. */
  reset: 0,
  /** Pending zoom steps: positive zooms in, negative zooms out. */
  zoom: 0,
}

/**
 * The longest stretch of time one frame may stand for, in seconds. A browser stops drawing a tab
 * that is hidden, so the first frame after coming back reports minutes; anything that moves by
 * "speed times time" would leap. Every such step goes through here first.
 */
export const MAX_STEP = 0.1
export const frameStep = (dt: number) => (dt > 0 ? Math.min(dt, MAX_STEP) : 0)

/** How far the floor turns this frame while nobody is touching it: a slow sway of a few degrees. */
export const sway = (time: number, dt: number) => Math.cos(time * 0.13) * 0.0085 * frameStep(dt)

/** Fired on window the first time the viewer moves the camera themselves. */
export const CAMERA_USED = 'nightshift:camera-used'
