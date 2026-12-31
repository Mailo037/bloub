import type { ArcSpec, DotRender } from './decor'
import { EYE_H, EYE_SPLIT, EYE_W, REST_GAZE, type HeadGaze } from './face'
import { circle, type Silhouette } from './shape'

/**
 * What a state draws at one instant, plus the neutral pose every state starts
 * from. Kept apart from `states.ts` so that state files can share it without
 * importing each other.
 */

export interface EyeCfg {
  /** largeur locale (axe court de la gelule), en unites de rayon de boule */
  w: number
  /** hauteur locale (axe long) */
  h: number
  /** 1 = ouvert, 0 = ferme */
  open: number
  /**
   * Inclinaison propre de la gelule, en degres, positif = le haut part a
   * droite. Appliquee APRES le repere tangent de la sphere. Sans elle, les deux
   * yeux penchent forcement du meme cote (le roulis de tete) et la colere comme
   * la tristesse, qui demandent des inclinaisons en miroir, sont hors de portee.
   */
  tilt?: number
}

export interface Pose {
  /** silhouette du corps, en unites de rayon de boule */
  sil: Silhouette
  /** decalage global du corps ET des yeux */
  offX: number
  offY: number
  gaze: HeadGaze
  /** demi-ecart des yeux sur la sphere, en degres */
  split: number
  /** [oeil interieur, oeil exterieur] */
  eyes: [EyeCfg, EyeCfg]
  /** opacite des yeux : sert aux etats sans visage */
  eyeAlpha: number
  bodyAlpha: number
  dots: DotRender[]
  arcs: ArcSpec[]
  notif: { x: number; y: number; r: number; notch: number } | null
  /** true = le decor passe derriere le corps (particules de l'eclatement) */
  dotsBehind: boolean
  /** How much of the glances of `liveliness` show: 1 at rest, 0 while a move decides where to look. */
  glance: number
}

export const pair = (w: number, h: number, tilt = 0): [EyeCfg, EyeCfg] => [
  { w, h, open: 1, tilt },
  { w, h, open: 1, tilt: tilt ? -tilt : 0 }
]

/**
 * Squash and stretch that keeps the volume and the feet on the ground: the
 * bottom of the ball stays at y = 1 whatever the height. `lean` tips it over.
 */
export const grounded = (height: number, lean = 0): Silhouette =>
  circle(1, { sx: 1 / Math.sqrt(height), sy: height, cy: 1 - height, rot: lean })

export function base(over: Partial<Pose> = {}): Pose {
  return {
    sil: circle(1),
    offX: 0,
    offY: 0,
    gaze: { ...REST_GAZE },
    split: EYE_SPLIT,
    eyes: pair(EYE_W, EYE_H),
    eyeAlpha: 1,
    bodyAlpha: 1,
    dots: [],
    arcs: [],
    notif: null,
    dotsBehind: false,
    glance: 0,
    ...over
  }
}
