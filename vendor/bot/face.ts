import { TAU, clamp, createRng, lerp, loopNoise } from './math'
import { glide, smooth } from './motion'

/**
 * Les yeux sont peints sur une sphere, pas poses a plat.
 *
 * Mesure sur la video : l'oeil le plus proche du bord fait 0.69 fois la largeur
 * de l'autre, et son aire 0.663 fois — exactement le facteur de profondeur
 * (z = 0.669) d'un point de sphere a cette distance du centre. On modelise donc
 * une vraie orientation de tete : chaque oeil recupere le repere tangent de la
 * sphere, projete en orthographique. La compression et l'inclinaison en
 * decoulent toutes seules, c'est ce qui donne le volume.
 *
 * Les constantes ci-dessous ne sont pas choisies a la main : elles sortent d'un
 * ajustement du modele sur les positions et tailles relevees image par image
 * (erreur residuelle ~1 px sur un rayon de 190 px).
 */

type Vec3 = [number, number, number]

/** Demi-ecart des yeux sur la sphere, en degres (separation totale ~31deg). */
export const EYE_SPLIT = 15.46
/** Taille de l'oeil au repos, en unites de rayon de boule. */
export const EYE_W = 0.186
export const EYE_H = 0.412

/** Orientation de tete au repos, ajustee sur les frames de reference. */
export const REST_GAZE: HeadGaze = { yaw: 28.49, pitch: 28.62, roll: -13 }

export interface EyePose {
  x: number
  y: number
  /** matrice tangente 2x2 : [a b c d] au sens SVG matrix(a,b,c,d,e,f) */
  a: number
  b: number
  c: number
  d: number
  /** composante z de la normale : > 0 = face visible */
  depth: number
}

export interface HeadGaze {
  /** lacet, degres, positif = regarde a droite */
  yaw: number
  /** tangage, degres, positif = regarde en haut */
  pitch: number
  /** roulis, degres, inclinaison de la tete */
  roll: number
}

const deg = (d: number) => (d * Math.PI) / 180

/** Fait tourner deux vecteurs d'un repere orthonorme dans leur plan commun. */
function spin(u: Vec3, v: Vec3, angle: number): [Vec3, Vec3] {
  const c = Math.cos(angle)
  const s = Math.sin(angle)
  return [
    [u[0] * c + v[0] * s, u[1] * c + v[1] * s, u[2] * c + v[2] * s],
    [v[0] * c - u[0] * s, v[1] * c - u[1] * s, v[2] * c - u[2] * s]
  ]
}

/**
 * Repere de la tete puis des deux yeux.
 * Repere ecran : x a droite, y vers le bas, z vers le spectateur.
 * L'indice 0 est l'oeil interieur, l'indice 1 l'oeil exterieur.
 */
export function eyePoses(gaze: HeadGaze, scale: number, split = EYE_SPLIT): [EyePose, EyePose] {
  return [facePoint(gaze, scale, -split), facePoint(gaze, scale, split)]
}

/**
 * Any point of the face, in degrees to the right of and below the middle: eyes,
 * mouth, tears. It turns with the head, so nothing on the face is left behind.
 */
export function facePoint(gaze: HeadGaze, scale: number, side: number, below = 0): EyePose {
  let f: Vec3 = [0, 0, 1]
  let right: Vec3 = [1, 0, 0]
  let down: Vec3 = [0, 1, 0]

  // lacet : forward bascule vers right
  ;[f, right] = spin(f, right, deg(gaze.yaw))
  // tangage : forward bascule vers le haut (donc a l'oppose de down)
  ;[down, f] = spin(down, f, deg(gaze.pitch))
  // roulis : la tete penche dans son propre plan
  ;[right, down] = spin(right, down, deg(gaze.roll))

  let [ef, er] = spin(f, right, deg(side))
  if (below) [ef, down] = spin(ef, down, deg(below))
  return {
    x: ef[0] * scale,
    y: ef[1] * scale,
    a: er[0],
    b: er[1],
    c: down[0],
    d: down[1],
    depth: ef[2]
  }
}

/**
 * Vie au repos : derive lente du regard, saccades, clignements.
 *
 * Fonction pure du temps (aucun etat interne), donc pause, reprise et saut a
 * une date arbitraire donnent toujours la meme image. Les valeurs sont des
 * ECARTS a ajouter a la pose de l'etat courant.
 */
export interface Liveliness {
  dYaw: number
  dPitch: number
  dRoll: number
  /** 1 = oeil ouvert, 0 = ferme (ecrasement vertical en repere ecran) */
  lid: number
  driftX: number
  driftY: number
  /** how far the chest is raised, about -1 to 1 */
  breath: number
  /** Where he glances right now. `mix` 0 = nowhere, the pose alone decides. */
  glance: { yaw: number; pitch: number; mix: number }
}

/** How much one breath stretches the body. */
export const BREATH = 0.014
/** Largest drift of the middle, in ball radii. */
export const DRIFT = 0.011

