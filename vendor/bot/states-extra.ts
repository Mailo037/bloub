import type { DotRender } from './decor'
import { REST_GAZE, eyePoses, type HeadGaze } from './face'
import { TAU, clamp, createRng, easings, lerp } from './math'
import { base, pair } from './pose'
import { circle, type Silhouette } from './shape'
import type { StateDef } from './states'

/**
 * Bloub's own moves, on top of the catalogue measured from the reference video.
 *
 * To add one: append the id, a `StateDef` and the date of its most readable
 * frame. `states.ts` picks all three up. To let the AI play it, also list it in
 * `electron/chat/tools.cjs`.
 *
 * Rules the poses follow:
 * - pure functions of `t`, like every other state;
 * - they begin and end close to rest, so neither the way back nor a repeat snaps;
 * - `offX`/`offY` move the decor too, so subtract them for things left in the air;
 * - everything stays within 1.55 ball radii, where the SVG is cut off.
 */
export type ExtraStateId =
  | 'bounce'
  | 'spin'
  | 'wave'
  | 'dance'
  | 'juggle'
  | 'love'
  | 'laugh'
  | 'cry'
  | 'celebrate'
  | 'yawn'
  | 'sneeze'
  | 'melt'

/* ------------------------------------------------------------- helpers */

/** 0 -> 1 -> 0 while `t` runs from `from` to `to`. */
const hump = (t: number, from: number, to: number) => Math.sin(clamp((t - from) / (to - from)) * Math.PI)

/** 0 before `from`, 1 after `to`, eased in between. */
const ramp = (t: number, from: number, to: number) => easings.easeInOutCubic(clamp((t - from) / (to - from)))

/** Damped swing that starts at `from`: the wobble after a landing. */
const spring = (t: number, from: number, freq: number, damp: number) =>
  t < from ? 0 : Math.exp(-(t - from) * damp) * Math.cos((t - from) * freq * TAU)

/** Fade in over the first `a` and out over the last `b` of a 0..1 life. */
const life = (k: number, a: number, b: number) => clamp(k / a) * clamp((1 - k) / b)

/**
 * Squash and stretch that keeps the volume and the feet on the ground: the
 * bottom of the ball stays at y = 1 whatever the height.
 */
const grounded = (height: number, over: Partial<Silhouette> = {}): Silhouette =>
  circle(1, { sx: 1 / Math.sqrt(height), sy: height, cy: 1 - height, ...over })

/* -------------------------------------------------------------- glyphs */
/* All in ball radii and centred on the origin, like `GLYPH_Z`. */

const heart = (s: number) =>
  `M0 ${s * 0.92}C${-s * 1.35} ${-s * 0.05} ${-s * 0.95} ${-s} ${-s * 0.42} ${-s * 0.86}` +
  `C${-s * 0.18} ${-s * 0.8} 0 ${-s * 0.6} 0 ${-s * 0.42}` +
  `C0 ${-s * 0.6} ${s * 0.18} ${-s * 0.8} ${s * 0.42} ${-s * 0.86}` +
  `C${s * 0.95} ${-s} ${s * 1.35} ${-s * 0.05} 0 ${s * 0.92}Z`

const ellipse = (rx: number, ry: number) => `M${-rx} 0A${rx} ${ry} 0 1 1 ${rx} 0A${rx} ${ry} 0 1 1 ${-rx} 0Z`

/** Eighth note: round head, stem and a soft flag. */
const note = (s: number) =>
  `M${s * 0.3} ${-s}C${s * 0.42} ${-s * 0.55} ${s * 0.95} ${-s * 0.5} ${s * 0.86} ${s * 0.12}` +
  `C${s * 0.74} ${-s * 0.2} ${s * 0.5} ${-s * 0.26} ${s * 0.3} ${-s * 0.3}L${s * 0.3} ${s * 0.62}` +
  `A${s * 0.44} ${s * 0.36} 0 1 1 ${s * 0.1} ${s * 0.32}L${s * 0.1} ${-s}Z`

