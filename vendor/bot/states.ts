import {
  COMET_DOT,
  COMET_RIBBONS,
  DOT_PEAK,
  DOT_R,
  DOT_X,
  GLYPH_Z,
  NOTIF_ANGLE,
  NOTIF_DIST,
  NOTIF_MARGIN,
  NOTIF_POP,
  NOTIF_R,
  RINGS,
  SWOOSH,
  particles,
  type DotRender
} from './decor'
import { EYE_H, EYE_W, REST_GAZE } from './face'
import { TAU, clamp, easings, lerp } from './math'
import { glide, hopLoop, hopper, hump, life, path, ramp, recoil, settle, smooth } from './motion'
import { base, grounded, pair, type EyeCfg, type Pose } from './pose'
import {
  circle,
  hullOfCircles,
  polyPath,
  profileFromPolygon,
  silhouette,
  type Silhouette
} from './shape'
import { EXTRA_STATES, EXTRA_POSES, type ExtraStateId } from './states-extra'

export type { EyeCfg, Pose } from './pose'

/* --------------------------------------------------- formes non radiales */

/**
 * Barre du "!" vertical : enveloppe convexe de deux cercles.
 * Mesure : cercle haut (0, -0.505) r 0.132, cercle bas (0, +0.130) r 0.075,
 * flancs rectilignes. Elle est donc tronconique (rapport haut/bas 1.76).
 */
const BAR_UPRIGHT_CY = -0.1875
const BAR_UPRIGHT = profileFromPolygon(
  hullOfCircles(0, -0.505, 0.132, 0, 0.13, 0.075),
  0,
  BAR_UPRIGHT_CY
)

/** Barre du "!" penche : capsule pure (largeur constante 0.269, longueur 0.776). */
const BAR_ITALIC = profileFromPolygon(hullOfCircles(0, -0.2535, 0.1345, 0, 0.2535, 0.1345), 0, 0)

const barUpright = (pose: Partial<Silhouette> = {}): Silhouette => ({
  radii: [...BAR_UPRIGHT],
  rot: 0,
  cx: 0,
  cy: BAR_UPRIGHT_CY,
  sx: 1,
  sy: 1,
  ...pose
})

const barItalic = (pose: Partial<Silhouette> = {}): Silhouette => ({
  radii: [...BAR_ITALIC],
  rot: 0,
  cx: 0,
  cy: 0,
  sx: 1,
  sy: 1,
  ...pose
})

/**
 * Le point du "!" penche n'est pas un disque : c'est une goutte, bout rond
 * (r 0.118) du cote de la barre et pointe effilee a l'oppose, longueur 0.300
 * dans l'axe du glyphe. Centree sur le barycentre du bout rond.
 */
const TEAR = polyPath(hullOfCircles(0, 0, 0.118, 0, 0.172, 0.012))

/**
 * Le triangle ne tourne pas sur lui-meme : son centre decrit un cercle de
 * rayon 0.213 autour de l'origine (mesure). C'est ce decalage qui donne
 * l'impression qu'il bascule au lieu de pivoter sur place.
 */
const TRI_ORBIT = 0.213

function spinningTriangle(rot: number): Silhouette {
  return silhouette('triangle', {
    rot,
    cx: -TRI_ORBIT * Math.sin(rot),
    cy: TRI_ORBIT * Math.cos(rot)
  })
}

/* ------------------------------------------------------------------ etats */

export type StateId =
  | 'idle'
  | 'thinking'
  | 'wink'
  | 'wide'
  | 'alert'
  | 'notify'
  | 'exclaim'
  | 'sleep'
  | 'egg'
  | 'hexagon'
  | 'play'
  | 'orbit'
  | 'burst'
  | 'comet'
  /** chat: der Bloub verschlingt einen Drop (Vortex), ~1 s */
  | 'absorb'
  /** chat: loopender Sprech-Zustand mit pulsierendem Mund */
  | 'talk'
  /** Augen-Fokus: neugieriger Blick, der seitlich hin- und herschweift */
  | 'lookaround'
  /** Augen-Fokus: aufgedreht — grosse Augen, schnelles Hin- und Herspringen */
  | 'excited'
  /** Augen-Fokus: konzentriertes Starren mit zusammengekniffenen Augen */
  | 'focus'
  /** Augen-Fokus: misstrauischer Seitblick mit schmalerem Auge */
  | 'sideeye'
  /** Augen-Fokus: starrer, unblinzelnder Blick direkt nach vorn */
  | 'stare'
  /** Augen-Fokus: schnelles vertikales Abtasten (Lesen/Suchen) */
  | 'scan'
  /** Augen-Fokus: Schwindel — Augen kreisen, Koerper schwankt */
  | 'dizzy'
  /** Koerper+Augen: schuechternes Lurken — duckt sich und lugt nach oben */
  | 'peek'
  /** Aufwachen aus dem Tiefschlaf: strecken, Augen ploppen auf, kleiner Huepfer */
  | 'wake'
  /** Reaktion: "aha, jetzt hab ichs!" — Hopfer mit weiten Augen und Funken */
  | 'aha'
  /** Reaktion: "oh nein" — besorgtes Kopfschuetteln */
  | 'ohno'
  /** Reaktion: zustimmendes Nicken */
  | 'nod'
  /** Reaktion: klares Kopfschuetteln ("nein") */
  | 'shake'
  /** transition d'interface, pas une animation du catalogue : hors `SEQUENCE` */
  | 'swirl'
  /** Bloub's own moves, see `states-extra.ts` */
  | ExtraStateId

