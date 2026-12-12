// Where the camera has to stand to show a set of points in the part of the window the panels leave
// free. Plain geometry, kept apart from the scene so it can be checked on its own.

import { MathUtils, PerspectiveCamera, Vector3 } from 'three'

const probe = new Vector3()
const fitCam = new PerspectiveCamera()
const fitRight = new Vector3()
const fitUp = new Vector3()


/** True when the window is big enough to draw in. The camera is left alone while it is not. */
export const drawable = (w: number, h: number) => w >= 2 && h >= 2

/** The outline of something standing on the floor: its footprint, its name in front, its top. */
export function outline(out: Vector3[], x: number, z: number, half: number, top: number, name: number) {
  out.push(new Vector3(x - half, 0, z - half), new Vector3(x + half, 0, z - half), new Vector3(x - half, 0, z + half + name), new Vector3(x + half, 0, z + half + name), new Vector3(x, top, z - half))
}

export type Inset = { l: number; r: number; t: number; b: number }
export type Box = { x0: number; y0: number; x1: number; y1: number }

/**
 * Works out where the camera has to stand so that the given points fill the part of the window
 * that no panel covers, and sit in the middle of it. Returns the distance, and how far (in pixels)
 * the picture has to be shifted from the centre of the window. Given a box to keep clear (in window
 * pixels), it also says whether any of the points ended up inside it.
 */
export function frame(points: Vector3[], target: Vector3, azimuth: number, polar: number, fov: number, w: number, h: number, inset: Inset, nearest: number, clear?: Box) {
  // A window with no size (a hidden tab, a collapsed pane) has no answer. Returning a plain
  // middle distance keeps "not a number" out of the camera, which never recovers from one.
  const plain = { d: MathUtils.clamp(60, nearest, 170), sx: 0, sy: 0, hit: false }
  if (!drawable(w, h)) return plain
  const freeW = Math.max(160, w - inset.l - inset.r - 36)
  const freeH = Math.max(120, h - inset.t - inset.b - 28)
  const wantX = (inset.l - inset.r) / 2
  const wantY = (inset.b - inset.t) / 2
  const tan = Math.tan(MathUtils.degToRad(fov) / 2)
  fitCam.fov = fov
  fitCam.aspect = w / h
  fitCam.near = 0.5
  fitCam.far = 900
  fitCam.updateProjectionMatrix()
  let d = 60
  let sx = 0
  let sy = 0
  const stand = () => {
    fitCam.position.set(target.x + d * Math.sin(polar) * Math.sin(azimuth), target.y + d * Math.cos(polar), target.z + d * Math.sin(polar) * Math.cos(azimuth))
    fitCam.lookAt(target)
    fitCam.updateMatrixWorld()
    const unitsPerPx = (2 * d * tan) / h
    fitRight.setFromMatrixColumn(fitCam.matrixWorld, 0)
    fitUp.setFromMatrixColumn(fitCam.matrixWorld, 1)
    fitCam.position.addScaledVector(fitRight, -sx * unitsPerPx).addScaledVector(fitUp, -sy * unitsPerPx)
    fitCam.updateMatrixWorld()
  }
  // Perspective makes this a little circular (moving the camera changes the outline), so the
  // answer is refined a few times; it settles within a pixel.
  for (let i = 0; i < 9; i++) {
    stand()
    let x0 = Infinity
    let x1 = -Infinity
    let y0 = Infinity
    let y1 = -Infinity
    for (const p of points) {
      probe.copy(p).project(fitCam)
      const x = (probe.x * w) / 2
      const y = (probe.y * h) / 2
      x0 = Math.min(x0, x)
      x1 = Math.max(x1, x)
      y0 = Math.min(y0, y)
      y1 = Math.max(y1, y)
    }
    sx += wantX - (x0 + x1) / 2
    sy += wantY - (y0 + y1) / 2
    d = MathUtils.clamp(d * Math.max((x1 - x0) / freeW, (y1 - y0) / freeH), nearest, 170)
  }
  let hit = false
  if (clear) {
    stand()
    for (const p of points) {
      probe.copy(p).project(fitCam)
      const x = w / 2 + (probe.x * w) / 2
      const y = h / 2 - (probe.y * h) / 2
      if (x > clear.x0 && x < clear.x1 && y > clear.y0 && y < clear.y1) hit = true
    }
  }
  if (!Number.isFinite(d) || !Number.isFinite(sx) || !Number.isFinite(sy)) return plain
  return { d, sx, sy, hit }
}
