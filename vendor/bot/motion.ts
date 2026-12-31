import { TAU, clamp, lerp } from './math'

/**
 * How things move. Nothing on Bloub travels at constant speed or starts at full
 * speed: every value leaves slowly, arrives slowly and may swing past its goal.
 * All of these are pure functions of time, so a pose stays replayable.
 *
 * Pick by what the thing does:
 * - changes place or size and stays there: `ramp`, or `settle` when it should
 *   shoot past and swing back like jelly;
 * - goes out and comes back: `hump`;
 * - gets hit: `recoil`, it starts at full speed because the hit had one;
 * - looks from one point to the next: `path`;
 * - jumps: `hopper`.
 */

/** 0 to 1 without any speed at either end: the curve of a hand reaching out. */
export function smooth(k: number): number {
  const c = clamp(k)
  return c * c * c * (c * (c * 6 - 15) + 10)
}

/** Like `smooth`, but most of the way is done early and the rest is settling in. */
export const glide = (k: number) => smooth(1 - (1 - clamp(k)) ** 1.6)

/** 0 before `from`, 1 after `to`, `smooth` in between. */
export const ramp = (t: number, from: number, to: number) => smooth((t - from) / (to - from))

/** 0 to 1 and back to 0 between `from` and `to`, soft at both ends. */
export const hump = (t: number, from: number, to: number) => Math.sin(clamp((t - from) / (to - from)) * Math.PI) ** 2

/** Fade in over the first `a` and out over the last `b` of a 0..1 life. */
export const life = (k: number, a: number, b: number) => smooth(k / a) * smooth((1 - k) / b)

/**
 * 0 to 1 on a spring: starts from a standstill at `from`, shoots past and swings
 * in. `freq` in swings per second, a higher `damp` kills the swing sooner.
 */
export function settle(t: number, from: number, freq: number, damp: number): number {
  const u = t - from
  if (u <= 0) return 0
  const w = freq * TAU
  return 1 - Math.exp(-u * damp) * (Math.cos(u * w) + (damp / w) * Math.sin(u * w))
}

/** Wobble after a hit at `from`: 0, out, back, and dying away. */
export function recoil(t: number, from: number, freq: number, damp: number): number {
  const u = t - from
  return u <= 0 ? 0 : Math.exp(-u * damp) * Math.sin(u * freq * TAU)
}

/**
 * Walks through a list of `[time, value]` stops and rests at each one. A stop's
 * time is when the way there begins; the way takes `seconds`.
 */
export function path(t: number, stops: ReadonlyArray<readonly [number, number]>, seconds: number): number {
  let value = stops[0]![1]
  for (let i = 1; i < stops.length; i++) {
    const [at, to] = stops[i]!
    if (t <= at) break
    // each stop adds its own way, so a stop that comes early bends the path instead of cutting it
    value += (to - stops[i - 1]![1]) * glide((t - at) / seconds)
  }
  return value
}

export interface HopFrame {
  /** height of the feet above the ground, in ball radii */
  lift: number
  /** height of the body, 1 = round */
  height: number
  /** sideways place */
  x: number
}

export interface HopPlan {
  /** seconds of crouching before the first jump */
  crouch: number
  /** height of each jump, in ball radii */
  heights: readonly number[]
  /** seconds on the ground between two jumps */
  ground?: number
  /** where each jump lands, sideways */
  land?: readonly number[]
  /** ball radii per second squared; less looks lighter */
  gravity?: number
}

/**
 * Jumps the way a rubber ball does them. The body gathers speed in a crouch,
 * flies on a parabola, is squashed by exactly the speed it lands with and gives
 * it back to the next jump. The last landing swings out.
 */
export function hopper({ crouch, heights, ground = 0.15, land = [], gravity = 14 }: HopPlan) {
  const jumps: Array<{ up: number; down: number; speed: number; high: number; from: number; to: number }> = []
  let at = crouch
  heights.forEach((high, i) => {
    const air = Math.sqrt((8 * high) / gravity)
    jumps.push({ up: at, down: at + air, speed: (4 * high) / air, high, from: land[i - 1] ?? 0, to: land[i] ?? 0 })
    at += air + ground
  })
  const first = jumps[0]!
  const last = jumps[jumps.length - 1]!

  const frame = (t: number): HopFrame => {
    if (t <= 0) return { lift: 0, height: 1, x: 0 }
    if (t < crouch) {
      const k = t / crouch
      // ends at full height with the speed of the take-off
      return { lift: 0, height: 1 - first.speed * crouch * k * k * (1 - k), x: 0 }
    }
    for (let i = 0; i < jumps.length; i++) {
      const jump = jumps[i]!
      if (t < jump.down) {
        const k = (t - jump.up) / (jump.down - jump.up)
        // long while it is fast, round at the top
        const stretch = 0.024 * jump.speed * Math.sin(k * TAU) ** 2
        return { lift: 4 * jump.high * k * (1 - k), height: 1 + stretch, x: lerp(jump.from, jump.to, smooth(k)) }
      }
      const next = jumps[i + 1]
      if (next && t < next.up) {
        const wait = next.up - jump.down
        const k = (t - jump.down) / wait
        const squash = wait * (jump.speed * k * (1 - k) ** 2 + next.speed * k * k * (1 - k))
        return { lift: 0, height: 1 - squash, x: jump.to }
      }
    }
    const swing = 2.7
    return { lift: 0, height: 1 - (last.speed / (swing * TAU)) * recoil(t, last.down, swing, 6.5), x: last.to }
  }
  return Object.assign(frame, { takeOff: jumps.map((j) => j.up), landed: last.down })
}

/** The same jump again and again, for moves without an end. */
export function hopLoop(t: number, high: number, ground: number, gravity = 14): HopFrame {
  const air = Math.sqrt((8 * high) / gravity)
  const speed = (4 * high) / air
  const u = ((t % (air + ground)) + air + ground) % (air + ground)
  if (u < ground) {
    const k = u / ground
    return { lift: 0, height: 1 - ground * speed * k * (1 - k), x: 0 }
  }
  const k = (u - ground) / air
  return { lift: 4 * high * k * (1 - k), height: 1 + 0.024 * speed * Math.sin(k * TAU) ** 2, x: 0 }
}