export interface StateDef {
  id: StateId
  /** duree de maintien quand la sequence complete est jouee */
  duration: number
  /**
   * duree en dessous de laquelle l'animation est coupee avant d'aboutir : le
   * "!" ne revient pas, le corps reste eclate. Elle se lit dans les constantes
   * de `pose` ci-dessous, elle ne se choisit pas. Absente = l'etat ignore le
   * temps ou boucle, n'importe quelle duree lui va (voir `MIN_BLOCK`).
   */
  minDuration?: number
  /** duree du morph d'entree */
  morph: number
  /** true = l'entree est masquee par un clignement, comme dans la video */
  blinkIn: boolean
  /**
   * true = le corps est la silhouette "au repos", donc remplacable par la forme
   * choisie dans le personnalisateur. Les etats qui dessinent leur propre forme
   * (le "!", les points, l'oeuf, le triangle...) valent false : c'est cette forme
   * la qui EST l'animation.
   */
  baseBody: boolean
  /**
   * true = l'etat porte le visage "au repos", donc remplacable par l'expression
   * choisie. Seul `idle` : les autres etats a visage ont une expression relevee
   * sur la video, c'est precisement ce qu'on reproduit.
   */
  baseFace: boolean
  pose(local: number): Pose
}

/** Mouth, wide while shut and round while open. */
const mouthPath = (rx: number, ry: number) => `M${-rx} 0A${rx} ${ry} 0 1 1 ${rx} 0A${rx} ${ry} 0 1 1 ${-rx} 0Z`

/** Time inside one pass of a move that may be held for longer. */
const loop = (t: number, length: number) => ((t % length) + length) % length

/** `lookaround`: where the eyes rest, in degrees. */
const LOOKS = [[0, 0], [0.1, -31], [0.95, 27], [1.65, 34], [2.35, -4], [2.75, 0]] as const

const WAKE_HOP = hopper({ crouch: 0.26, heights: [0.13] })
const AHA_HOP = hopper({ crouch: 0.24, heights: [0.2, 0.06], ground: 0.13 })
const EXCLAIM_HOP = hopper({ crouch: 0.3, heights: [0.16, 0.05], ground: 0.13 })

/** Onde de pulsation qui parcourt les trois points de gauche a droite. */
function dotPulse(t: number, index: number): number {
  const period = 1.25
  const duration = 0.56
  const offset = index * 0.17
  const p = ((((t - offset) % period) + period) % period)
  if (p >= duration) return 0
  return 0.5 - 0.5 * Math.cos((p / duration) * TAU)
}

function glyphZ(s: number): string {
  const w = s * 0.88
  const h = s * 1.05
  const t = s * 0.32
  const mid = s * 0.28
  return `M ${-w} ${-h} L ${w} ${-h} L ${w} ${-h + t} L ${-w + mid} ${h - t} L ${w} ${h - t} L ${w} ${h} L ${-w} ${h} L ${-w} ${h - t} L ${w - mid} ${-h + t} L ${-w} ${-h + t} Z`
}

