import type { DotRender } from './decor'
import { REST_GAZE } from './face'
import { TAU, clamp, createRng, lerp } from './math'
import { hopper, hump, life, ramp, recoil, settle, smooth } from './motion'
import { base, grounded, pair } from './pose'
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
 * - movement comes from `motion.ts`: no plain `clamp(t / x)`, no `Math.abs` or
 *   `Math.max` on something that moves, no switching between two targets;
 * - things travel on curves, and something always follows a little later than the
 *   rest: eyes first, then the body, then what it carries;
 * - parts of the face (`face`) turn with the head, everything else hangs in the air;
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
 * Capsule eyes cannot smile, so the happy moves draw their own: two arches where
 * the engine would put the eyes. Use together with `eyeAlpha: 0`.
 */
const happyEyes = (split: number, opacity: number, squeeze = 1): DotRender[] =>
  [-split, split].map((side) =>
    shape(arch(0.165, 0.2 * squeeze, 0.095), 0, 0, { color: 'paper', face: { side, below: 0 }, opacity })
  )

/** Happy eyes come in while the blink that hides the change is shut. */
const smileIn = (t: number) => ramp(t, 0.08, 0.2)

/* -------------------------------------------------------------- colours */

const HEART_PINK = '#ef5f7d'
const TEAR_BLUE = '#7cc0f5'
/** Muted party colours, readable on light and dark desktops. */
const PARTY = ['#f2b84b', '#5fb8ea', '#ef6f7f', '#6fcf97', '#a98bea']

/* ----------------------------------------------------------- timelines */

/** Bounce: three jumps, each lower than the last, zigzagging back to the middle. */
const BOUNCE = hopper({ crouch: 0.32, heights: [0.44, 0.23, 0.09], land: [-0.1, 0.06, 0] })
/** Celebrate: two high ones. */
const CHEER = hopper({ crouch: 0.3, heights: [0.38, 0.3], land: [0.08, 0], ground: 0.17 })

/**
 * Juggling: three balls thrown from hand to hand. A ball flies `AIR` seconds on
 * a parabola from the inside of one hand to the outside of the other. During
 * `HOLD_BALL` the hand takes its speed, dips, and swings it back inside.
 */
const AIR = 0.74
const HOLD_BALL = 0.3
const LOOP = 2 * (AIR + HOLD_BALL)
const THROW = { outer: 0.86, inner: 0.46, y: -0.32, high: 0.78 }

function juggled(u: number): { x: number; y: number } {
  const half = AIR + HOLD_BALL
  const side = u < half ? 1 : -1
  const v = u % half
  const vx = (THROW.outer + THROW.inner) / AIR
  const vy = (4 * THROW.high) / AIR
  if (v < AIR) {
    const k = v / AIR
    return { x: side * lerp(THROW.inner, -THROW.outer, k), y: THROW.y - 4 * THROW.high * k * (1 - k) }
  }
  // Hermite curve: arrives with the speed of the flight, leaves with that of the next one
  const k = (v - AIR) / HOLD_BALL
  const near = k * (1 - k) ** 2 * HOLD_BALL
  const far = k * k * (1 - k) * HOLD_BALL
  return {
    x: side * (lerp(-THROW.outer, -THROW.inner, k * k * (3 - 2 * k)) - vx * near - vx * far),
    y: THROW.y + vy * near + vy * far
  }
}

const HEARTS = Array.from({ length: 5 }, (_, i) => ({
  birth: 0.3 + i * 0.29,
  x: [-0.72, 0.62, -0.25, 0.86, 0.2][i]!,
  size: [0.15, 0.19, 0.13, 0.14, 0.17][i]!,
  sway: i * 1.9
}))

