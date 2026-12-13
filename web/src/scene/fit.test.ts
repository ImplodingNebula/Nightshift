import { readFileSync } from 'node:fs'
import { MathUtils, PerspectiveCamera, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'
import type { SystemInfo } from '../types'
import { drawable, frame, outline } from './fit'
import type { Inset } from './fit'
import { CREW_Z, DESK, LIB, TIER_X, TIER_Z, place } from './layout'
import { CRAWL, MAX_STEP, crawl, frameStep, sway } from './view'

// The real floor, outlined the way the camera outlines it.
const system = JSON.parse(readFileSync(new URL('../../../data/system.json', import.meta.url), 'utf8')) as SystemInfo
const floor: Vector3[] = []
for (const p of place(system).values()) outline(floor, p.x, p.z, 1.3, 3.2, 1.9)
outline(floor, LIB.x, LIB.z, 2.2, 3.4, 2)
outline(floor, DESK.x, DESK.z, 1.7, 3.4, 1.5)
floor.push(new Vector3(TIER_X - 1.9, 0, CREW_Z), new Vector3(TIER_X - 1.7, 0, TIER_Z.external))
const CENTRE = new Vector3(-1.5, 0, -3)
const FOV = 30

/** Stands a camera where the answer says and reports where the points land, in pixels from the middle. */
function seen(points: Vector3[], azimuth: number, polar: number, w: number, h: number, fit: { d: number; sx: number; sy: number }) {
  const cam = new PerspectiveCamera(FOV, w / h, 0.5, 900)
  cam.position.set(CENTRE.x + fit.d * Math.sin(polar) * Math.sin(azimuth), fit.d * Math.cos(polar), CENTRE.z + fit.d * Math.sin(polar) * Math.cos(azimuth))
  cam.lookAt(CENTRE)
  cam.updateMatrixWorld()
  const unitsPerPx = (2 * fit.d * Math.tan(MathUtils.degToRad(FOV) / 2)) / h
  cam.position.addScaledVector(new Vector3().setFromMatrixColumn(cam.matrixWorld, 0), -fit.sx * unitsPerPx)
  cam.position.addScaledVector(new Vector3().setFromMatrixColumn(cam.matrixWorld, 1), -fit.sy * unitsPerPx)
  cam.updateMatrixWorld()
  const box = { x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity, behind: 0 }
  const v = new Vector3()
  for (const p of points) {
    if (v.copy(p).applyMatrix4(cam.matrixWorldInverse).z > -0.5) box.behind++
    v.copy(p).project(cam)
    box.x0 = Math.min(box.x0, (v.x * w) / 2)
    box.x1 = Math.max(box.x1, (v.x * w) / 2)
    box.y0 = Math.min(box.y0, (v.y * h) / 2)
    box.y1 = Math.max(box.y1, (v.y * h) / 2)
  }
  return box
}

describe('framing the floor', () => {
  const windows: [string, number, number, Inset][] = [
    ['a run at 1440 by 900', 1440, 900, { l: 364, r: 374, t: 90, b: 170 }],
    ['the first screen at 1440 by 900', 1440, 900, { l: 500, r: 0, t: 8, b: 34 }],
    ['a run at 1920 by 1080', 1920, 1080, { l: 364, r: 374, t: 90, b: 170 }],
    ['a run at 1100 by 700', 1100, 700, { l: 364, r: 374, t: 90, b: 170 }],
  ]

  it.each(windows)('fills the free part of the window from every angle the viewer can reach: %s', (_, w, h, inset) => {
    const freeW = w - inset.l - inset.r - 36
    const freeH = h - inset.t - inset.b - 28
    // From nearly straight above to nearly level with the floor, all the way round.
    for (let polar = 0.12; polar <= 1.37; polar += 0.155)
      for (let azimuth = -Math.PI; azimuth < Math.PI; azimuth += Math.PI / 4) {
        const fit = frame(floor, CENTRE, azimuth, polar, FOV, w, h, inset, 24)
        const box = seen(floor, azimuth, polar, w, h, fit)
        const at = `polar ${polar.toFixed(2)} azimuth ${azimuth.toFixed(2)}`
        expect(box.behind, at).toBe(0)
        expect(Math.max((box.x1 - box.x0) / freeW, (box.y1 - box.y0) / freeH), at).toBeCloseTo(1, 1)
        expect(Math.abs((box.x0 + box.x1) / 2 - (inset.l - inset.r) / 2), at).toBeLessThan(3)
        expect(Math.abs((box.y0 + box.y1) / 2 - (inset.b - inset.t) / 2), at).toBeLessThan(3)
      }
  })

  it('gives a plain, usable answer for a window with no size instead of "not a number"', () => {
    for (const [w, h] of [[0, 0], [0, 900], [1440, 0], [1, 1]]) {
      const fit = frame(floor, CENTRE, 0, 0.98, FOV, w, h, { l: 0, r: 0, t: 0, b: 0 }, 24)
      expect(fit).toEqual({ d: 60, sx: 0, sy: 0, hit: false })
    }
    expect(drawable(0, 900)).toBe(false)
    expect(drawable(1440, 0)).toBe(false)
    expect(drawable(1440, 900)).toBe(true)
  })

  it('never hands back "not a number", whatever it is given', () => {
    const fit = frame([new Vector3(NaN, 0, 0)], CENTRE, 0, 0.98, FOV, 1440, 900, { l: 0, r: 0, t: 0, b: 0 }, 24)
    expect(fit).toEqual({ d: 60, sx: 0, sy: 0, hit: false })
  })
})

describe('coming back to a tab that was hidden', () => {
  it('counts a long gap as one short step', () => {
    expect(frameStep(1 / 60)).toBeCloseTo(1 / 60)
    expect(frameStep(600)).toBe(MAX_STEP)
    expect(frameStep(-5)).toBe(0)
    expect(frameStep(NaN)).toBe(0)
  })

  it('turns the floor no further after ten minutes away than in one ordinary slow frame', () => {
    const ordinary = Math.abs(sway(0, 1 / 60))
    expect(ordinary).toBeGreaterThan(0)
    // 0.0085 radians a second at most: a tenth of a second of it is under a twentieth of a degree.
    expect(Math.abs(sway(0, 600))).toBeLessThanOrEqual(0.0085 * MAX_STEP)
    expect(Math.abs(sway(0, 600))).toBeLessThan(MathUtils.degToRad(0.05))
  })
})

describe('trouble spreading along a line', () => {
  it('moves the dashes away from the service relied on: the offset falls', () => {
    expect(crawl(0, 0.016)).toBeLessThan(0)
    expect(crawl(3, 0.05)).toBeCloseTo(3 - CRAWL * 0.05, 9)
  })

  it('does not leap after a long gap between frames', () => {
    expect(crawl(0, 600)).toBeCloseTo(-CRAWL * MAX_STEP, 9)
    expect(crawl(2, Number.NaN)).toBe(2)
    expect(crawl(2, -1)).toBe(2)
  })
})