export const STATES: StateDef[] = [
  {
    id: 'idle',
    duration: 2.4,
    morph: 0.45,
    blinkIn: false,
    baseFace: true,
    baseBody: true,
    pose: () => base()
  },

  {
    id: 'thinking',
    duration: 2.6,
    morph: 0.5,
    baseFace: false,
    baseBody: false,
    blinkIn: true,
    pose: (t) => {
      // Les points lateraux sortent des flancs de la boule
      const emerge = 0.3 + 0.7 * settle(t, 0.05, 1.5, 8)
      // each dot swells and hops as the wave passes, the wave comes in slowly
      const wave = (i: number) => dotPulse(t, i) * ramp(t, 0.1, 0.6)
      const mid = wave(1)
      return base({
        // la boule DEVIENT le point du milieu : le morph reste continu
        sil: circle(DOT_R * (1 + (DOT_PEAK - 1) * mid), { cx: DOT_X[1]!, cy: -0.13 * mid }),
        eyeAlpha: 0,
        bodyAlpha: 1 - 0.35 * (1 - mid) * ramp(t, 0.15, 0.6),
        dots: [0, 2].map((i) => {
          const k = wave(i)
          return {
            x: DOT_X[i]! * emerge,
            y: -0.13 * k,
            r: DOT_R * (1 + (DOT_PEAK - 1) * k),
            opacity: 0.65 + 0.35 * k
          }
        })
      })
    }
  },

  {
    id: 'wink',
    duration: 1.6,
    morph: 0.4,
    blinkIn: true,
    baseFace: false,
    baseBody: true,
    pose: (t) => {
      // leans in, snaps the eye shut with a little bounce, holds, lets go
      const shut = settle(t, 0.1, 2.1, 8) * (1 - ramp(t, 1.15, 1.6))
      const lean = settle(t, 0.02, 1.4, 6) * (1 - ramp(t, 1.05, 1.6))
      return base({
        sil: grounded(1 - 0.045 * hump(t, 0.02, 0.4) + 0.025 * lean, 0.05 * lean),
        offX: 0.03 * lean,
        gaze: { yaw: -5.37 - 3 * (1 - lean), pitch: 4.55 + 4 * (1 - lean), roll: 8.5 * lean - 1.8 },
        split: 16.25,
        // L'oeil ferme n'est pas l'oeil ouvert ecrase : c'est un tiret
        // horizontal PLUS LARGE que l'oeil ouvert (0.447 contre 0.236).
        eyes: [
          { w: 0.236, h: lerp(0.44, 0.464, shut), open: 1 },
          { w: lerp(0.236, 0.447, shut), h: Math.max(0.06, lerp(0.44, 0.089, shut)), open: 1, tilt: -5 * shut }
        ]
      })
    }
  },

  {
    id: 'wide',
    duration: 1.8,
    morph: 0.55,
    blinkIn: true,
    baseFace: false,
    baseBody: true,
    pose: (t) => {
      // startled: a duck, then eyes and body shoot up and swing in
      const pop = settle(t, 0.16, 1.7, 6)
      const calm = 1 - ramp(t, 1.25, 1.8)
      const tremble = Math.sin(t * TAU * 7) * 0.004 * hump(t, 0.5, 1.4)
      return base({
        sil: grounded(1 - 0.09 * hump(t, 0, 0.34) + 0.07 * pop * calm + tremble),
        offY: -0.03 * pop * calm,
        gaze: { yaw: 6.92, pitch: -19 + 8 * (1 - pop), roll: 10 * pop },
        split: 18.43,
        eyes: pair(0.356 * lerp(0.75, 1, pop), 0.875 * lerp(0.6, 1, pop * lerp(0.8, 1, calm)))
      })
    }
  },

  {
    id: 'alert',
    duration: 2.4,
    minDuration: 2,
    morph: 0.55,
    baseFace: false,
    baseBody: false,
    blinkIn: false,
    pose: (t) => {
      // Brush strokes: to the right on an upper bow, back on a lower one. Goes on
      // for as long as Bloub draws, the state may be held for minutes.
      const phase = (t / 2.2) * TAU
      const across = (p: number) => 0.5 - 0.5 * Math.cos(p + 0.32 * Math.sin(p))
      const stroke = across(phase)
      // the tip drags behind the hand
      const speed = across(phase + 0.12) - across(phase - 0.12)
      const x = stroke * 0.68 - 0.08
      const y = -0.325 - 0.075 * Math.sin(phase) + 0.02 * Math.sin(phase * 2)
      const tilt = ((17.7 - stroke * 4.5 + speed * 34) * Math.PI) / 180
      const press = 1 - 0.05 * Math.sin(phase) ** 2
      return base({
        sil: barItalic({ rot: tilt, cx: x, cy: y, sy: press }),
        eyeAlpha: 0,
        dots: [
          {
            // Der Tropfen folgt geschmeidig der Pinselspitze
            x: x - Math.sin(tilt + speed * 0.25) * 0.58,
            y: y + Math.cos(tilt + speed * 0.25) * 0.58,
            r: 0.118,
            d: TEAR,
            rot: ((tilt + speed * 0.4) * 180) / Math.PI,
            opacity: 1
          }
        ]
      })
    }
  },

  {
    /**
     * Looks around: over there, rests, over to the other side, rests, back. The
     * eyes go first, head and body come after, and every turn dips on its way.
     */
    id: 'lookaround',
    duration: 3.4,
    morph: 0.5,
    baseFace: false,
    baseBody: true,
    blinkIn: true,
    pose: (t) => {
      const yaw = (s: number) => path(loop(s, 3.4), LOOKS, 0.62)
      const now = yaw(t)
      const body = yaw(t - 0.11)
      // how much of a turn is under way
      const moving = clamp(Math.abs(yaw(t + 0.05) - yaw(t - 0.05)) / 16)
      return base({
        sil: grounded(1 + 0.03 * Math.abs(body / 30) ** 2 - 0.03 * moving, body * 0.0022),
        offX: body * 0.0028,
        gaze: { yaw: now, pitch: 4 - 9 * moving + 3 * Math.sin(t * 1.3), roll: body * 0.24 },
        split: 16.8,
        // Augen sind etwas grosser als Ruhe (aufmerksam), aber nicht weit
        eyes: pair(EYE_W * 1.12, EYE_H * (1.02 - 0.12 * moving))
      })
    }
  },

  {
    /**
     * Augen-Fokus: Aufgedreht/aufgeregt. Grosse runde Augen, kleine Huepfer mit
     * Squash/Stretch, der Blick tanzt in einer liegenden Acht mit.
     */
    id: 'excited',
    duration: 2.7,
    minDuration: 2.2,
    morph: 0.45,
    baseFace: false,
    baseBody: true,
    blinkIn: true,
    pose: (t) => {
      const env = ramp(t, 0, 0.35)
      const hop = hopLoop(t, 0.085, 0.15)
      const swing = Math.sin(t * TAU * 0.92)
      const dots = [0, 1, 2].map((i) => {
        const a = t * TAU * 0.8 + (i / 3) * TAU
        return {
          x: Math.cos(a) * 1.18,
          y: -0.55 + Math.sin(a) * 0.28 + 0.05 * Math.sin(t * TAU * 1.4 + i * 2),
          r: 0.05 + 0.02 * Math.sin(t * TAU * 1.6 + i),
          opacity: 0.55 + 0.35 * Math.sin(t * TAU * 1.3 + i * 2)
        }
      })
      return base({
        sil: grounded(lerp(1, hop.height, env), swing * 0.05 * env),
        offX: swing * 0.05 * env,
        offY: -hop.lift * env,
        gaze: { yaw: swing * 20 * env, pitch: -8 + Math.sin(t * TAU * 1.84) * 7 * env, roll: Math.sin((t - 0.08) * TAU * 0.92) * 7 * env },
        split: 18.6,
        eyes: pair(0.33, 0.66),
        dots
      })
    }
  },

  {
    /**
     * Augen-Fokus: Konzentration. Zusammengekniffene Augen, Koerper lehnt sich
     * vor. Shown for as long as the microphone listens, so it breathes and nods
     * along instead of holding still.
     */
    id: 'focus',
    duration: 2.4,
    morph: 0.5,
    baseFace: false,
    baseBody: true,
    blinkIn: true,
    pose: (t) => {
      const lean = settle(t, 0, 0.9, 5)
      const slow = Math.sin(t * TAU * 0.21)
      const nod = Math.sin(t * TAU * 0.47 + 0.6)
      const squint = 0.42 + 0.05 * Math.sin(t * TAU * 0.33)
      return base({
        sil: { ...grounded(1 + 0.012 * nod, slow * 0.03), sx: 1 + lean * 0.04, sy: 1 + lean * 0.03 + 0.012 * nod, cy: lean * 0.02 - 0.012 * nod },
        offX: slow * 0.018,
        gaze: { yaw: slow * 5, pitch: 4 + nod * 2.6, roll: slow * 5 },
        split: 14.2,
        eyes: pair(EYE_W * 0.62, EYE_H * squint)
      })
    }
  },

  {
    /**
     * Augen-Fokus: Misstrauischer Seitblick. Die Augen wandern zur Seite, halten
     * und schmaelern sich dabei, der Koerper zieht sich zurueck.
     */
    id: 'sideeye',
    duration: 2.6,
    morph: 0.5,
    baseFace: false,
    baseBody: true,
    blinkIn: true,
    pose: (t) => {
      const swing = (s: number) => ramp(s, 0.1, 0.85) * (1 - ramp(s, 1.85, 2.6))
      const eyes = swing(t)
      const body = swing(t - 0.12)
      // a second, closer look while he holds
      const doubt = hump(t, 0.95, 1.8)
      const yaw = eyes * 34 - 4 + doubt * 3
      const narrow = 1 - eyes * 0.3 - doubt * 0.12
      return base({
        sil: grounded(1 - 0.03 * body + 0.015 * doubt, -0.06 * body),
        offX: -0.04 * body,
        gaze: { yaw, pitch: 6 - 7 * hump(t, 0.1, 0.85) - doubt * 2, roll: 5 * body },
        split: 15.5,
        eyes: [
          { w: EYE_W * 0.8 * narrow + 0.02, h: EYE_H * 0.62 * (1 - 0.25 * doubt), open: 1 },
          { w: EYE_W * 0.8 * narrow + 0.02, h: EYE_H * 0.62 * (1 - 0.45 * doubt), open: 1 }
        ]
      })
    }
  },

  {
    /**
     * Augen-Fokus: Der Starre-Blick. Augen gross und unblinzelnd, Blick fest
     * nach vorn. Creeps closer the longer it lasts, then lets go with a start.
     */
    id: 'stare',
    duration: 2.8,
    minDuration: 2,
    morph: 0.55,
    baseFace: false,
    baseBody: true,
    blinkIn: false,
    pose: (t) => {
      const closer = ramp(t, 0.2, 2.1) * (1 - ramp(t, 2.25, 2.7))
      const start = recoil(t, 2.3, 1.8, 6) * ramp(t, 2.3, 2.45)
      return base({
        sil: { ...grounded(1 + 0.05 * closer + 0.07 * start), sx: 1 + 0.06 * closer - 0.04 * start },
        gaze: { yaw: 0, pitch: 14 - 5 * closer + 5 * start, roll: Math.sin(t * TAU * 0.3) * 2.5 },
        split: 17.5 + closer,
        eyes: pair(0.3 + 0.04 * closer, 0.72 + 0.1 * closer)
      })
    }
  },

  {
    /**
     * Augen-Fokus: Lesen. The eyes glide along a line, swing back in a bow and
     * start the next one a little lower; after three lines they return to the top.
     */
    id: 'scan',
    duration: 2.7,
    morph: 0.45,
    baseFace: false,
    baseBody: true,
    blinkIn: true,
    pose: (t) => {
      const LINE = 0.9
      const row = Math.floor(t / LINE)
      const k = t / LINE - row
      // along the line, then back to its beginning
      const back = ramp(k, 0.7, 1)
      const along = ramp(k, -0.12, 0.78) * (1 - back)
      const next = row % 3 === 2 ? -2 : 1
      const line = (row % 3) + next * back
      const yaw = -16 + 32 * along
      return base({
        sil: grounded(1, yaw * 0.0012),
        offX: yaw * 0.0014,
        gaze: { yaw, pitch: 9 - line * 9 + 5 * Math.sin(back * Math.PI) ** 2, roll: yaw * 0.12 },
        split: 16,
        eyes: pair(EYE_W * 0.95, EYE_H * (0.86 - line * 0.05))
      })
    }
  },

  {
    /**
     * Augen-Fokus: Schwindel. Die Augen kreisen Runde fuer Runde im Kopf, der
     * Koerper eiert gegengleich und faengt sich langsam.
     */
    id: 'dizzy',
    duration: 3.2,
    minDuration: 2.6,
    morph: 0.5,
    baseFace: false,
    baseBody: true,
    blinkIn: true,
    pose: (t) => {
      const drunk = ramp(t, 0, 0.5) * (1 - 0.85 * ramp(t, 1.9, 3.2))
      const a = t * TAU * 0.6
      // the body runs after the eyes, a third of a turn late
      const lag = a - 2
      return base({
        sil: grounded(1 + Math.sin(lag * 2) * 0.03 * drunk, Math.cos(lag) * 0.16 * drunk),
        offX: Math.cos(lag) * 0.085 * drunk,
        offY: Math.sin(lag) * 0.025 * drunk,
        // Yaw/Pitch beschreiben zusammen einen Kreis auf der Kugel
        gaze: { yaw: Math.cos(a) * 30 * drunk, pitch: 2 + Math.sin(a) * 21 * drunk, roll: Math.cos(lag) * 12 * drunk },
        // Verwirrte Augen (wie 'confus'): ein Auge gross und gekippt, das
        // andere zu einem flachen Quergestreiften gequetscht.
        split: 16.5,
        eyes: [
          { w: EYE_W * 1.08, h: EYE_H * 1.07, open: 1, tilt: -18 + 8 * Math.sin(a) },
          { w: EYE_W * 1.5, h: EYE_H * (0.41 + 0.1 * Math.cos(a)), open: 1, tilt: 14 + 8 * Math.cos(a) }
        ]
      })
    }
  },

  {
    /**
     * Koerper+Augen: Schuechternes Lurken. Duckt sich weg, kommt ein Stueck hoch
     * und lugt, erschrickt, duckt sich noch einmal und traut sich dann ganz.
     */
    id: 'peek',
    duration: 3,
    minDuration: 2.6,
    morph: 0.5,
    baseFace: false,
    baseBody: true,
    blinkIn: true,
    pose: (t) => {
      const duck = (s: number) => path(s, [[0, 0], [0.02, 1], [0.7, 0.5], [1.5, 1], [2.05, 0]], 0.55)
      const now = duck(t)
      const late = duck(t - 0.07)
      const side = path(t, [[0, 0], [0.55, -17], [1.05, 15], [1.75, 0]], 0.6)
      return base({
        sil: grounded(1 - now * 0.34),
        offX: side * 0.0016,
        // the lower he is, the more he looks up
        gaze: { yaw: side, pitch: 2 + late * 15, roll: side * 0.3 },
        split: 17,
        eyes: pair(0.24, 0.52)
      })
    }
  },

  {
    /**
     * Aufwachen aus dem Tiefschlaf: schlafend zusammengequetscht mit
     * geschlossenen Augen, dann ein tiefes Strecken, die Augen ploppen weit
     * auf und zum Schluss ein kleiner Freuden-Hupfer. Wird beim ersten
     * Kontakt nach dem Tiefschlaf gespielt.
     */
    id: 'wake',
    duration: 2.1,
    minDuration: 1.9,
    morph: 0.45,
    baseFace: false,
    baseBody: true,
    blinkIn: false,
    pose: (t) => {
      const asleep = 1 - ramp(t, 0.05, 0.55)
      const stretch = hump(t, 0.25, 1.15)
      const open = settle(t, 0.62, 1.9, 7)
      const hop = WAKE_HOP(t - 1)
      return base({
        sil: grounded((1 - asleep * 0.14) * (1 + stretch * 0.15) * hop.height, 0.05 * stretch),
        offY: -hop.lift,
        gaze: { yaw: 0, pitch: 10 + 8 * stretch - 14 * open + hop.lift * 40, roll: -6 * stretch },
        split: 16.5,
        eyes: pair(0.28 + 0.06 * open, 0.07 + 0.5 * open, -6 * (1 - ramp(t, 0.62, 0.9)))
      })
    }
  },

  {
    /**
     * Reaktion "aha, jetzt hab ichs!": kurzes Antizipations-Ducken, dann ein
     * spritziger Hopfer mit weit aufgerissenen Augen und Funken ueber dem Kopf.
     */
    id: 'aha',
    duration: 1.6,
    minDuration: 1.4,
    morph: 0.35,
    baseFace: false,
    baseBody: true,
    blinkIn: false,
    pose: (t) => {
      const hop = AHA_HOP(t)
      const open = settle(t, 0.16, 1.8, 7) * (1 - ramp(t, 1.15, 1.6))
      const dots = [0, 1, 2, 3].map((i) => {
        // sparks fly out in a fan, brake and fall a little
        const u = (t - 0.24 - i * 0.03) / 0.95
        const a = -Math.PI / 2 + (i - 1.5) * 0.52
        const out = 0.62 + 0.72 * (1 - Math.exp(-clamp(u) * 4))
        return {
          x: Math.cos(a) * out,
          y: -0.12 + Math.sin(a) * out + 0.22 * clamp(u) ** 2,
          r: 0.052 * (1 - 0.5 * smooth(u)),
          opacity: u > 0 && u < 1 ? 0.95 * life(u, 0.12, 0.5) : 0
        }
      })
      return base({
        sil: grounded(hop.height),
        offY: -hop.lift,
        gaze: { yaw: 0, pitch: lerp(4, -8, open) + AHA_HOP(t - 0.05).lift * 70, roll: 5 * open },
        split: lerp(16.5, 18.5, open),
        eyes: pair(lerp(0.24, 0.38, open), lerp(0.42, 0.62, open)),
        dots
      })
    }
  },

  {
    /**
     * Reaktion "oh nein": besorgtes Kopfschuetteln. Der Blick schuettelt
     * seitlich mit einer Einhuellenden (baut auf, ebbt sauber ab), die Augen
     * sind schraeg gestellt und wirken sorgenvoll. Der Koerper sackt ab.
     */
    id: 'ohno',
    duration: 2,
    minDuration: 1.7,
    morph: 0.45,
    baseFace: false,
    baseBody: true,
    blinkIn: true,
    pose: (t) => {
      const env = hump(t, 0, 2)
      const shake = (s: number) => Math.sin((s - 0.1) * TAU * 1.7) * env
      const now = shake(t)
      const body = shake(t - 0.08)
      const sink = ramp(t, 0.05, 0.7) * (1 - ramp(t, 1.5, 2))
      return base({
        sil: grounded(1 - 0.06 * sink, body * 0.05),
        offX: body * 0.035,
        // the chin draws a bow, low in the middle
        gaze: { yaw: now * 21, pitch: -3 - 5 * env * (1 - now * now) - 3 * sink, roll: body * 6 },
        split: 16,
        // Besorgte Augen: Oberkanten neigen sich schraeg nach innen (mirrored tilt)
        eyes: pair(0.22, 0.4, -22)
      })
    }
  },

  {
    /** Reaktion: zweifaches zustimmendes Nicken. */
    id: 'nod',
    duration: 1.6,
    minDuration: 1.4,
    morph: 0.4,
    baseFace: false,
    baseBody: true,
    blinkIn: true,
    pose: (t) => {
      const env = hump(t, 0, 1.6)
      const nod = (s: number) => Math.sin((s - 0.08) * TAU * 1.55) * env
      const now = nod(t)
      const body = nod(t - 0.07)
      return base({
        sil: grounded(1 + 0.045 * body, 0.02 * env),
        gaze: { yaw: 3 * env, pitch: 3 + now * 17, roll: 3 * env },
        split: 16,
        eyes: pair(EYE_W * 1.05, EYE_H * (0.95 - 0.1 * now))
      })
    }
  },

  {
    /** Reaktion: klares Kopfschuetteln — "nein". */
    id: 'shake',
    duration: 1.6,
    minDuration: 1.4,
    morph: 0.4,
    baseFace: false,
    baseBody: true,
    blinkIn: true,
    pose: (t) => {
      const env = hump(t, 0, 1.6)
      const shake = (s: number) => Math.sin((s - 0.06) * TAU * 1.85) * env
      const now = shake(t)
      const body = shake(t - 0.075)
      return base({
        sil: grounded(1 - 0.02 * env, body * 0.05),
        offX: body * 0.03,
        gaze: { yaw: now * 22, pitch: 4 - 6 * env * (1 - now * now), roll: body * 4 },
        split: 16,
        eyes: pair(EYE_W * 0.95, EYE_H * 0.9)
      })
    }
  },

  {
    id: 'notify',
    duration: 2.4,
    morph: 0.5,
    blinkIn: true,
    baseFace: false,
    baseBody: true,
    pose: (t) => {
      // The badge springs out of the rim and shoves him: first the eyes, then the body.
      const pop = settle(t, 0.22, 2, 7.5)
      const shove = settle(t, 0.28, 1.5, 6) * (1 - ramp(t, 1.8, 2.4))
      const pulse = 1 + 0.05 * Math.sin((t - 0.9) * TAU * 0.9) * ramp(t, 0.9, 1.4)
      const r = NOTIF_R * pop * pulse
      const a = (NOTIF_ANGLE * Math.PI) / 180
      return base({
        sil: grounded(1 - 0.05 * hump(t, 0.2, 0.6), -0.05 * shove),
        offX: -0.05 * shove,
        offY: 0.015 * shove,
        // le regard part a l'oppose de la pastille
        gaze: { yaw: -21.94 * shove, pitch: -5.82 * shove, roll: -12.2 * shove },
        split: 18.89,
        eyes: pair(lerp(0.3, 0.505, pop), lerp(0.42, 0.498, pop)),
        notif: {
          x: Math.cos(a) * NOTIF_DIST,
          y: Math.sin(a) * NOTIF_DIST,
          r,
          notch: r + NOTIF_MARGIN * clamp(pop)
        }
      })
    }
  },

  {
    id: 'exclaim',
    duration: 2,
    morph: 0.5,
    baseFace: false,
    baseBody: false,
    blinkIn: false,
    pose: (t) => {
      // jumps up as a bar, lands on its dot, sways out like a reed
      const hop = EXCLAIM_HOP(t)
      const sway = recoil(t, EXCLAIM_HOP.landed, 1.5, 3.2) * ramp(t, EXCLAIM_HOP.landed, EXCLAIM_HOP.landed + 0.12)
      const foot = 0.46
      const rot = sway * 0.16
      const reach = (foot - BAR_UPRIGHT_CY) * hop.height
      return base({
        // stands on `foot`, so it tips and squashes from there
        sil: barUpright({
          rot,
          cx: Math.sin(rot) * reach,
          cy: foot - Math.cos(rot) * reach - hop.lift * 1.5,
          sx: 1 / Math.sqrt(hop.height),
          sy: hop.height
        }),
        eyeAlpha: 0,
        dots: [
          {
            x: -0.012 - sway * 0.02,
            y: 0.526 - EXCLAIM_HOP(t - 0.05).lift * 0.55,
            r: 0.113 * (1 + 0.12 * recoil(t, EXCLAIM_HOP.landed, 2.4, 6)),
            opacity: 1
          }
        ]
      })
    }
  },

  {
    id: 'sleep',
    duration: 600,
    morph: 1.1,
    baseFace: false,
    baseBody: true,
    blinkIn: false,
    pose: (t) => {
      // Tiefes Schlafatmen: zuegig ein, langsam aus, kurze Pause
      const cycle = (t * TAU) / 3.6
      const breath = Math.sin(cycle + 0.5 * Math.sin(cycle))
      const late = Math.sin(cycle - 0.45 + 0.5 * Math.sin(cycle - 0.45))

      // Geschlossene schlafende Augen (friedlich zugezogene Schlitze)
      const sleepEyes = pair(0.28, 0.07 + 0.008 * late, -6)

      // 3 aufsteigende "Z", die wie an einer Schnur pendeln und oben ausgehen
      const numZs = 3
      const cycleDuration = 3.6
      const dots: DotRender[] = []

      for (let i = 0; i < numZs; i++) {
        const u = t / cycleDuration - i / numZs
        // the first ones wait for their turn instead of hanging in the air at once
        if (u <= 0) continue
        const progress = u % 1
        const rise = 1 - (1 - progress) ** 1.7
        const swing = Math.sin(progress * TAU * 0.95 + i * 1.8)
        const r = 0.05 + 0.095 * rise
        const opacity = 0.85 * life(progress, 0.25, 0.4)
        if (opacity > 0.01) {
          dots.push({
            x: 0.38 + i * 0.04 + rise * 0.62 + swing * 0.1 * progress,
            y: -0.12 - i * 0.03 - rise * 1.22,
            r,
            d: glyphZ(r),
            rot: -8 + i * 12 + Math.cos(progress * TAU * 0.95 + i * 1.8) * 18,
            opacity
          })
        }
      }

      return base({
        sil: grounded(0.96 + breath * 0.045, 0.025 * late),
        gaze: { yaw: 8, pitch: -12 + late * 2.5, roll: -4 + late * 2.5 },
        split: 16.5,
        eyes: sleepEyes,
        eyeAlpha: 0.9,
        dots
      })
    }
  },

  {
    id: 'egg',
    duration: 2.2,
    morph: 0.5,
    baseFace: false,
    baseBody: false,
    blinkIn: true,
    pose: (t) => {
      // tips over and rocks itself upright again, rolling on its round end
      const rock = recoil(t, 0.12, 0.95, 1.5) * ramp(t, 0.12, 0.5)
      const late = recoil(t - 0.07, 0.12, 0.95, 1.5) * ramp(t - 0.07, 0.12, 0.5)
      const rot = rock * 0.34
      return base({
        sil: silhouette('egg', { rot, cy: 0.05 * rock * rock }),
        offX: rot * 0.42,
        gaze: { yaw: 19.97 + late * 14, pitch: 26.01, roll: -17.1 + late * 20 },
        // les yeux se resserrent comme le corps
        split: 11.07,
        eyes: pair(0.164, 0.385)
      })
    }
  },

  {
    id: 'hexagon',
    duration: 2,
    morph: 0.5,
    baseFace: false,
    baseBody: false,
    blinkIn: true,
    pose: (t) => {
      // rolls on by one side like a nut, up over the corner and down onto the flat
      const turn = settle(t, 0.35, 1.3, 6.5)
      const rot = (Math.PI / 3) * (turn - 1)
      const corner = Math.sin(clamp(turn) * Math.PI) ** 2
      const late = settle(t, 0.43, 1.3, 6.5)
      return base({
        sil: silhouette('hexagon', { rot, cy: -0.05 * corner }),
        offX: -0.1 * corner,
        gaze: { yaw: 23.11 - 26 * (1 - late), pitch: 24.42 + 6 * corner, roll: -13.3 - 22 * (1 - late) },
        split: 13.37,
        eyes: pair(0.177, 0.411)
      })
    }
  },

  {
    id: 'play',
    duration: 2.2,
    morph: 0.55,
    baseFace: false,
    baseBody: false,
    blinkIn: true,
    pose: (t) => {
      const fade = ramp(t, 0.05, 0.5) * (1 - ramp(t, 1.6, 2.15))
      const sweepX = 0.45 - 0.9 * ramp(t, 0.1, 1.95)
      // pulls back, lunges to where it points, swings in
      const lunge = settle(t, 0.45, 1.5, 5) * (1 - ramp(t, 1.6, 2.2)) - 0.45 * hump(t, 0.08, 0.6)
      const late = settle(t, 0.53, 1.5, 5) * (1 - ramp(t, 1.6, 2.2)) - 0.45 * hump(t, 0.16, 0.68)
      const tri = spinningTriangle(0)
      return base({
        sil: { ...tri, cx: tri.cx + 0.09 * lunge, sx: 1 + 0.07 * lunge, sy: 1 - 0.05 * lunge },
        gaze: { yaw: 8 + 12 * late, pitch: -8, roll: -6 + 4 * late },
        split: 15,
        eyes: pair(0.18, 0.34),
        arcs: SWOOSH.map((s, i) => ({
          id: `sw${i}`,
          seed: { ...s, cx: sweepX + 0.05 * i * (0.5 - ramp(t, 0.1, 1.95)) },
          t,
          opacity: fade
        }))
      })
    }
  },

  {
    id: 'orbit',
    duration: 3.6,
    // le corps a fini de se relacher du triangle vers la boule a 1.6 + 0.9
    minDuration: 3,
    morph: 0.6,
    baseFace: false,
    baseBody: false,
    blinkIn: false,
    pose: (t) => {
      // Two full turns: gathers speed, about 1.3 turns a second in between
      // (measured: 1.25), and comes to rest on the angle it started from.
      const turns = ramp(t, 0, 3)
      const rot = -TAU * 2 * turns
      const speed = hump(t, 0.1, 2.9)
      // Le corps se relache du triangle vers la boule pendant l'orbite.
      const back = ramp(t, 1.5, 2.7)
      const tri = spinningTriangle(rot)
      const sil: Silhouette = {
        radii: tri.radii.map((r) => lerp(r, 1, back)),
        rot,
        cx: tri.cx * (1 - back),
        cy: tri.cy * (1 - back),
        sx: 1,
        sy: 1
      }
      const fade = ramp(t, 0.05, 0.8) * (1 - ramp(t, 2.6, 3.5))
      return base({
        sil,
        // the eyes swing around with the body, a little behind it
        gaze: {
          yaw: lerp(REST_GAZE.yaw, 0, speed) + Math.sin(-rot - 0.6) * 46 * speed * (1 - back * 0.6),
          pitch: lerp(REST_GAZE.pitch, 2, speed) - Math.cos(-rot - 0.6) * 16 * speed * (1 - back),
          roll: -13
        },
        eyes: pair(0.18, 0.34 + back * 0.07),
        // les anneaux entrent un par un sur 0.8 s
        arcs: RINGS.map((s, i) => ({
          id: `rg${i}`,
          seed: s,
          t,
          opacity: fade * ramp(t, i * 0.13, i * 0.13 + 0.45)
        }))
      })
    }
  },

  {
    /**
     * Entree dans la vue des reglages.
     *
     * SEUL etat qui n'est pas releve sur la video : il est CHOISI, comme la
     * couleur `--ink`. Il emprunte le vocabulaire d'`orbit` — les memes anneaux,
     * avec leurs parametres mesures — mais coupe court : 1 s au lieu de 3,4, la
     * moitie des anneaux, et aucun triangle.
     *
     * Les deux drapeaux a `true` sont tout l'interet de cet etat :
     *
     * - `baseBody` laisse la forme choisie remplacer le corps, donc la vue peut
     *   imposer le cercle et le galet ou la goutte y MORPHENT au lieu de sauter ;
     * - `baseFace` fait porter le visage de repos, donc le suivi du curseur
     *   s'applique des cette entree. Un etat qui aurait sa propre pose de regard
     *   (comme `orbit`) rendrait la main a l'etat suivant en pleine course, et
     *   les yeux sauteraient d'un coup a la reprise.
     *
     * Il n'est volontairement PAS dans `SEQUENCE` : ce n'est pas une animation du
     * catalogue, c'est une transition d'interface.
     */
    id: 'swirl',
    duration: 1.3,
    minDuration: 1.3,
    morph: 0.3,
    baseFace: true,
    baseBody: true,
    blinkIn: true,
    pose: (t) =>
      base({
        arcs: RINGS.slice(0, 3).map((s, i) => ({
          id: `sw${i}`,
          seed: s,
          t,
          opacity: ramp(t, i * 0.06, i * 0.06 + 0.3) * (1 - ramp(t, 0.8, 1.28))
        }))
      })
  },

  {
    id: 'burst',
    duration: 2.6,
    // le corps est recompose a 1.7 + 0.7
    minDuration: 2.5,
    morph: 0.45,
    baseFace: false,
    baseBody: false,
    blinkIn: false,
    pose: (t) => {
      // Swells for a moment, then falls into itself: 1.0 -> 0.166, mesure.
      const collapse = ramp(t, 0.12, 0.78)
      const regrow = settle(t, 1.55, 1.35, 6)
      const size = lerp(1 + 0.05 * hump(t, 0, 0.34), 0.166, collapse * (1 - clamp(regrow)))
      return base({
        sil: circle(size + 0.834 * (regrow - clamp(regrow))),
        eyeAlpha: (1 - ramp(t, 0.15, 0.5)) + ramp(t, 1.8, 2.15),
        dots: particles(t, 1),
        dotsBehind: true
      })
    }
  },

  {
    /**
     * Chat: der Bloub verschlingt einen Drop. A ring of dots comes out of him,
     * opens wide, is drawn back in and keeps turning in the middle while the
     * body shrinks into it. All of that is one movement without a seam: the dots
     * keep turning the same way, only faster. The state may be held as long as a
     * file hovers over him.
     */
    id: 'absorb',
    duration: 1.8,
    minDuration: 1.7,
    morph: 0.4,
    baseFace: true,
    baseBody: true,
    blinkIn: false,
    pose: (t) => {
      const N = 10
      const open = ramp(t, 0, 0.75)
      const close = ramp(t, 0.6, 1.45)
      const inside = Math.max(0, t - 1.1) * ramp(t, 1.1, 1.8)
      const ring = lerp(0.35 + 1.02 * open, 0.33 + 0.06 * Math.sin(inside * 2.1), close)
      // turns per second go from 0.6 to 1.4, `gathered` is that speed added up over time
      const u = clamp((t - 0.5) / 0.9)
      const gathered = 0.6 * t + 0.8 * (0.9 * u ** 4 * (u * (u - 3) + 2.5) + Math.max(0, t - 1.4))
      const dots = Array.from({ length: N }, (_, i) => {
        const a = (i / N) * TAU + gathered * TAU + i * 0.13
        const pulse = Math.sin(inside * 3.2 + i * 0.9) * close
        return {
          x: Math.cos(a) * ring,
          y: Math.sin(a) * ring * 0.92,
          r: 0.05 + 0.03 * open - 0.022 * close + 0.018 * pulse,
          opacity: ramp(t, 0, 0.3) * (0.88 + 0.1 * pulse)
        }
      })
      const gulp = hump(t, 0, 0.95)
      const gone = ramp(t, 0.75, 1.4)
      const size = (1 + gulp * 0.07) * (1 - 0.86 * gone)
      return base({
        sil: circle(1, { sx: size, sy: size }),
        bodyAlpha: 1 - ramp(gone, 0.8, 1),
        eyeAlpha: 1 - ramp(gone, 0.45, 0.85),
        dots
      })
    }
  },

  {
    /**
     * Chat: Sprechen. Loopender Zustand (grosse duration wie `idle`). The mouth
     * is a paper hole on the turning head. Syllables come in words, words have
     * pauses, and the body nods along: three rhythms that never line up.
     */
    id: 'talk',
    duration: 600,
    morph: 0.45,
    baseFace: true,
    baseBody: true,
    blinkIn: true,
    pose: (t) => {
      const syllable = 0.5 - 0.5 * Math.cos(t * TAU * 3.7 + 1.1 * Math.sin(t * TAU * 0.83))
      const word = smooth(0.5 + 0.62 * Math.sin(t * TAU * 0.61) + 0.38 * Math.sin(t * TAU * 1.07 + 1.3))
      const mouth = syllable * (0.25 + 0.75 * word) * ramp(t, 0, 0.35)
      const nod = Math.sin(t * TAU * 0.61 - 0.5)
      const sway = Math.sin(t * TAU * 0.23)
      return base({
        sil: grounded(1 + 0.016 * mouth + 0.014 * nod, 0.03 * sway),
        offX: 0.02 * sway,
        dots: [
          {
            x: 0,
            y: 0,
            face: { side: 0, below: 27 },
            r: 0.1,
            d: mouthPath(0.062 + 0.012 * mouth, 0.024 + 0.075 * mouth),
            opacity: 0.95 * ramp(t, 0.05, 0.3),
            color: 'paper'
          }
        ]
      })
    }
  },

  {
    id: 'comet',
    duration: 2.6,
    minDuration: 2.5,
    morph: 0.5,
    baseFace: false,
    baseBody: false,
    blinkIn: false,
    pose: (t) => {
      const collapse = ramp(t, 0.02, 0.62)
      const regrow = settle(t, 1.6, 1.35, 6)
      const fade = ramp(t, 0.1, 0.5) * (1 - ramp(t, 1.7, 2.25))
      return base({
        sil: circle(lerp(1, COMET_DOT, collapse * (1 - clamp(regrow))) + (1 - COMET_DOT) * (regrow - clamp(regrow)), {
          // the core is pulled along by its own tail
          cx: 0.04 * Math.sin(t * TAU * 0.58) * fade,
          cy: 0.03 * Math.cos(t * TAU * 0.58) * fade
        }),
        eyeAlpha: (1 - ramp(t, 0.05, 0.35)) + ramp(t, 1.85, 2.2),
        arcs: COMET_RIBBONS.map((s, i) => ({ id: `cm${i}`, seed: s, t, opacity: fade }))
      })
    }
  },

  ...EXTRA_STATES
]

