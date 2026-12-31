import { arcRender, type ArcRender, type DotRender } from './decor'
import { blendExpression, type BotExpression } from './expressions'
import { decalageDesYeux } from './eyefit'
import { BREATH, blinkScale, eyePoses, facePoint, lidCurve, liveliness, type EyePose } from './face'
import { TAU, clamp, lerp, r2 } from './math'
import { glide } from './motion'
import {
  blend,
  capsulePath,
  closedPath,
  meanRadius,
  radiusAtAngle,
  toPoints,
  type Point,
  type Silhouette
} from './shape'
import { STATE_BY_ID, type Pose, type StateDef, type StateId } from './states'

export interface RenderedEye {
  d: string
  matrix: string
  alpha: number
}

export interface BotFrame {
  bodyPath: string
  bodyAlpha: number
  eyes: RenderedEye[]
  dots: DotRender[]
  /** true = les points passent derriere le corps (particules de l'eclatement) */
  dotsBehind: boolean
  arcs: ArcRender[]
  notif: { x: number; y: number; r: number } | null
  notch: { x: number; y: number; r: number } | null
}

/**
 * Ou le bot porte son regard quand quelque chose d'exterieur le pilote — le
 * pointeur de la souris, aujourd'hui.
 *
 * `yaw` et `pitch` sont des directions ABSOLUES, qui remplacent celles de la pose
 * a mesure que `mix` monte. Deux raisons, chacune un piege deja tombe :
 *
 * - c'est le MOTEUR qui doit faire ce melange, pas l'appelant, parce que lui seul
 *   connait la pose A CET INSTANT. Un appelant qui compenserait l'orientation de
 *   l'expression lirait sa valeur d'arrivee pendant que le morph est encore en
 *   cours, et les yeux sautaient a chaque changement d'humeur ;
 * - et il faut que ce soit absolu sur les DEUX axes. En relatif, la hauteur des
 *   yeux suivait celle de chaque expression — « neutre » regarde a +28,6deg quand
 *   les autres sont entre -9 et +9 — donc les yeux tombaient d'un coup au premier
 *   changement d'humeur. Ce qui fait le caractere d'une expression pendant le
 *   suivi, c'est la FORME de ses yeux (plisses, ronds, dissymetriques), pas
 *   l'endroit ou elle regarde : celui-la, c'est le curseur qui le decide.
 *
 * `mix` dit a quel point l'exterieur commande la DIRECTION (0 = pas du tout).
 *
 * `wander` dit, separement, ce qui reste de derive automatique. Les deux ne se
 * confondent pas : quand le pointeur bouge, la derive doit s'eteindre — cumulees,
 * le bot aurait l'air de chercher le curseur sans jamais le tenir. Mais quand il
 * n'y a PAS de pointeur (arrivee au clavier, au tactile, ou souris sortie de la
 * fenetre), la tete doit rester tournee ET continuer de vivre. Les confondre
 * figeait le regard des que la vue s'ouvrait.
 *
 * `spin` est un tour a parcourir EN CHEMIN, en degres, qu'on fait fondre vers 0
 * avec l'arrivee. Comme les yeux vivent sur une sphere, un tour les fait passer
 * derriere la boule et revenir de l'autre cote — et `-360deg` etant le meme
 * angle que `0`, il ne change rien a l'endroit ou ils se posent.
 */
export interface Look {
  yaw: number
  pitch: number
  mix: number
  spin: number
  wander: number
  /** Body leaning after the eyes, in ball radii. */
  leanX?: number
  leanY?: number
}

const NO_LOOK: Look = { yaw: 0, pitch: 0, mix: 0, spin: 0, wander: 1 }

const lerpLook = (a: Look, b: Look, t: number): Look => ({
  yaw: lerp(a.yaw, b.yaw, t),
  pitch: lerp(a.pitch, b.pitch, t),
  mix: lerp(a.mix, b.mix, t),
  spin: lerp(a.spin, b.spin, t),
  wander: lerp(a.wander, b.wander, t),
  leanX: lerp(a.leanX ?? 0, b.leanX ?? 0, t),
  leanY: lerp(a.leanY ?? 0, b.leanY ?? 0, t)
})