const BLINK_RNG = createRng(0x5eed)
/** Calendrier de clignements pre-tire : deterministe et sans etat. */
const { times: BLINKS, period: BLINK_PERIOD } = (() => {
  const out: number[] = []
  let t = 1.4
  while (t < 900) {
    out.push(t)
    // 1.9 a 4.6 s entre deux clignements, plus un double clignement parfois
    t += 1.9 + BLINK_RNG() * 2.7
    if (BLINK_RNG() < 0.18) {
      out.push(t)
      t += 0.24
    }
  }
  // `t` is where the next blink would start, so the list repeats without a seam.
  return { times: out, period: t }
})()

/** Seconds from open to open. */
const BLINK_DUR = 0.22

/** Lid during a blink, `k` from 0 to 1: shuts fast, stays shut for a moment, opens slower. */
export function lidCurve(k: number): number {
  if (k <= 0 || k >= 1) return 1
  return k < 0.45 ? 1 - smooth(k / 0.4) : smooth((k - 0.45) / 0.55)
}

function blinkLid(time: number): number {
  // The pet runs for days: start over after the last blink instead of never blinking again.
  const t = time % BLINK_PERIOD
  for (let i = 0; i < BLINKS.length; i++) {
    const start = BLINKS[i]!
    if (t < start) break
    const k = (t - start) / BLINK_DUR
    if (k <= 1) return lidCurve(k)
  }
  return 1
}

const GLANCE_RNG = createRng(0x91a9)
/**
 * Every few seconds he looks at something: over there, sometimes at a second
 * spot, and back. Drawn once like the blinks, so any date gives the same image.
 */
const { stops: GLANCES, period: GLANCE_PERIOD } = (() => {
  const stops: Array<{ at: number; yaw: number; pitch: number; mix: number }> = [{ at: 0, yaw: 0, pitch: 6, mix: 0 }]
  let t = 3.2
  let side = -1
  while (t < 400) {
    const spots = GLANCE_RNG() < 0.35 ? 2 : 1
    for (let i = 0; i < spots; i++) {
      stops.push({ at: t, yaw: side * (6 + GLANCE_RNG() * 14), pitch: -3 + GLANCE_RNG() * 17, mix: 0.55 + GLANCE_RNG() * 0.3 })
      side = GLANCE_RNG() < 0.7 ? -side : side
      t += 0.9 + GLANCE_RNG() * 1.5
    }
    const before = stops[stops.length - 1]!
    stops.push({ ...before, at: t, mix: 0 })
    t += 3 + GLANCE_RNG() * 5
  }
  return { stops, period: t }
})()
/** Seconds a glance takes to get where it goes. */
const GLANCE_TIME = 0.62

function glanceAt(time: number): Liveliness['glance'] {
  const t = time % GLANCE_PERIOD
  let i = 0
  while (i + 1 < GLANCES.length && GLANCES[i + 1]!.at <= t) i++
  const to = GLANCES[i]!
  const from = GLANCES[Math.max(0, i - 1)]!
  const k = glide((t - to.at) / GLANCE_TIME)
  // coming from rest the spot is known at once: only the pull towards it grows
  const start = from.mix > 0 ? from : to
  return {
    yaw: lerp(start.yaw, to.yaw, k),
    // the head dips on its way, a turn is never a straight line
    pitch: lerp(start.pitch, to.pitch, k) - 5 * Math.sin(k * Math.PI) ** 2,
    mix: lerp(from.mix, to.mix, k)
  }
}

/** True while a glance is on its way: a loop that saves frames at rest should draw these fluently. */
export function glancing(time: number): boolean {
  const t = time % GLANCE_PERIOD
  return GLANCES.some((stop) => stop.at > 0 && t >= stop.at - 0.05 && t <= stop.at + GLANCE_TIME)
}

export interface LivelinessOptions {
  wander?: number
  blink?: boolean
  float?: boolean
}

export function liveliness(t: number, opt: LivelinessOptions = {}): Liveliness {
  const { wander = 1, blink = true, float = true } = opt

  // Periodes premieres entre elles : la derive ne se repete jamais a l'oeil.
  return {
    dYaw: (loopNoise(t, 11.3, 0.4) * 5.5 + loopNoise(t, 3.7, 2.1) * 1.6) * wander,
    dPitch: (loopNoise(t, 9.1, 1.3) * 4.2 + loopNoise(t, 4.3, 0.7) * 1.3) * wander,
    dRoll: loopNoise(t, 13.7, 3.2) * 2.2 * wander,
    lid: blink ? blinkLid(t) : 1,
    // Le corps ne se fige jamais : il flotte un peu et respire.
    driftX: float ? loopNoise(t, 7.9, 1.9) * DRIFT : 0,
    driftY: float ? loopNoise(t, 5.3, 0.3) * DRIFT : 0,
    // in quickly, out slowly, a short rest before the next one
    breath: float ? Math.sin((t / 3.6) * TAU + 0.45 * Math.sin((t / 3.6) * TAU)) : 0,
    glance: glanceAt(t)
  }
}

/**
 * Le clignement est un ecrasement VERTICAL en repere ecran autour du centre de
 * l'oeil (mesure : la largeur de bbox est conservee, la hauteur tombe a ~0.35),
 * pas un retrecissement le long de l'axe incline de la gelule. On le compose
 * donc apres la matrice tangente, en n'affectant que les sorties en y.
 */
export function blinkScale(lid: number): number {
  return 0.06 + 0.94 * clamp(lid)
}