/** Falling drop, tip up. */
const drop = (s: number) =>
  `M0 ${-s * 1.35}C${s * 0.35} ${-s * 0.6} ${s * 0.8} ${-s * 0.2} ${s * 0.8} ${s * 0.3}` +
  `A${s * 0.8} ${s * 0.8} 0 1 1 ${-s * 0.8} ${s * 0.3}C${-s * 0.8} ${-s * 0.2} ${-s * 0.35} ${-s * 0.6} 0 ${-s * 1.35}Z`

/** Open laughing mouth: flat on top, round below. */
const grin = (w: number, h: number) =>
  `M${-w} 0Q0 ${h * 0.12} ${w} 0C${w} ${h * 0.75} ${w * 0.5} ${h} 0 ${h}C${-w * 0.5} ${h} ${-w} ${h * 0.75} ${-w} 0Z`

/** Arched happy eye, like a caret with round ends. */
const arch = (w: number, h: number, thick: number) =>
  `M${-w} ${h * 0.5}Q0 ${-h * 1.15} ${w} ${h * 0.5}A${thick / 2} ${thick / 2} 0 0 1 ${w - thick * 0.86} ${h * 0.5 + thick * 0.5}` +
  `Q0 ${-h * 1.15 + thick * 1.75} ${-w + thick * 0.86} ${h * 0.5 + thick * 0.5}A${thick / 2} ${thick / 2} 0 0 1 ${-w} ${h * 0.5}Z`

const chip = (w: number, h: number) => `M${-w} ${-h}H${w}V${h}H${-w}Z`

/* `r` is unused for shapes but the engine drops dots with r = 0. */
const shape = (d: string, x: number, y: number, over: Partial<DotRender> = {}): DotRender => ({
  x, y, r: 0.1, d, opacity: 1, ...over
})

/**
 * Capsule eyes cannot smile, so the happy moves draw their own: two arches at
 * the spot where the engine would put the eyes. Use together with `eyeAlpha: 0`.
 */
function happyEyes(gaze: HeadGaze, split: number, opacity: number, squeeze = 1): DotRender[] {
  return eyePoses(gaze, 1, split).map((eye) =>
    shape(arch(0.17 * Math.max(0.4, eye.depth), 0.2 * squeeze, 0.095), eye.x, eye.y, {
      color: 'paper',
      rot: (Math.atan2(eye.b, eye.a) * 180) / Math.PI,
      opacity
    })
  )
}

/** Happy eyes come in once the blink that hides the change has closed. */
const smileIn = (t: number) => clamp((t - 0.06) / 0.08)

/* -------------------------------------------------------------- colours */

const HEART_PINK = '#ef5f7d'
const TEAR_BLUE = '#7cc0f5'
/** Muted party colours, readable on light and dark desktops. */
const PARTY = ['#f2b84b', '#5fb8ea', '#ef6f7f', '#6fcf97', '#a98bea']

/* ----------------------------------------------------------- timelines */

/** Bounce hops: start, end and height in ball radii. */
const HOPS = [
  { from: 0.16, to: 0.66, h: 0.44 },
  { from: 0.66, to: 1.04, h: 0.24 },
  { from: 1.04, to: 1.3, h: 0.1 }
]

const HEARTS = Array.from({ length: 5 }, (_, i) => ({
  birth: 0.25 + i * 0.3,
  x: [-0.72, 0.62, -0.25, 0.86, 0.2][i]!,
  size: [0.15, 0.19, 0.13, 0.14, 0.17][i]!,
  sway: i * 1.9
}))

