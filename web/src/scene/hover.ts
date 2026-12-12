// Which thing on the floor the pointer is on, and when its card should follow.

/** How long the pointer rests before a card opens, swaps to a neighbour, or closes (milliseconds). */
export const REST = { open: 120, swap: 70, close: 150 }

/**
 * Follows the pointer over the things on the floor. `shown` reads which card is up and `show`
 * changes it.
 *
 * What the pointer is on is noted at once; the card follows after a short rest and stays for a
 * moment after the pointer leaves, so crossing the map does not make cards flash. Leaving one
 * thing and arriving at the next are kept apart: whichever of the two is reported first, the card
 * ends up on the thing the pointer is on.
 */
export function hoverTracker(shown: () => string | null, show: (id: string | null) => void) {
  let on: string | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  let waiting = false

  const settle = () => {
    clearTimeout(timer)
    waiting = false
    const up = shown()
    if (up === on) return
    waiting = true
    timer = setTimeout(
      () => {
        waiting = false
        if (shown() !== on) show(on)
      },
      on ? (up ? REST.swap : REST.open) : REST.close,
    )
  }

  return {
    /** True while the pointer is somewhere over the scene. */
    inside: false,
    /** The pointer is on this thing (reported on entering it and on every move over it). */
    arrive(id: string) {
      if (on === id && (waiting || shown() === id)) return
      on = id
      settle()
    },
    /** The pointer left this thing. Ignored when it has already arrived somewhere else. */
    leave(id: string) {
      if (on !== id) return
      on = null
      settle()
    },
    /** Put the card away now: the pointer left the scene, or what is on screen changed. */
    off() {
      clearTimeout(timer)
      waiting = false
      on = null
      if (shown()) show(null)
    },
  }
}
