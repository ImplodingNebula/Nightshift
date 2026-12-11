// Requests from the on-screen view buttons to the camera. Plain mutable state: the camera reads it
// once per frame, so pressing a button re-renders nothing.

export const viewBus = {
  /** Incremented to ask the camera to return to its home framing. */
  reset: 0,
  /** Pending zoom steps: positive zooms in, negative zooms out. */
  zoom: 0,
}

/** Fired on window the first time the viewer moves the camera themselves. */
export const CAMERA_USED = 'nightshift:camera-used'