const lerpEye = (a: Pose['eyes'][number], b: Pose['eyes'][number], t: number) => ({
  w: lerp(a.w, b.w, t),
  h: lerp(a.h, b.h, t),
  open: lerp(a.open, b.open, t),
  tilt: lerp(a.tilt ?? 0, b.tilt ?? 0, t)
})

/** Seconds of the blink that covers a change of face. */
const BLINK_IN = 0.3

/** The eyes arrive this much sooner than the body: they lead, the body follows. */
const EYES_FIRST = 1.22

/**
 * One pose turning into another, `k` running evenly from 0 to 1.
 *
 * Nothing starts or stops at full speed (`glide`). The head dips on its way, so
 * the eyes travel along a curve, and a body that has far to go gives a little,
 * like jelly. Decor is faded, not moved.
 */
function blendPose(a: Pose, b: Pose, k: number): Pose {
  const t = glide(k)
  const e = glide(k * EYES_FIRST)
  const out = 1 - t
  // a head that has turned all the way around does not turn back
  const fromYaw = a.gaze.yaw - Math.round((a.gaze.yaw - b.gaze.yaw) / 360) * 360
  const turn = Math.abs(b.gaze.yaw - fromYaw)
  const nod = Math.abs(b.gaze.pitch - a.gaze.pitch)
  const dip = Math.min(9, turn * 0.17) * Math.sin(e * Math.PI) ** 2
  // down first, then a touch taller, back to normal
  const give = 0.05 * Math.min(1, (turn + nod) / 45) * Math.sin(k * TAU) * Math.sin(k * Math.PI)
  const sil = blend(a.sil, b.sil, t)
  sil.sy *= 1 - give
  sil.sx *= 1 + give * 0.55
  sil.cy += give
  return {
    sil,
    offX: lerp(a.offX, b.offX, t),
    offY: lerp(a.offY, b.offY, t),
    gaze: {
      yaw: lerp(fromYaw, b.gaze.yaw, e),
      pitch: lerp(a.gaze.pitch, b.gaze.pitch, e) - dip,
      roll: lerp(a.gaze.roll, b.gaze.roll, e)
    },
    split: lerp(a.split, b.split, e),
    eyes: [lerpEye(a.eyes[0], b.eyes[0], e), lerpEye(a.eyes[1], b.eyes[1], e)],
    eyeAlpha: lerp(a.eyeAlpha, b.eyeAlpha, t),
    bodyAlpha: lerp(a.bodyAlpha, b.bodyAlpha, t),
    dots: [
      ...a.dots.map((d) => ({ ...d, opacity: d.opacity * out })),
      ...b.dots.map((d) => ({ ...d, opacity: d.opacity * t }))
    ],
    arcs: [
      ...a.arcs.map((r) => ({ ...r, id: `a${r.id}`, opacity: r.opacity * out })),
      ...b.arcs.map((r) => ({ ...r, id: `b${r.id}`, opacity: r.opacity * t }))
    ],
    // the badge belongs to one state only: it shrinks away or grows, it never appears at once
    notif: b.notif ? sized(b.notif, t) : a.notif ? sized(a.notif, out) : null,
    dotsBehind: a.dots.length && b.dots.length ? (t < 0.5 ? a : b).dotsBehind : (a.dots.length ? a : b).dotsBehind,
    glance: lerp(a.glance, b.glance, t)
  }
}

const sized = (n: NonNullable<Pose['notif']>, k: number) => ({ ...n, r: n.r * k, notch: n.notch * k })

/**
 * Something on its way to a new value, together with where it came from. The
 * start may itself still be on its way, so a change in the middle of a change
 * goes on from there with the speed it had, instead of stopping dead or jumping.
 */
interface Track<T> {
  to: T
  at: number
  /** seconds the way takes, 0 = there at once */
  morph: number
  from: Track<T> | null
}

const still = <T>(to: T, at = 0): Track<T> => ({ to, at, morph: 0, from: null })

