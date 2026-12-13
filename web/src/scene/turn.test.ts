import CameraControls from 'camera-controls'
import * as THREE from 'three'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { standAt } from './view'

// The real camera library, without a page: it is driven by calls and stepped by hand. The one
// thing it asks of a browser when no page is attached is a rectangle type to hold its size.
beforeAll(() => {
  vi.stubGlobal('DOMRect', class {})
  CameraControls.install({ THREE })
})
afterAll(() => vi.unstubAllGlobals())

const HOME = { polar: 0.96, distance: 60 }

function rig() {
  const camera = new THREE.PerspectiveCamera(38, 16 / 9, 0.1, 500)
  const c = new CameraControls(camera)
  const stand = (azimuth: number, glide: boolean) =>
    standAt(c, HOME.distance * Math.sin(HOME.polar) * Math.sin(azimuth), HOME.distance * Math.cos(HOME.polar), HOME.distance * Math.sin(HOME.polar) * Math.cos(azimuth), 0, 0, 0, glide)
  void stand(0, false)
  c.update(0.016)
  return { c, stand }
}

/** Lets a glide run to its end and returns how far the camera turned on the way, in radians. */
function travel(c: CameraControls) {
  let turned = 0
  let last = c.azimuthAngle
  for (let i = 0; i < 900; i++) {
    c.update(1 / 60)
    turned += Math.abs(c.azimuthAngle - last)
    last = c.azimuthAngle
  }
  return turned
}

const facing = (c: CameraControls) => Math.atan2(Math.sin(c.azimuthAngle), Math.cos(c.azimuthAngle))

describe('going back to a standing point after spinning the floor', () => {
  it.each([5700, -5700, 360 * 9 + 20, 350, -350, 181, 90])('takes the short way round after %i degrees', async (degrees) => {
    const { c, stand } = rig()
    void c.rotate(THREE.MathUtils.degToRad(degrees), 0, false)
    c.update(0.016)
    const before = facing(c)
    void stand(0, true)
    // Dropping whole turns must not move the picture.
    expect(facing(c)).toBeCloseTo(before, 6)
    // Never more than half a turn, however many turns were made.
    expect(travel(c)).toBeLessThanOrEqual(Math.PI + 0.01)
    expect(facing(c)).toBeCloseTo(0, 2)
  })

  it('keeps the angle the viewer chose without a spin when only the framing changes', () => {
    const { c, stand } = rig()
    void c.rotate(THREE.MathUtils.degToRad(5700), 0, false)
    c.update(0.016)
    // A decision opening or a panel resizing re-frames at the current angle.
    void stand(c.azimuthAngle, true)
    expect(travel(c)).toBeLessThan(0.01)
  })

  it('still turns when the viewer is spinning mid-glide', () => {
    const { c, stand } = rig()
    void c.rotate(THREE.MathUtils.degToRad(1500), 0, true)
    for (let i = 0; i < 5; i++) c.update(1 / 60)
    void stand(0, true)
    expect(travel(c)).toBeLessThanOrEqual(Math.PI + 0.01)
    expect(facing(c)).toBeCloseTo(0, 2)
  })
})
