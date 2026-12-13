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

/**
 * The two things that move along a line between services go opposite ways. A dot is a request: it
 * leaves the service that asks and arrives at the one it relies on. Red dashes are trouble: they
 * move away from where the fault starts (spread.ts works out which end that is). A dashed line is
 * drawn from the end the trouble leaves, and its dashes move towards the far end as the offset falls.
 */
export const CRAWL = 1.6
export const crawl = (offset: number, dt: number) => offset - CRAWL * frameStep(dt)

/** The two calls of the camera library that a move to a new standing point needs. */
export interface Standing {
  setLookAt(px: number, py: number, pz: number, tx: number, ty: number, tz: number, glide?: boolean): Promise<void>
  normalizeRotations(): unknown
}

/**
 * Moves the camera to stand at one point and look at another, turning the short way round.
 * The library counts every full turn the viewer has made, and a move is given as an angle within
 * half a turn of straight ahead; left alone it would glide back through all of those turns.
 * Dropping the whole turns first changes nothing on screen and leaves at most half a turn to go.
 */
export function standAt(c: Standing, px: number, py: number, pz: number, tx: number, ty: number, tz: number, glide: boolean) {
  const arrived = c.setLookAt(px, py, pz, tx, ty, tz, glide)
  c.normalizeRotations()
  return arrived
}

/** Fired on window the first time the viewer moves the camera themselves. */
export const CAMERA_USED = 'nightshift:camera-used'