/** Forgets the starts that have been left behind completely. */
function trimmed<T>(track: Track<T>, now: number): Track<T> {
  if (!track.from) return track
  return { ...track, from: now - track.at >= track.morph ? null : trimmed(track.from, now) }
}

/** A goal that is replaced in the same moment was never on its way. While he is hidden his time stands still, so they would pile up. */
const heading = <T>(track: Track<T>, to: T, now: number, morph: number): Track<T> => ({
  to,
  at: now,
  morph,
  from: morph > 0 ? trimmed(track.from && track.at >= now ? track.from : track, now) : null
})

/** Value of a track at `now`: the newest goal, mixed with what was still on its way. */
function read<T, V>(track: Track<T>, now: number, value: (track: Track<T>) => V, mix: (a: V, b: V, k: number) => V): V {
  const to = value(track)
  if (!track.from || track.morph <= 0) return to
  const k = (now - track.at) / track.morph
  return k >= 1 ? to : mix(read(track.from, now, value, mix), to, clamp(k))
}

interface Shift {
  x: number
  y: number
}

const lerpShift = (a: Shift, b: Shift, t: number): Shift => (a === b ? b : { x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t) })

/**
 * Moteur sans horloge : `sample(t)` est une fonction pure du temps.
 *
 * Consequence pratique : pause, reprise, ralenti et saut a une date arbitraire
 * donnent exactement la meme image, et le rendu est testable sans DOM.
 */
export class BotEngine {
  /** rayon de la boule au repos, en unites de viewBox */
  readonly scale: number

  private playing: Track<StateId>
  private blinkAt = -10
  private pts: Point[] = []
  private shape: Track<number[] | null>
  private expr: Track<BotExpression | null>
  private look: Look = NO_LOOK
  private lookPrev: Look = NO_LOOK
  private lookAt = -10
  /** duree de rattrapage en cours ; voir `LOOK_MORPH`, sa valeur par defaut */
  private lookMorph = 0

  /** duree du morph quand on change la forme du corps ou l'expression */
  static readonly SHAPE_MORPH = 0.55

  /** Seconds a single change of `setLook` takes. A caller with its own spring passes 0. */
  static readonly LOOK_MORPH = 0.4

  constructor(
    scale = 100,
    initial: StateId = 'idle',
    shape: number[] | null = null,
    expression: BotExpression | null = null
  ) {
    this.scale = scale
    this.playing = still(initial)
    this.shape = still(shape)
    this.expr = still(expression)
  }

  /**
   * Expression de repos choisie dans le personnalisateur. Comme la forme, elle
   * glisse vers la nouvelle valeur au lieu de sauter. `morph` 0 = a script
   * draws every frame of the face itself.
   */
  setExpression(expression: BotExpression | null, now = 0, morph = BotEngine.SHAPE_MORPH) {
    if (expression === this.expr.to) return
    this.expr = heading(this.expr, expression, now, morph)
  }

  /** Expression effective a l'instant `now`, morph en cours compris. */
  private exprAtTime(now: number): BotExpression | null {
    return read(
      this.expr,
      now,
      (e) => e.to,
      (a, b, k) => (a && b ? blendExpression(a, b, glide(k)) : b)
    )
  }

  /**
   * Forme choisie dans le personnalisateur. Elle ne remplace le corps que sur
   * les etats au repos (`baseBody`) : sur les autres, la silhouette EST
   * l'animation et ne doit pas etre ecrasee.
   *
   * Le changement se fait en morph, pas d'un coup : comme toutes les formes sont
   * echantillonnees aux memes angles, il suffit d'interpoler les rayons.
   */
  setShape(radii: number[] | null, now = 0) {
    if (radii === this.shape.to) return
    this.shape = heading(this.shape, radii, now, BotEngine.SHAPE_MORPH)
  }

  /** Forme effective a l'instant `now`, morph en cours compris. */
  private shapeAtTime(now: number): number[] | null {
    return read(
      this.shape,
      now,
      (s) => s.to,
      // alloue seulement pendant le morph ; hors morph on rend le tableau tel quel
      (a, b, k) => (a && b ? b.map((r, i) => lerp(a[i] ?? r, r, glide(k))) : b)
    )
  }