const CONFETTI_RNG = createRng(0xc0f3)
const CONFETTI = Array.from({ length: 26 }, (_, i) => {
  // fan out over the upper half, in two bursts that leave with the two jumps
  const angle = -Math.PI * (0.05 + 0.9 * CONFETTI_RNG())
  const speed = 3.2 + CONFETTI_RNG() * 1.5
  return {
    birth: CHEER.takeOff[i % 2]! - 0.02 + CONFETTI_RNG() * 0.05,
    vx: Math.cos(angle) * speed,
    vy: Math.sin(angle) * speed,
    turn: (CONFETTI_RNG() - 0.5) * 520,
    flip: 5 + CONFETTI_RNG() * 6,
    sway: CONFETTI_RNG() * TAU,
    long: CONFETTI_RNG() > 0.35,
    color: PARTY[i % PARTY.length]!
  }
})
/** Paper is light: it loses its speed within about this many seconds, then sinks. */
const PAPER_DRAG = 0.3
const PAPER_SINK = 0.95

const PUFF_RNG = createRng(0x5e42)
const PUFF = Array.from({ length: 12 }, (_, i) => ({
  angle: Math.PI * (0.08 + ((i + PUFF_RNG() * 0.9) / 12) * 0.84),
  reach: 0.25 + PUFF_RNG() * 0.75,
  r: 0.022 + PUFF_RNG() * 0.05
}))

/* -------------------------------------------------------------- states */