export const STATE_BY_ID = new Map(STATES.map((s) => [s.id, s]))

/** Ordre de lecture de la sequence complete, calque sur la video de reference. */
/**
 * Date, en temps local, ou chaque etat est le plus lisible : c'est la pose que
 * montrent les vignettes et la planche. Rendu deterministe, donc comparable
 * d'une execution a l'autre. Le type force a couvrir tout nouvel etat.
 */
export const POSES: Record<StateId, number> = {
  idle: 1,
  thinking: 1.1,
  wink: 0.8,
  wide: 0.8,
  alert: 0.75,
  notify: 0.9,
  exclaim: 0.8,
  sleep: 3.4,
  egg: 0.8,
  hexagon: 0.8,
  play: 0.9,
  orbit: 1.2,
  swirl: 0.5,
  burst: 0.45,
  comet: 1.15,
  absorb: 0.7,
  talk: 0.6,
  lookaround: 1.45,
  excited: 0.9,
  focus: 1.2,
  sideeye: 1.3,
  stare: 1.6,
  scan: 0.55,
  dizzy: 1.8,
  peek: 1.4,
  wake: 1.1,
  aha: 0.42,
  ohno: 0.8,
  nod: 0.6,
  shake: 0.6,
  ...EXTRA_POSES
}

export const SEQUENCE: StateId[] = [
  'idle',
  'thinking',
  'wink',
  'wide',
  'alert',
  'notify',
  'exclaim',
  'sleep',
  'egg',
  'hexagon',
  'play',
  'orbit',
  'burst',
  'comet',
  'lookaround',
  'excited',
  'focus',
  'sideeye',
  'stare',
  'scan',
  'dizzy',
  'peek'
]