  /**
   * Nouvelle cible de regard, `null` pour revenir a celui de l'etat.
   *
   * Elle repart de la valeur COURANTE. Who follows something that keeps moving
   * brings its own spring (`src/gaze-follow.ts`) and passes `morph` 0: starting a
   * soft curve again on every frame would never get anywhere.
   *
   * Meme contrat que `setShape` par ailleurs : l'etat externe entre par un
   * setter horodate, jamais par une variable lue pendant `sample`, sinon le
   * moteur cesse d'etre une fonction pure du temps.
   */
  setLook(look: Look | null, now: number, morph = BotEngine.LOOK_MORPH) {
    /*
     * Une cible non finie est refusee. Le moteur GARDE la derniere : un `NaN`
     * pose une seule fois se propagerait a chaque image et le bot ne se
     * reposerait plus jamais. C'est arrive pour de vrai — un
     * `getBoundingClientRect` sur une boite de taille nulle donne `0 / 0` chez
     * l'appelant. Celui-la est corrige, mais le moteur n'a pas a dependre de la
     * prudence de ses appelants pour rester rejouable.
     */
    if (look && !Number.isFinite(look.yaw + look.pitch + look.mix + look.spin + look.wander)) {
      return
    }
    this.lookPrev = this.lookAtTime(now)
    this.look = look ?? NO_LOOK
    this.lookAt = now
    this.lookMorph = morph
  }

  /** Regard effectif a l'instant `now`, rattrapage en cours compris. */
  private lookAtTime(now: number): Look {
    if (this.lookMorph <= 0) return this.look
    const k = (now - this.lookAt) / this.lookMorph
    if (k >= 1) return this.look
    return lerpLook(this.lookPrev, this.look, glide(k))
  }

  private posed(
    def: StateDef,
    t: number,
    shape: number[] | null,
    expr: BotExpression | null
  ): Pose {
    let pose = def.pose(t)
    if (def.baseBody && shape) {
      // on garde la pose (rotation, decalage, squash) et on n'echange que le profil
      pose = { ...pose, sil: { ...pose.sil, radii: shape } }
    }
    if (def.baseFace && expr) {
      pose = { ...pose, gaze: expr.gaze, split: expr.split, eyes: expr.eyes }
    }
    // heavy lids look around less
    if (def.baseFace) pose = { ...pose, glance: Math.min(pose.eyes[0].open, pose.eyes[1].open) }
    return pose
  }

  /**
   * Decalage des yeux a l'instant `now` pour un etat donne, en unites de rayon de boule.
   *
   * Il est LU dans une table et interpole, jamais recalcule : `eyefit.ts` explique
   * pourquoi cette distinction est tout le correctif. Ici il ne reste qu'a l'interpoler
   * sur l'axe de la forme, avec exactement la courbe et la duree du morph de silhouette
   * — c'est la meme cause, donc ce doit etre le meme mouvement.
   *
   * On interroge la table sur les BORNES du morph et non sur le profil que rend
   * `shapeAtTime` : celui-la est un tableau neuf alloue a chaque image, donc sans
   * identite, et il n'existe dans aucune table.
   */
  private decalageAtTime(now: number, state: StateId): Shift {
    const ease = (a: Shift, b: Shift, k: number) => lerpShift(a, b, glide(k))
    return read(
      this.shape,
      now,
      (s) => read(this.expr, now, (e) => decalageDesYeux(s.to, state, e.to?.id ?? null), ease),
      ease
    )
  }

  get state(): StateId {
    return this.playing.to
  }

  /**
   * Repart sur `id` SANS etat precedent, comme un moteur neuf pose sur cet etat.
   *
   * C'est ce que veut dire « rembobiner » pour ce moteur. `setState` seul ne peut pas le
   * faire : il garde l'etat quitte pour le fondre, ce qui est exactement son role en
   * lecture, et exactement ce qu'il ne faut pas quand on revient au debut d'une sequence.
   * Rejouer l'image 0 apres une passe complete melangeait le premier etat avec le DERNIER,
   * et l'export GIF s'ouvrait sur une boule sans yeux — la comete a un `eyeAlpha` nul.
   *
   * `sample` reste une fonction pure du temps : comme `setState`, ceci est un setter DATE,
   * appele par le pilote de la sequence, jamais pendant un echantillonnage.
   */
  reset(id: StateId, now: number) {
    this.playing = still(id, now)
    this.blinkAt = -10
  }