const MOVES: StateDef[] = [
  {
    /** Three jumps, each lower than the last, then a jelly landing. */
    id: 'bounce',
    duration: 2.3,
    minDuration: 2.3,
    morph: 0.4,
    baseFace: false,
    baseBody: true,
    blinkIn: false,
    pose: (t) => {
      const hop = BOUNCE(t)
      // the face notices a moment later than the feet
      const late = BOUNCE(t - 0.06)
      const joy = ramp(t, 0.05, 0.45) * (1 - ramp(t, 1.75, 2.3))
      const lean = (hop.x - BOUNCE(t - 0.12).x) * 1.1
      return base({
        sil: grounded(hop.height, lean),
        offX: hop.x,
        offY: -hop.lift,
        gaze: {
          yaw: lerp(REST_GAZE.yaw, 3 + late.x * 60, joy),
          pitch: lerp(REST_GAZE.pitch, 3 + late.lift * 26, joy),
          roll: lerp(REST_GAZE.roll, late.x * 50, joy)
        },
        split: lerp(15.46, 18, joy),
        eyes: pair(lerp(0.186, 0.3, joy), lerp(0.412, 0.52, joy))
      })
    }
  },

  {
    /** Pirouette: winds up, turns once all the way around and swings out. */
    id: 'spin',
    duration: 2,
    minDuration: 2,
    morph: 0.4,
    baseFace: false,
    baseBody: true,
    blinkIn: false,
    pose: (t) => {
      const turn = ramp(t, 0.3, 1.45)
      const windUp = hump(t, 0, 0.62)
      const fast = hump(t, 0.36, 1.38)
      const out = settle(t, 1.3, 1.5, 5.5) - ramp(t, 1.3, 1.62)
      const degrees = -windUp * 22 + turn * 360 + out * 26
      return base({
        sil: grounded(1 - windUp * 0.1 + fast * 0.1 - out * 0.1, out * 0.12),
        offX: windUp * -0.03 + out * 0.05,
        offY: -fast * 0.1,
        // one full turn lands on the same angle, so dropping it at the end is invisible
        gaze: {
          yaw: REST_GAZE.yaw + degrees,
          pitch: REST_GAZE.pitch - fast * 22,
          roll: REST_GAZE.roll * (1 - fast * 0.6) + out * 14
        },
        eyes: pair(0.2, 0.42),
        // a ribbon trails the eyes around the back, so the turn can be followed all the way
        arcs: [0, 1].map((i) => ({
          id: `sp${i}`,
          seed: {
            a: 1.2 + i * 0.09,
            k: 0.24,
            tilt: -0.1,
            speed: -1,
            phase: 0.25 * TAU - ((REST_GAZE.yaw - 34 + i * 10) * Math.PI) / 180,
            sweep: 0.3 - i * 0.07,
            hue: 200 + i * 70,
            hueSpan: 90,
            width: 0.05 - i * 0.012,
            cx: 0,
            cy: 0.06
          },
          t: degrees / 360,
          opacity: hump(t, 0.42, 1.5)
        }))
      })
    }
  },

  {
    /** Hello: a small round hand pops out and waves. */
    id: 'wave',
    duration: 2.3,
    minDuration: 2.3,
    morph: 0.4,
    baseFace: false,
    baseBody: true,
    blinkIn: true,
    pose: (t) => {
      const home = 1 - ramp(t, 1.75, 2.2)
      const out = settle(t, 0.12, 1.7, 7) * home
      const env = ramp(t, 0.3, 0.7) * (1 - ramp(t, 1.45, 1.9))
      const beat = (s: number) => Math.sin((s - 0.3) * TAU * 1.75) * env
      const swing = beat(t)
      // the hand reaches a little further in the middle of a swing, like on an elbow
      const a = (-36 + swing * 20) * (Math.PI / 180)
      const reach = lerp(0.72, 1.25 + 0.035 * (1 - swing * swing) * env, out)
      const drag = beat(t - 0.09)
      return base({
        sil: grounded(1 + 0.02 * drag + 0.03 * hump(t, 0.1, 0.5), -0.05 * out - drag * 0.03),
        offX: -0.05 * out - 0.015 * drag,
        gaze: { yaw: 7 + drag * 4, pitch: 10 + 3 * out, roll: -8 * out - drag * 4 },
        split: 18,
        eyes: pair(0.24, 0.46),
        // ink on ink: the hand seems to slip out of the body
        dots: [
          { x: Math.cos(a) * reach, y: Math.sin(a) * reach, r: 0.165 * (0.45 + 0.55 * out), opacity: ramp(t, 0.1, 0.2) * ramp(home, 0, 0.3) }
        ]
      })
    }
  },

  {
    /** Sways to a beat of half a second while notes drift up. */
    id: 'dance',
    duration: 4,
    minDuration: 2,
    morph: 0.5,
    baseFace: false,
    baseBody: true,
    blinkIn: true,
    pose: (t) => {
      const env = ramp(t, 0, 0.6)
      const sway = Math.sin(t * TAU) * env
      // hips first, head after
      const head = Math.sin((t - 0.07) * TAU) * env
      const dots = [0, 1, 2].flatMap((i) => {
        // each note waits for its own first turn, so nothing appears in mid air
        const u = t / 1.9 - i / 3
        if (u <= 0) return []
        const k = u % 1
        // left and right in turn, across all three
        const side = (i + 3 * Math.floor(u)) % 2 ? -1 : 1
        const drift = Math.sin(k * TAU * 1.2 + i)
        return [
          shape(note(0.15 + 0.08 * smooth(k * 2)), side * (0.94 + k * 0.26 + drift * 0.09), -0.42 - 0.9 * Math.sin((k * Math.PI) / 2), {
            rot: side * 8 + Math.cos(k * TAU * 1.2 + i) * 14,
            opacity: life(k, 0.25, 0.4)
          })
        ]
      })
      return base({
        // low in the middle, tall at the sides: the hips draw a bow, not a line
        sil: grounded(0.93 + sway * sway * 0.12, sway * 0.16),
        offX: sway * 0.16,
        offY: -0.05 * sway * sway,
        gaze: { yaw: head * 9, pitch: 7 + head * head * 6, roll: head * 15 },
        split: 18,
        eyeAlpha: 0,
        dots: [...happyEyes(18, smileIn(t)), ...dots]
      })
    }
  },

  {
    /** Shrinks a little and juggles three balls, eyes on whatever flies highest. */
    id: 'juggle',
    duration: 4.4,
    minDuration: 3,
    morph: 0.45,
    baseFace: false,
    baseBody: true,
    blinkIn: true,
    pose: (t) => {
      const small = ramp(t, 0, 0.55) * (1 - ramp(t, 3.75, 4.35))
      const shown = ramp(t, 0.2, 0.6) * (1 - ramp(t, 3.6, 4))
      const size = 1 - 0.3 * small
      const at = [0, 1, 2].map((i) => juggled((((t + (i * LOOP) / 3) % LOOP) + LOOP) % LOOP))
      // every ball pulls at the eyes, a high one much more: no jump from one to the next
      let sum = 0
      let lookX = 0
      let lookY = 0
      for (const ball of at) {
        const pull = Math.exp(-ball.y * 4)
        sum += pull
        lookX += ball.x * pull
        lookY += ball.y * pull
      }
      lookX /= sum
      lookY /= sum
      // one catch per third of a loop, left and right in turn
      const beat = (t / LOOP) * TAU
      const lean = Math.sin(beat * 3) * small
      const bob = Math.cos(beat * 6) * small
      return base({
        sil: { ...grounded(size * (1 - bob * 0.02), lean * 0.05), sx: size * (1 + bob * 0.012), cy: 0 },
        offX: lean * 0.03,
        offY: 0.34 * small,
        gaze: {
          yaw: lerp(REST_GAZE.yaw, lookX * 30, small),
          pitch: lerp(REST_GAZE.pitch, 14 - (lookY + 0.6) * 22, small),
          roll: lerp(REST_GAZE.roll, lookX * -8, small)
        },
        split: lerp(15.46, 15, small),
        eyes: pair(lerp(0.186, 0.25, small), lerp(0.412, 0.42, small)),
        // the decor moves with the body; the throws stay where they are
        dots: at.map((ball, i) => ({
          x: ball.x - lean * 0.03,
          y: ball.y - 0.34 * small,
          r: 0.115 * (0.4 + 0.6 * shown),
          opacity: shown,
          color: PARTY[i]!
        }))
      })
    }
  },

  {
    /** Heart eyes and a double heartbeat. */
    id: 'love',
    duration: 3,
    minDuration: 2,
    morph: 0.45,
    baseFace: false,
    baseBody: true,
    blinkIn: true,
    pose: (t) => {
      // lub-dub, soft on both sides
      const p = (t % 0.98) / 0.98
      const beat = hump(p, 0.02, 0.34) + 0.55 * hump(p, 0.3, 0.62)
      const after = (() => {
        const q = ((t - 0.05 + 0.98) % 0.98) / 0.98
        return hump(q, 0.02, 0.34) + 0.55 * hump(q, 0.3, 0.62)
      })()
      const sway = Math.sin(t * TAU * 0.42) * ramp(t, 0, 0.6)
      const late = Math.sin((t - 0.12) * TAU * 0.42) * ramp(t, 0, 0.6)
      const bloom = settle(t, 0.1, 1.9, 8) * (1 - ramp(t, 2.6, 2.95))
      const eyes = [-17, 17].map((side) =>
        shape(heart(0.2 * (1 + after * 0.13) * bloom), 0, 0, { color: 'paper', face: { side, below: 0 }, opacity: ramp(bloom, 0, 0.25) })
      )
      const floating = HEARTS.flatMap((h) => {
        const k = (t - h.birth) / 1.35
        if (k <= 0 || k >= 1) return []
        // let go fast, slower and slower on the way up, swinging like a leaf
        const up = Math.sin((k * Math.PI) / 2)
        const leaf = Math.sin(k * 5.5 + h.sway)
        return [
          shape(heart(h.size * settle(k, 0, 1.5, 7)), h.x + leaf * 0.1, -0.62 - up * 0.72, {
            color: HEART_PINK,
            rot: Math.cos(k * 5.5 + h.sway) * 14,
            opacity: life(k, 0.2, 0.45)
          })
        ]
      })
      return base({
        sil: { ...grounded(1 + beat * 0.045, sway * 0.07), sx: 1 + beat * 0.035 },
        offX: sway * 0.05,
        eyeAlpha: 1 - ramp(t, 0.08, 0.2) * (1 - ramp(t, 2.8, 3)),
        gaze: { yaw: late * 5, pitch: 9 + late * late * 4, roll: late * 8 },
        split: 17,
        dots: [...eyes, ...floating]
      })
    }
  },

  {
    /** Shakes with laughter, eyes squeezed shut. */
    id: 'laugh',
    duration: 2.3,
    minDuration: 1.8,
    morph: 0.4,
    baseFace: false,
    baseBody: true,
    blinkIn: true,
    pose: (t) => {
      const env = ramp(t, 0.02, 0.4) * (1 - ramp(t, 1.65, 2.2))
      // two bursts with a breath in between, the second one weaker
      const burst = env * (0.62 + 0.38 * Math.cos((t / 1.05) * TAU))
      const ha = Math.sin(t * TAU * 4.6)
      const lateHa = Math.sin((t - 0.035) * TAU * 4.6)
      const back = Math.sin(t * TAU * 0.62) * env
      const open = env * (0.72 + 0.2 * burst + 0.1 * lateHa * burst)
      const smile = smileIn(t) * (1 - ramp(t, 2.05, 2.3))
      return base({
        sil: grounded(1 + ha * 0.03 * burst + env * 0.02, back * 0.07),
        offX: back * 0.05,
        offY: -0.025 * burst * (1 + ha),
        gaze: { yaw: back * 6, pitch: 13 + 5 * burst + lateHa * 2 * burst, roll: back * 9 },
        split: 18.5,
        eyeAlpha: 1 - smile,
        dots: [
          ...happyEyes(18.5, smile, 0.92 - 0.1 * lateHa * burst),
          shape(grin(0.21, 0.3 * open), 0, 0, { color: 'paper', face: { side: 0, below: 17 }, opacity: ramp(open, 0.08, 0.35) })
        ]
      })
    }
  },

  {
    /** Slumps and sobs, tears roll off the cheeks. */
    id: 'cry',
    duration: 3.4,
    minDuration: 2.2,
    morph: 0.6,
    baseFace: false,
    baseBody: true,
    blinkIn: true,
    pose: (t) => {
      const sad = ramp(t, 0, 0.8) * (1 - ramp(t, 2.8, 3.4))
      // shoulders jerk up with each sob and sink slowly
      const sob = (s: number) => {
        const k = (((s - 0.5) % 0.86) + 0.86) % 0.86
        return hump(k ** 0.75, 0, 0.8) * ramp(s, 0.4, 0.8) * sad
      }
      const now = sob(t)
      const late = sob(t - 0.06)
      const sway = Math.sin(t * TAU * 0.32)
      const dots = [0, 1, 2, 3].flatMap((i) => {
        const born = 0.55 + i * 0.36
        if (t <= born) return []
        const k = ((t - born) % 1.44) / 1.2
        if (k >= 1) return []
        const side = i % 2 ? 1 : -1
        // wells up at the eye, hugs the cheek, then falls faster and faster
        const roll = ramp(k, 0.08, 0.75)
        return [
          shape(drop((0.066 + 0.014 * (i > 1 ? 1 : 0)) * smooth(k * 5)), side * (0.33 + 0.27 * Math.sin((roll * Math.PI) / 2)), 0.16 + 1.12 * k ** 2.4, {
            rot: side * -14 * hump(k, 0.05, 0.7),
            color: TEAR_BLUE,
            opacity: life(k, 0.12, 0.28) * sad
          })
        ]
      })
      return base({
        sil: grounded(1 - 0.09 * sad + now * 0.05, sway * 0.03 * sad),
        offX: sway * 0.02 * sad,
        gaze: { yaw: sway * 4, pitch: lerp(6, -9, sad) + late * 7, roll: sway * 4 - 3 * sad },
        split: 17,
        eyes: pair(0.21, 0.36 - late * 0.13, -28 * smooth(sad * 1.5)),
        dots
      })
    }
  },

  {
    /** Two happy jumps in a shower of confetti. */
    id: 'celebrate',
    duration: 2.9,
    minDuration: 2.5,
    morph: 0.4,
    baseFace: false,
    baseBody: true,
    blinkIn: true,
    pose: (t) => {
      const hop = CHEER(t)
      const late = CHEER(t - 0.05)
      const joy = ramp(t, 0, 0.3) * (1 - ramp(t, 2.1, 2.85))
      const sway = Math.sin((t - 0.3) * TAU * 0.75) * joy
      const dots = CONFETTI.flatMap((c) => {
        const u = t - c.birth
        const k = u / 1.55
        if (k <= 0 || k >= 1) return []
        // shot up, stopped by the air, then fluttering down
        const spent = PAPER_DRAG * (1 - Math.exp(-u / PAPER_DRAG))
        const flutter = Math.sin(u * c.flip + c.sway)
        const x = c.vx * spent + flutter * 0.05 * smooth(u * 2)
        const y = -0.55 + PAPER_SINK * u + (c.vy - PAPER_SINK) * spent
        // turning over in the air: the short side breathes
        const h = 0.028 + 0.045 * Math.cos(u * c.flip + c.sway) ** 2
        return [
          shape(c.long ? chip(0.082, h) : ellipse(0.06, h + 0.012), x - hop.x, y + hop.lift, {
            color: c.color,
            rot: c.turn * spent * 3 + flutter * 24,
            opacity: life(k, 0.07, 0.4)
          })
        ]
      })
      const up = clamp(late.lift / 0.38)
      return base({
        sil: grounded(hop.height, sway * 0.06),
        offX: hop.x,
        offY: -hop.lift,
        gaze: { yaw: sway * 8, pitch: 10 + late.lift * 16, roll: sway * 9 },
        split: 18.5,
        // squeezed with joy at the top
        eyes: pair(0.3, lerp(0.42, 0.17, smooth(up)), 13 * smooth(up)),
        dots,
        dotsBehind: true
      })
    }
  },

  {
    /** One long yawn. Ends with heavy lids, right before falling asleep. */
    id: 'yawn',
    duration: 3.6,
    minDuration: 3.2,
    morph: 0.55,
    baseFace: false,
    baseBody: true,
    blinkIn: false,
    pose: (t) => {
      const wide = ramp(t, 0.2, 1.3) * (1 - ramp(t, 1.85, 2.45))
      // the mouth opens a moment after the head goes back
      const mouth = ramp(t, 0.35, 1.35) * (1 - ramp(t, 1.8, 2.3))
      const slump = ramp(t, 2, 2.8)
      const up = 1 - ramp(t, 3, 3.6)
      const quiver = Math.sin(t * TAU * 5) * 0.008 * ramp(wide, 0.6, 1)
      // two small smacks once it is over
      const smack = hump(t, 2.5, 2.8) + 0.8 * hump(t, 2.82, 3.12)
      const gape = mouth + smack * 0.2
      return base({
        sil: grounded(1 + 0.13 * wide - 0.06 * slump * up + quiver + smack * 0.012, -0.05 * wide),
        offX: -0.03 * wide,
        gaze: { yaw: lerp(9, 1, wide), pitch: 5 + 18 * wide - 9 * slump, roll: -10 * wide - 3 },
        split: 17,
        eyes: pair(lerp(0.2, 0.31, wide), lerp(0.32 - 0.18 * slump, 0.075, wide), 9 * wide),
        dots: [
          shape(ellipse(0.05 + 0.14 * mouth + 0.04 * smack, 0.02 + 0.26 * mouth + 0.035 * smack), 0, 0, {
            color: 'paper',
            face: { side: 0, below: 24 },
            opacity: ramp(gape, 0.03, 0.18)
          })
        ]
      })
    }
  },

  {
    /** Ah... ah... choo. */
    id: 'sneeze',
    duration: 2.7,
    minDuration: 2.4,
    morph: 0.4,
    baseFace: false,
    baseBody: true,
    blinkIn: false,
    pose: (t) => {
      const first = ramp(t, 0.05, 0.5) * (1 - ramp(t, 0.46, 0.8))
      const second = ramp(t, 0.68, 1.18)
      // the fastest thing Bloub does, but even a sneeze has a start
      const snap = ramp(t, 1.16, 1.38)
      const inhale = (first * 0.55 + second) * (1 - snap)
      const choo = snap * (1 - ramp(t, 1.36, 1.95))
      const shudder = recoil(t, 1.3, 2.6, 4) * ramp(t, 1.3, 1.45)
      const after = ramp(t, 1.75, 2.2)
      const u = (t - 1.24) / 0.8
      const dots =
        u > 0 && u < 1
          ? PUFF.map((p) => {
              const out = 0.35 + 0.85 * p.reach * (1 - Math.exp(-u * 4))
              return {
                x: Math.cos(p.angle) * out * 1.35,
                y: 0.42 + Math.sin(p.angle) * out + 0.16 * u * u,
                r: p.r * (0.6 + 1.1 * smooth(u * 1.4)),
                opacity: 0.8 * life(u, 0.15, 0.7)
              }
            })
          : []
      return base({
        sil: grounded(1 + 0.12 * inhale - 0.17 * choo + 0.09 * shudder, -0.06 * inhale + 0.05 * choo),
        offX: -0.04 * inhale + 0.03 * choo,
        offY: -0.05 * inhale,
        gaze: { yaw: 4, pitch: 8 + 16 * inhale - 22 * choo, roll: -9 * inhale + 6 * choo + 5 * shudder },
        split: 17,
        eyes: pair(
          lerp(0.26 + 0.05 * inhale, 0.22, after),
          lerp(0.34, 0.09, smooth(inhale + choo * 1.6)) + 0.12 * after,
          16 * (1 - after) * smooth(0.4 + inhale + choo)
        ),
        dots
      })
    }
  },

  {
    /** Melts into a puddle, thinks about it, and pulls itself together again. */
    id: 'melt',
    duration: 4,
    minDuration: 3.7,
    morph: 0.45,
    baseFace: false,
    baseBody: true,
    blinkIn: false,
    pose: (t) => {
      // sags slowly at first, like wax, and springs back up
      const down = ramp(t, 0, 1.45)
      const m = down * (1 - settle(t, 2.4, 1.25, 4.6))
      const flat = clamp(m)
      const ripple = Math.sin(t * TAU * 0.8) * 0.025 * flat
      const look = Math.sin((t - 1) * 1.9) * flat
      return base({
        // wider than volume-preserving would allow, but still inside the frame
        sil: { ...grounded(1 - 0.64 * m, look * 0.02), sx: 1 + 0.42 * m + ripple, cy: 0.64 * m },
        offX: look * 0.02,
        gaze: { yaw: lerp(6, look * 17, flat), pitch: lerp(6, 16, flat), roll: look * 3 },
        split: lerp(16, 13, flat),
        eyes: pair(lerp(0.2, 0.2, flat), lerp(0.42, 0.44, flat))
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
const HOLD = 0.7
export const EXTRA_STATES: StateDef[] = MOVES.map((move) =>
  move.id === 'dance' ? move : { ...move, pose: (t) => move.pose(Math.min(t % (move.duration + HOLD), move.duration)) }
)

/** Date of the most readable frame, used by previews and by the eye fit. */
export const EXTRA_POSES: Record<ExtraStateId, number> = {
  bounce: 0.57,
  spin: 0.3,
  wave: 0.85,
  dance: 1.25,
  juggle: 1.6,
  love: 1.4,
  laugh: 0.7,
  cry: 1.5,
  celebrate: 1,
  yawn: 1.55,
  sneeze: 1.36,
  melt: 1.9
}
