import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { REST, hoverTracker } from './hover'

/** A tracker wired to a plain variable, with a record of every card change. */
function setup() {
  let card: string | null = null
  const changes: (string | null)[] = []
  const pointer = hoverTracker(
    () => card,
    (id) => {
      card = id
      changes.push(id)
    },
  )
  return { pointer, changes, card: () => card }
}

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

describe('hover cards', () => {
  it('opens a card once the pointer has rested on a service', () => {
    const { pointer, card } = setup()
    pointer.arrive('checkout')
    vi.advanceTimersByTime(REST.open - 1)
    expect(card()).toBe(null)
    vi.advanceTimersByTime(1)
    expect(card()).toBe('checkout')
  })

  it('shows nothing when the pointer only crosses a service', () => {
    const { pointer, changes } = setup()
    pointer.arrive('checkout')
    vi.advanceTimersByTime(40)
    pointer.leave('checkout')
    vi.advanceTimersByTime(1000)
    expect(changes).toEqual([])
  })

  it('keeps the card for a moment after the pointer leaves, then closes it', () => {
    const { pointer, card } = setup()
    pointer.arrive('checkout')
    vi.advanceTimersByTime(REST.open)
    pointer.leave('checkout')
    vi.advanceTimersByTime(REST.close - 1)
    expect(card()).toBe('checkout')
    vi.advanceTimersByTime(1)
    expect(card()).toBe(null)
  })

  it('moves to a neighbour when leaving the old service is reported first', () => {
    const { pointer, changes } = setup()
    pointer.arrive('checkout')
    vi.advanceTimersByTime(REST.open)
    pointer.leave('checkout')
    pointer.arrive('payments')
    vi.advanceTimersByTime(1000)
    expect(changes).toEqual(['checkout', 'payments'])
  })

  // Overlapping hit boxes can report the new service before the old one is left.
  it('moves to a neighbour when arriving at the new service is reported first', () => {
    const { pointer, changes } = setup()
    pointer.arrive('checkout')
    vi.advanceTimersByTime(REST.open)
    pointer.arrive('payments')
    pointer.leave('checkout')
    vi.advanceTimersByTime(1000)
    expect(changes).toEqual(['checkout', 'payments'])
  })

  it('does not restart the wait while the pointer keeps moving over one service', () => {
    const { pointer, card } = setup()
    pointer.arrive('checkout')
    vi.advanceTimersByTime(REST.open - 20)
    pointer.arrive('checkout')
    vi.advanceTimersByTime(20)
    expect(card()).toBe('checkout')
  })

  it('brings a card back when the pointer moves again after it was put away', () => {
    const { pointer, card } = setup()
    pointer.arrive('checkout')
    vi.advanceTimersByTime(REST.open)
    pointer.off()
    expect(card()).toBe(null)
    pointer.arrive('checkout')
    vi.advanceTimersByTime(REST.open)
    expect(card()).toBe('checkout')
  })

  it('puts the card away at once, and cancels one about to open, when the pointer leaves the scene', () => {
    const { pointer, changes } = setup()
    pointer.arrive('checkout')
    vi.advanceTimersByTime(REST.open)
    pointer.arrive('payments')
    pointer.off()
    vi.advanceTimersByTime(1000)
    expect(changes).toEqual(['checkout', null])
  })
})