const CONFETTI_RNG = createRng(0xc0f3)
const CONFETTI = Array.from({ length: 26 }, (_, i) => {
  // fan out over the upper half, in two bursts that match the two hops
  const angle = -Math.PI * (0.06 + 0.88 * CONFETTI_RNG())
  const speed = 1.9 + CONFETTI_RNG() * 1.1
  return {
    birth: i % 2 ? 0.3 : 0.85,
    vx: Math.cos(angle) * speed * 0.95,
    vy: Math.sin(angle) * speed,
    spin: (CONFETTI_RNG() - 0.5) * 900,
    flip: 5 + CONFETTI_RNG() * 7,
    long: CONFETTI_RNG() > 0.35,
    color: PARTY[i % PARTY.length]!
  }
})

const PUFF_RNG = createRng(0x5e42)
const PUFF = Array.from({ length: 12 }, (_, i) => ({
  angle: Math.PI * (0.08 + ((i + PUFF_RNG() * 0.9) / 12) * 0.84),
  reach: 0.25 + PUFF_RNG() * 0.75,
  r: 0.022 + PUFF_RNG() * 0.05
}))

/* -------------------------------------------------------------- states */

const MOVES: StateDef[] = [
  {
    /** Three hops, each lower than the last, then a jelly landing. */
    id: 'bounce',
    duration: 1.9,
    minDuration: 1.9,
    morph: 0.18,
    baseFace: false,
    baseBody: true,
    blinkIn: false,
    pose: (t) => {
      let y = 0
      let height = 1 - 0.16 * hump(t, 0, 0.18)
      for (const hop of HOPS) {
        const k = (t - hop.from) / (hop.to - hop.from)
        if (k < 0 || k > 1) continue
        y = -4 * hop.h * k * (1 - k)
        // tall while fast, round at the top, flat for a moment on touch-down
        height = 1 + hop.h * 0.42 * Math.abs(1 - 2 * k) - 0.62 * hop.h * Math.max(0, 1 - Math.min(k, 1 - k) / 0.09)
      }
      const settled = HOPS[HOPS.length - 1]!.to
      if (t > settled) height = 1 - 0.07 * spring(t, settled, 3.4, 7)
      const joy = ramp(t, 0.1, 0.3) * (1 - ramp(t, 1.45, 1.85))
      return base({
        sil: grounded(height),
        offY: y,
        gaze: { yaw: lerp(REST_GAZE.yaw, 4, joy), pitch: lerp(REST_GAZE.pitch, 6 - y * 18, joy), roll: lerp(REST_GAZE.roll, 0, joy) },
        split: lerp(15.46, 18, joy),
        eyes: pair(lerp(0.186, 0.3, joy), lerp(0.412, 0.5, joy))
      })
    }
  },

  {
    /** Pirouette: the eyes run twice around the ball. */
    id: 'spin',
    duration: 1.7,
    minDuration: 1.7,
    morph: 0.2,
    baseFace: false,
    baseBody: true,
    blinkIn: false,
    pose: (t) => {
      const k = clamp((t - 0.18) / 1.05)
      const turning = k > 0 && k < 1
      const fast = Math.sin(k * Math.PI)
      const windUp = hump(t, 0, 0.3)
      return base({
        sil: grounded(1 - windUp * 0.08 + fast * 0.09 - 0.05 * spring(t, 1.23, 3, 6)),
        offY: -fast * 0.08,
        // full turns land on the same angle, so dropping them at the end is invisible
        gaze: {
          yaw: REST_GAZE.yaw - windUp * 16 + (turning ? easings.easeInOutCubic(k) * 720 : 0),
          pitch: REST_GAZE.pitch - fast * 20,
          roll: REST_GAZE.roll + 10 * spring(t, 1.23, 2.4, 5) * (t > 1.23 ? 1 : 0)
        },
        eyes: pair(0.2, 0.42 - fast * 0.08)
      })
    }
  },

  {
    /** Hello: a small round hand pops out and waves. */
    id: 'wave',
    duration: 2.1,
    minDuration: 2.1,
    morph: 0.3,
    baseFace: false,
    baseBody: true,
    blinkIn: true,
    pose: (t) => {
      const out = ramp(t, 0.1, 0.4) * (1 - ramp(t, 1.7, 2.05))
      const swing = Math.sin((t - 0.35) * TAU * 1.9) * ramp(t, 0.3, 0.5) * (1 - ramp(t, 1.55, 1.8))
      const a = (-38 + swing * 17) * (Math.PI / 180)
      const reach = lerp(0.8, 1.27, out)
      return base({
        sil: circle(1, { sy: 1 - 0.02 * swing, sx: 1 + 0.012 * swing }),
        offX: -0.05 * out,
        gaze: { yaw: 6, pitch: 10, roll: -7 * out - swing * 3 },
        split: 18,
        eyes: pair(0.24, 0.46),
        // ink on ink: the hand seems to slip out of the body
        dots: [{ x: Math.cos(a) * reach, y: Math.sin(a) * reach, r: 0.165 * (0.4 + 0.6 * out), opacity: clamp(out * 4) }]
      })
    }
  },

  {
    /** Sways to a beat of half a second while notes drift up. */
    id: 'dance',
    duration: 4,
    minDuration: 2,
    morph: 0.35,
    baseFace: false,
    baseBody: true,
    blinkIn: true,
    pose: (t) => {
      const env = ramp(t, 0, 0.4)
      const sway = Math.sin(t * TAU) * env
      const bob = Math.abs(Math.sin(t * TAU)) * env
      const dots = [0, 1, 2].flatMap((i) => {
        const k = (t / 1.8 + i / 3) % 1
        // no note before its own first cycle, so nothing appears in mid air
        if (t / 1.8 + i / 3 < 1 && i > 0 && k > t / 1.8) return []
        const side = i === 1 ? -1 : 1
        return [
          shape(note(0.19 + k * 0.05), side * (0.95 + k * 0.28 + Math.sin(k * TAU + i) * 0.08), -0.5 - k * 0.78, {
            rot: side * 10 + Math.sin(k * TAU * 1.5) * 14,
            opacity: life(k, 0.18, 0.35)
          })
        ]
      })
      const gaze = { yaw: sway * 8, pitch: 8 + bob * 5, roll: sway * 15 }
      return base({
        sil: grounded(0.93 + bob * 0.11, { rot: sway * 0.16 }),
        offX: sway * 0.15,
        offY: -bob * 0.05,
        gaze,
        split: 18,
        eyeAlpha: 0,
        dots: [...happyEyes(gaze, 18, smileIn(t)), ...dots]
      })
    }
  },

  {
    /** Shrinks a little and juggles three balls, eyes on the highest one. */
    id: 'juggle',
    duration: 4.2,
    minDuration: 3,
    morph: 0.4,
    baseFace: false,
    baseBody: true,
    blinkIn: true,
    pose: (t) => {
      const small = ramp(t, 0, 0.45) * (1 - ramp(t, 3.7, 4.15))
      const size = 1 - 0.3 * small
      let top = { x: 0, y: 9 }
      const dots = [0, 1, 2].map((i) => {
        const u = (t / 1.26 + i / 3) % 1
        // a high throw to the left, then a quick low pass back
        const high = u < 0.7
        const k = high ? u / 0.7 : (u - 0.7) / 0.3
        const x = high ? lerp(0.62, -0.62, k) : lerp(-0.62, 0.62, k)
        const y = -0.44 - 4 * (high ? 0.98 : 0.03) * k * (1 - k)
        if (y < top.y) top = { x, y }
        // the decor moves with the body; the throws stay where they are
        return { x, y: y - 0.34 * small, r: 0.115, opacity: small, color: PARTY[i]! }
      })
      const beat = Math.sin((t / 0.42) * TAU) * small
      return base({
        sil: circle(1, { sx: size * (1 + beat * 0.012), sy: size * (1 - beat * 0.018), cy: 0 }),
        offY: 0.34 * small,
        gaze: { yaw: lerp(REST_GAZE.yaw, top.x * 34, small), pitch: lerp(REST_GAZE.pitch, 24, small), roll: lerp(REST_GAZE.roll, top.x * -6, small) },
        split: lerp(15.46, 13, small),
        eyes: pair(lerp(0.186, 0.18, small), lerp(0.412, 0.3, small)),
        dots
      })
    }
  },

  {
    /** Heart eyes and a double heartbeat. */
    id: 'love',
    duration: 2.8,
    minDuration: 2,
    morph: 0.3,
    baseFace: false,
    baseBody: true,
    blinkIn: true,
    pose: (t) => {
      const p = (t % 0.95) / 0.95
      const beat = Math.exp(-(((p - 0.1) / 0.07) ** 2)) + 0.6 * Math.exp(-(((p - 0.3) / 0.08) ** 2))
      const tilt = Math.sin(t * TAU * 0.35) * 7
      const bloom = easings.easeOutCubic(clamp(t / 0.3)) * (1 - ramp(t, 2.5, 2.8))
      const eye = 0.19 * (1 + beat * 0.14) * bloom
      const eyes = [-1, 1].map((side) =>
        shape(heart(eye), side * 0.28 + tilt * 0.004, -0.12 + side * tilt * 0.006, { color: 'paper', rot: tilt })
      )
      const floating = HEARTS.flatMap((h) => {
        const k = (t - h.birth) / 1.25
        if (k <= 0 || k >= 1) return []
        return [
          shape(heart(h.size * (0.55 + 0.45 * easings.easeOutCubic(clamp(k * 3)))), h.x + Math.sin(k * 5 + h.sway) * 0.09, -0.72 - k * 0.68, {
            color: HEART_PINK,
            rot: Math.sin(k * 6 + h.sway) * 13,
            opacity: life(k, 0.15, 0.4)
          })
        ]
      })
      return base({
        sil: circle(1 + beat * 0.045),
        eyeAlpha: clamp(1 - bloom * 2),
        gaze: { yaw: 0, pitch: 7, roll: tilt },
        dots: [...eyes, ...floating]
      })
    }
  },

  {
    /** Shakes with laughter, eyes squeezed shut. */
    id: 'laugh',
    duration: 2,
    minDuration: 1.6,
    morph: 0.25,
    baseFace: false,
    baseBody: true,
    blinkIn: true,
    pose: (t) => {
      const env = ramp(t, 0, 0.25) * (1 - ramp(t, 1.55, 1.95))
      // two bursts with a breath in between
      const burst = env * (0.55 + 0.45 * Math.abs(Math.cos((t * Math.PI) / 1.1)))
      const ha = Math.sin(t * TAU * 5.2) * burst
      const open = env * (0.75 + 0.25 * ha)
      const smile = smileIn(t) * (1 - ramp(t, 1.8, 2))
      const gaze = { yaw: 2, pitch: 15 + ha * 3, roll: Math.sin(t * TAU * 0.9) * 7 * env }
      const mouth = shape(grin(0.22, 0.3 * open), 0.02, 0.1 - ha * 0.03, { color: 'paper', rot: gaze.roll, opacity: clamp(open * 3) })
      return base({
        sil: grounded(1 + ha * 0.035 + env * 0.02),
        offY: -Math.max(0, ha) * 0.05,
        gaze,
        split: 18.5,
        eyeAlpha: 1 - smile,
        dots: [...happyEyes(gaze, 18.5, smile, 0.9), ...(open > 0.05 ? [mouth] : [])]
      })
    }
  },

  {
    /** Slumps and sobs, tears roll off the cheeks. */
    id: 'cry',
    duration: 3.2,
    minDuration: 2.2,
    morph: 0.45,
    baseFace: false,
    baseBody: true,
    blinkIn: true,
    pose: (t) => {
      const sad = ramp(t, 0, 0.6) * (1 - ramp(t, 2.75, 3.15))
      const sob = Math.max(0, Math.sin(t * TAU * 1.25)) ** 3 * sad
      const dots = [0, 1, 2, 3].flatMap((i) => {
        const k = ((t - 0.45 - i * 0.34) % 1.36) / 1.1
        if (t < 0.45 + i * 0.34 || k <= 0 || k >= 1) return []
        const side = i % 2 ? 1 : -1
        return [
          shape(drop(0.075 + 0.02 * (i > 1 ? 1 : 0)), side * (0.34 + k * 0.1), 0.2 + k * k * 1.12, {
            color: TEAR_BLUE,
            opacity: life(k, 0.15, 0.3) * sad
          })
        ]
      })
      return base({
        sil: grounded(1 - 0.07 * sad + sob * 0.035),
        offY: -sob * 0.02,
        gaze: { yaw: 0, pitch: -6 + sob * 5, roll: Math.sin(t * TAU * 0.4) * 3 },
        split: 17,
        eyes: pair(0.21, 0.34 - sob * 0.12, -30),
        dots
      })
    }
  },

  {
    /** Two happy jumps in a shower of confetti. */
    id: 'celebrate',
    duration: 2.6,
    minDuration: 2.4,
    morph: 0.22,
    baseFace: false,
    baseBody: true,
    blinkIn: true,
    pose: (t) => {
      const jump = Math.max(hump(t, 0.2, 0.72) * 0.34, hump(t, 0.78, 1.28) * 0.28)
      const land = 0.13 * (hump(t, 0, 0.24) + hump(t, 0.68, 0.84)) + 0.09 * spring(t, 1.28, 3.2, 6) * (t > 1.28 ? 1 : 0)
      const dots = CONFETTI.flatMap((c) => {
        const u = t - c.birth
        const k = u / 1.35
        if (k <= 0 || k >= 1) return []
        const x = c.vx * u * (1 - 0.3 * u)
        const y = -0.45 + c.vy * u + 1.75 * u * u
        // turning over in the air: the short side breathes
        const h = 0.03 + 0.045 * Math.abs(Math.cos(u * c.flip))
        return [
          shape(c.long ? chip(0.085, h) : ellipse(0.06, h + 0.012), clamp(x, -1.5, 1.5), Math.max(-1.5, y) + jump, {
            color: c.color,
            rot: c.spin * u,
            opacity: life(k, 0.06, 0.3)
          })
        ]
      })
      const joy = 1 - ramp(t, 2, 2.55)
      return base({
        sil: grounded(1 + jump * 0.22 - land),
        offY: -jump,
        gaze: { yaw: Math.sin(t * TAU * 0.8) * 7 * joy, pitch: 12, roll: Math.sin(t * TAU * 0.8) * 8 * joy },
        split: 18.5,
        eyes: pair(0.31, lerp(0.4, 0.16, clamp(jump * 4)), 13),
        dots,
        dotsBehind: true
      })
    }
  },

  {
    /** One long yawn. Ends with heavy lids, right before falling asleep. */
    id: 'yawn',
    duration: 3,
    minDuration: 2.8,
    morph: 0.4,
    baseFace: false,
    baseBody: true,
    blinkIn: false,
    pose: (t) => {
      const wide = ramp(t, 0.25, 1.05) * (1 - ramp(t, 1.85, 2.3))
      const slump = ramp(t, 1.95, 2.5)
      const quiver = Math.sin(t * TAU * 6) * 0.012 * wide
      return base({
        sil: grounded(1 + 0.11 * wide - 0.05 * slump * (1 - ramp(t, 2.6, 3)) + quiver),
        gaze: { yaw: lerp(8, 2, wide), pitch: 4 + 17 * wide - 9 * slump, roll: -9 * wide - 3 },
        split: 17,
        eyes: pair(lerp(0.2, 0.31, wide), lerp(0.3 - 0.16 * slump, 0.075, wide), 9 * wide),
        dots:
          wide > 0.03
            ? [shape(ellipse(0.07 + 0.12 * wide, 0.03 + 0.25 * wide), -0.02, 0.3, { color: 'paper', opacity: clamp(wide * 5) })]
            : []
      })
    }
  },

  {
    /** Ah... ah... choo. */
    id: 'sneeze',
    duration: 2.4,
    minDuration: 2.2,
    morph: 0.3,
    baseFace: false,
    baseBody: true,
    blinkIn: false,
    pose: (t) => {
      const first = ramp(t, 0.1, 0.4) * (1 - 0.5 * ramp(t, 0.45, 0.65))
      const second = ramp(t, 0.68, 1.02)
      // sudden, but still a few frames long
      const snap = clamp((t - 1.12) / 0.08)
      const inhale = Math.max(first * 0.55, second) * (1 - snap)
      const choo = snap * Math.exp(-Math.max(0, t - 1.2) * 5)
      const after = ramp(t, 1.5, 1.8)
      const u = (t - 1.12) / 0.62
      const dots =
        u > 0 && u < 1
          ? PUFF.map((p) => {
              const out = 0.35 + p.reach * easings.easeOutCubic(u)
              return { x: Math.cos(p.angle) * out * 1.35, y: 0.42 + Math.sin(p.angle) * out, r: p.r * (1 + u), opacity: 0.8 * life(u, 0.08, 0.6) }
            })
          : []
      return base({
        sil: grounded(1 + 0.1 * inhale - 0.24 * choo * Math.cos(Math.max(0, t - 1.2) * TAU * 2.6)),
        offY: -0.05 * inhale + 0.03 * choo,
        gaze: { yaw: 4, pitch: 8 + 18 * inhale - 34 * choo, roll: -8 * inhale + 6 * choo },
        split: 17,
        eyes: pair(
          lerp(lerp(0.26, 0.31, inhale), 0.22, after),
          lerp(lerp(0.32, 0.09, Math.max(inhale, clamp(choo * 2))), 0.46, after * (1 - clamp(choo * 2))),
          lerp(16, 0, after)
        ),
        dots
      })
    }
  },

  {
    /** Melts into a puddle, thinks about it, and pulls itself together again. */
    id: 'melt',
    duration: 3.6,
    minDuration: 3.4,
    morph: 0.3,
    baseFace: false,
    baseBody: true,
    blinkIn: false,
    pose: (t) => {
      const m = ramp(t, 0.1, 1.15) * (1 - ramp(t, 2.25, 2.7))
      const back = t > 2.7 ? 0.13 * Math.sin((t - 2.7) * TAU * 2.2) * Math.exp(-(t - 2.7) * 4.5) : 0
      const height = 1 - 0.66 * m + back
      const ripple = Math.sin(t * TAU * 0.9) * 0.02 * m
      return base({
        // wider than volume-preserving would allow, but still inside the frame
        sil: circle(1, { sx: 1 + 0.42 * m - back * 0.5 + ripple, sy: height, cy: 1 - height }),
        gaze: { yaw: lerp(6, Math.sin(t * 1.6) * 14, m), pitch: 6 - 54 * m, roll: 0 },
        split: lerp(16, 15, m),
        eyes: pair(lerp(0.2, 0.27, m), lerp(0.42, 0.13, m))
      })
    }
  }
]

/**
 * Held longer than one pass (`durationSeconds` of the AI tool), a move repeats
 * instead of freezing on its last frame. That frame is held for as long as the
 * fade back to idle takes, so the fade never shows the beginning again. `dance`
 * has no end to begin with.
 */
const HOLD = 0.45
export const EXTRA_STATES: StateDef[] = MOVES.map((move) =>
  move.id === 'dance' ? move : { ...move, pose: (t) => move.pose(Math.min(t % (move.duration + HOLD), move.duration)) }
)

/** Date of the most readable frame, used by previews and by the eye fit. */
export const EXTRA_POSES: Record<ExtraStateId, number> = {
  bounce: 0.41,
  spin: 0.3,
  wave: 0.85,
  dance: 1.25,
  juggle: 1.6,
  love: 1.4,
  laugh: 0.7,
  cry: 1.4,
  celebrate: 1,
  yawn: 1.45,
  sneeze: 1.2,
  melt: 1.7
}