  /**
   * Changement d'etat, date.
   *
   * The state left behind keeps playing underneath until it has faded, also when
   * the next change comes before that: see `Track`.
   */
  setState(id: StateId, now: number) {
    if (id === this.playing.to) return
    const def = STATE_BY_ID.get(id)!
    // Caught with the back turned: coming round takes longer than a change of face.
    const left = STATE_BY_ID.get(this.playing.to)!
    const { yaw } = left.pose(Math.max(0, now - this.playing.at)).gaze
    const turned = Math.abs(yaw - 360 * Math.round(yaw / 360)) / 180
    this.playing = heading(this.playing, id, now, def.morph + 0.45 * turned * turned)
    // Dans la video, chaque changement de forme est masque par un clignement.
    // Lids already on their way finish first, starting over would snap them open.
    if (def.blinkIn && now - this.blinkAt > BLINK_IN) this.blinkAt = now
  }

  sample(now: number): BotFrame {
    const R = this.scale
    const shape = this.shapeAtTime(now)
    const expr = this.exprAtTime(now)
    const { pose, shift } = read(
      this.playing,
      now,
      (s) => ({
        // relire une date ANTERIEURE au changement d'etat ne doit pas donner un temps negatif
        pose: this.posed(STATE_BY_ID.get(s.to)!, Math.max(0, now - s.at), shape, expr),
        shift: this.decalageAtTime(now, s.to)
      }),
      (a, b, k) => ({ pose: blendPose(a.pose, b.pose, k), shift: lerpShift(a.shift, b.shift, glide(k)) })
    )

    // --- vie au repos -----------------------------------------------------
    const alive = pose.eyeAlpha > 0.01
    const look = this.lookAtTime(now)
    const life = liveliness(now, { wander: alive ? look.wander : 0, blink: alive })

    // A glance pulls the pose towards the spot he looks at, the cursor beats both.
    const { glance } = life
    const drawn = glance.mix * pose.glance * (alive ? look.wander : 0)
    const gaze = {
      // Les deux visees REMPLACENT celles de la pose au lieu de s'y ajouter (voir
      // `Look`), et le tour se retranche en chemin. La derive s'ajoute APRES le
      // melange, sinon la cible l'annulerait en meme temps que la pose — or elle
      // doit survivre a une tete tournee sans pointeur.
      yaw: lerp(lerp(pose.gaze.yaw, glance.yaw, drawn), look.yaw, look.mix) + life.dYaw - look.spin,
      pitch: lerp(lerp(pose.gaze.pitch, glance.pitch, drawn), look.pitch, look.mix) + life.dPitch,
      // le roulis, lui, ne suit rien : la tete du bot est penchee de -13deg dans
      // la video, et la faire rouler avec le curseur casse cette signature
      roll: pose.gaze.roll + life.dRoll
    }

    // clignement declenche par le changement d'etat, en plus du calendrier
    const lid = Math.min(life.lid, lidCurve((now - this.blinkAt) / BLINK_IN))

    const offX = pose.offX + life.driftX + (look.leanX ?? 0)
    const offY = pose.offY + life.driftY + (look.leanY ?? 0)

    // --- corps ------------------------------------------------------------
    // breathing in makes him taller, never wider, and leaves the feet where they are
    const chest = 1 + life.breath * BREATH
    const rest = pose.sil
    const sil: Silhouette = {
      ...rest,
      cx: rest.cx + offX,
      cy: rest.cy + offY - life.breath * BREATH * rest.sy,
      sx: rest.sx / Math.sqrt(chest),
      sy: rest.sy * chest
    }
    const bodyPath = closedPath(toPoints(sil, R, this.pts))

    // --- yeux -------------------------------------------------------------
    // Les yeux vivent sur une sphere de rayon 1 ; des que la silhouette n'est
    // plus un cercle, on les ramene au prorata du rayon reel dans leur
    // direction, sinon ils debordent et le masque les coupe.
    const bodyRadius = (x: number, y: number) =>
      radiusAtAngle(sil.radii, Math.atan2(y, x) - sil.rot)

    // The face is painted on the body: it is squashed, stretched and moved with it.
    const onBody = (p: EyePose) => {
      const fit = bodyRadius(p.x, p.y)
      return { x: p.x * fit * sil.sx + sil.cx * R, y: p.y * fit * sil.sy + sil.cy * R }
    }
    // a body that shrinks to a dot takes its eyes along
    const small = clamp(meanRadius(pose.sil.radii) / 0.75)

    const eyes: RenderedEye[] = []
    if (pose.eyeAlpha > 0.01) {
      const poses = eyePoses(gaze, R, pose.split)
      for (let i = 0; i < 2; i++) {
        const e = poses[i]!
        if (e.depth <= 0.02) continue
        const cfg = pose.eyes[i]!
        const at = onBody(e)
        // Inclinaison propre de l'oeil : on compose le repere tangent avec une
        // rotation dans le plan de l'oeil (Basis x Rot). C'est ce qui permet des
        // inclinaisons en miroir entre les deux yeux.
        const phi = ((cfg.tilt ?? 0) * Math.PI) / 180
        const cp = Math.cos(phi)
        const sp = Math.sin(phi)
        const ax = (e.a * cp + e.c * sp) * sil.sx
        const ay = (e.b * cp + e.d * sp) * sil.sy
        const cx2 = (-e.a * sp + e.c * cp) * sil.sx
        const cy2 = (-e.b * sp + e.d * cp) * sil.sy
        // Le clignement s'applique APRES tout ca : c'est un ecrasement vertical
        // a l'ecran, pas le long de l'axe de la gelule.
        const k = blinkScale(Math.min(lid, cfg.open))
        eyes.push({
          d: capsulePath(cfg.w * R * small, cfg.h * R * small),
          matrix: `matrix(${r2(ax)},${r2(ay * k)},${r2(cx2)},${r2(cy2 * k)},${r2(at.x + shift.x * R)},${r2(at.y + shift.y * R)})`,
          alpha: pose.eyeAlpha * clamp(e.depth / 0.12)
        })
      }
    }

    // --- decor ------------------------------------------------------------
    const dots = pose.dots
      .filter((p) => p.opacity > 0.01 && p.r > 0.0005)
      .map((p) => {
        if (!p.face) return { ...p, x: (p.x + offX) * R, y: (p.y + offY) * R, r: p.r * R }
        const e = facePoint(gaze, R, p.face.side, p.face.below)
        const at = onBody(e)
        return {
          ...p,
          x: at.x + (p.x + shift.x) * R,
          y: at.y + (p.y + shift.y) * R,
          r: p.r * R,
          rot: (p.rot ?? 0) + (Math.atan2(e.b, e.a) * 180) / Math.PI,
          opacity: p.opacity * clamp(e.depth / 0.12)
        }
      })

    // la pastille est posee sur le contour : elle suit donc la forme aussi
    const nFit = pose.notif ? bodyRadius(pose.notif.x, pose.notif.y) : 1
    const nx = pose.notif ? (pose.notif.x * nFit * sil.sx + sil.cx) * R : 0
    const ny = pose.notif ? (pose.notif.y * nFit * sil.sy + sil.cy) * R : 0
    const notif = pose.notif ? { x: nx, y: ny, r: pose.notif.r * R } : null
    const notch = pose.notif ? { x: nx, y: ny, r: pose.notif.notch * R } : null

    return {
      bodyPath,
      bodyAlpha: pose.bodyAlpha,
      eyes,
      dots,
      dotsBehind: pose.dotsBehind,
      // Les etats declarent des arcs en unites de rayon de boule ; le moteur
      // est le seul a connaitre l'echelle du viewBox, donc c'est lui qui trace.
      arcs: pose.arcs
        .filter((a) => a.opacity > 0.01)
        .map((a) => arcRender(a.seed, a.t, R, a.id, a.opacity)),
      notif,
      notch
    }
  }
}

