import { STATE_BY_ID, type StateId } from '../vendor/bot/states'
import { EXPRESSION_BY_ID, blendExpression, type BotExpression } from '../vendor/bot/expressions'
import type { EyeCfg } from '../vendor/bot/states'
import { SHAPE_BY_ID, COLOR_BY_ID } from '../vendor/bot/skins'
import { RAYON, DEMI_VIEWBOX } from '../vendor/bot/repere'
import { clamp } from '../vendor/bot/math'
import { smooth } from '../vendor/bot/motion'
import { YAW_MAX, PITCH_MAX, PITCH } from '../vendor/ui/gaze'
import { getBridge, makeBotSvg, type PetConfig, type CustomAnimSpec, type CustomAnimKeyframe, type GlobalCursorInfo, type OnboardingPlace } from './shared'
import { BotEngine } from '../vendor/bot/engine'
import { glancing, liveliness } from '../vendor/bot/face'
import { mountChat } from './chat'
import { createFramePacer, type FramePace } from './frame-pacer'
import { GazeFollower } from './gaze-follow'
import { Spring } from './spring'
import './ui/keyboard'

const bridge = getBridge()

const ballWrap = document.getElementById('ball-wrap')!
const dragWrap = document.getElementById('drag-wrap')!
const hostSvg = document.getElementById('bot') as unknown as SVGSVGElement
const editBtn = document.getElementById('edit') as HTMLButtonElement
const chatDock = document.getElementById('chat-dock')!
const petMenu = document.getElementById('pet-menu')!
const menuChatBtn = document.getElementById('menu-chat') as HTMLButtonElement
const menuSettingsBtn = document.getElementById('menu-settings') as HTMLButtonElement
const menuQuitBtn = document.getElementById('menu-quit') as HTMLButtonElement

let config: PetConfig
let engine: BotEngine
let bot: ReturnType<typeof makeBotSvg>

let clock = 0
let busyUntil = 0
/** Animations-Lock: solange aktiv, bleibt der aktuelle Zustand stehen und
 * der Bloub geht weder idle noch sleep — bis er explizit freigegeben wird. */
let animHold = false
let nextEventAt = Infinity
let lastInteraction = -10
let dragging = false
let dragMovedTotal = 0
let lastDragScreen: { x: number; y: number } | null = null
let dragPointerId: number | null = null
let dragMoveFrame = 0
let pendingDragDx = 0
let pendingDragDy = 0
let pointer: { x: number; y: number } | null = null
let pointerAt = 0
/**
 * Globaler Cursor (vom Main-Prozess gepollt, gilt auf ALLEN Monitoren).
 * `at` ist performance.now() des letzten Updates — nur dann zaehlt er als
 * frisch und darf den DOM-Zeiger (nur eigenes Fenster) als Blickziel ersetzen.
 */
let globalCursor: (GlobalCursorInfo & { at: number }) | null = null
const GLOBAL_CURSOR_FRESH_MS = 800
const gaze = new GazeFollower()
/** Someone is setting him up: he stays awake and watches the mouse. */
let settingsOpen = false
let settingsVisible = false
let onboarding: OnboardingPlace = 'off'
let ignoring = false
let dragGraceUntil = 0

let activeExprId: string | null = null
let wildness = 0
let isAiThinking = false
let isAiStreaming = false
/** The microphone is on (push-to-talk or live voice): Bloub stays awake and attentive. */
let isListening = false
let lastActivityAt = 0
let lastPointerMoveTime = performance.now()
let lastMoveTime = 0
/** Bis zu diesem Zeitpunkt (clock) laeuft noch ein Uebergang: weiter im vollen Takt zeichnen. */
let livelyUntil = 0
let pacedState: StateId | null = null

const pacer = createFramePacer(tick)

/** Ein Uebergang (Morph, Blickwechsel) beginnt: `seconds` lang fluessig zeichnen. */
function stayLively(seconds: number) {
  livelyUntil = Math.max(livelyUntil, clock + seconds)
}

const TIME_TO_SLEEPY = 90 // 1:30 min — erst danach schlaeft die Expression ein, davor laufen Custom-Events
const TIME_TO_SLEEP = 120 // 2:00 min — Deep-Sleep kommt NACH der Sleepy-Expression
/** Maus gilt nur als "beim Bloub", wenn sie in diesem Radius (Fenster-Pixel) um ihn ist. */
const NEAR_RADIUS = 300

/** Liefert true, wenn die Maus im NEAR_RADIUS um die Pet-Mitte ist. */
function mouseNearPet(): boolean {
  // Fensterrelativer Mauszeiger (pointer) oder globalCursor (falls vorhanden) nutzen
  const GX = 310 // Pet-Mitte X im Fenster
  const GY = 310 // Pet-Mitte Y im Fenster
  if (globalCursor && performance.now() - globalCursor.at < 3500) {
    // Globale Koordinaten des Cursors minus Fensterposition = fensterrelativ
    const dx = globalCursor.gx - globalCursor.wx - GX
    const dy = globalCursor.gy - globalCursor.wy - GY
    return Math.hypot(dx, dy) <= NEAR_RADIUS
  }
  if (pointer) {
    return Math.hypot(pointer.x - GX, pointer.y - GY) <= NEAR_RADIUS
  }
  return false
}

function ink(): string {
  return COLOR_BY_ID.get(config.color)?.hex ?? '#0a0a0c'
}

function applyConfig() {
  document.documentElement.style.setProperty('--ball-size', `${config.ballSize}px`)
  engine.setShape(SHAPE_BY_ID.get(config.shape)?.radii ?? null, clock)
  standOnCard()
  if (!dragging) {
    activeExprId = config.expression
    engine.setExpression(EXPRESSION_BY_ID.get(config.expression) ?? null, clock)
  }
  stayLively(0.7)
}

/** The largest he gets on the card of the introduction, as in electron/onboarding.cjs. */
const CARD_BALL = 200

/** On the card every shape touches the edge with its lowest point, a triangle as well as a circle. */
function standOnCard() {
  const onCard = onboarding === 'card'
  const size = Math.min(config.ballSize, CARD_BALL)
  const radii = SHAPE_BY_ID.get(config.shape)?.radii
  const foot = radii ? Math.max(...radii.map((r, i) => r * Math.sin((i / radii.length) * Math.PI * 2))) : 1
  const drop = (1 - foot) * size * (RAYON / (DEMI_VIEWBOX * 2))
  ballWrap.style.scale = onCard ? String(size / config.ballSize) : ''
  ballWrap.style.translate = onCard ? `0 ${drop.toFixed(1)}px` : ''
}

/* --------------------------------------------------- zustands-maschine */

function playOnce(id: string, customDuration?: number) {
  pacer.wake()
  if (id === 'stop' || id === 'idle') {
    engine.setState('idle', clock)
    busyUntil = animHold ? Infinity : 0
    isAiThinking = false
    isAiStreaming = false
    return
  }
  const def = STATE_BY_ID.get(id as StateId)
  if (!def) return
  isAiThinking = false
  isAiStreaming = false
  engine.setState(id as StateId, clock)
  const hold = typeof customDuration === 'number' && customDuration > 0
    ? customDuration
    : Math.max(def.duration ?? 2.4, def.minDuration ?? 0)
  // Bei aktivem Lock bleibt der Zustand stehen, bis er explizit freigegeben wird.
  busyUntil = animHold ? Infinity : clock + hold
}

/**
 * Animations-Lock vom Main-Prozess: haelt den aktuellen Zustand des Bloub
 * fest, bis die Aktion (z. B. das Zeichnen) fertig ist. Beim Freigeben kehrt
 * er normal zurueck (idle bzw. Talk im Stream).
 */
function setAnimHold(hold: boolean) {
  animHold = hold
  if (hold) {
    busyUntil = Infinity
  } else {
    busyUntil = clock
    if (!isAiThinking && !isAiStreaming && engine.state !== 'idle') {
      engine.setState('idle', clock)
    }
  }
}

const IDLE_POOL: Array<[StateId, number]> = [
  ['thinking', 2],
  ['wink', 2],
  ['wide', 1.4],
  ['notify', 1.6],
  ['sleep', 1],
  ['egg', 1],
  ['hexagon', 1],
  ['play', 1.4],
  ['comet', 1],
  ['orbit', 1],
  ['alert', 0.8],
  ['lookaround', 2],
  ['excited', 1.2],
  ['focus', 0.8],
  ['sideeye', 1.6],
  ['stare', 0.8],
  ['scan', 1],
  ['dizzy', 0.8],
  ['peek', 1.4],
  ['bounce', 1.6],
  ['spin', 1.2],
  ['dance', 1.6],
  ['juggle', 1.4],
  ['sneeze', 1],
  ['laugh', 0.8],
  ['melt', 0.8]
]

/**
 * Reaktion waehrend eines laufenden AI-Turns (aha/ohno/nod/shake): wechselt
 * den State, ohne die AI-Flags anzutasten — playOnce wuerde isAiStreaming
 * loeschen und den Turn-Ende-Flow kaputt machen. Nach busyUntil kehrt der
 * tick den Bloub automatisch in den Talk-Zustand zurueck.
 */
function playReaction(id: StateId) {
  const def = STATE_BY_ID.get(id)
  if (!def) return
  engine.setState(id, clock)
  busyUntil = clock + Math.max(def.duration ?? 2, def.minDuration ?? 0)
}

function playRandomIdle() {
  const total = IDLE_POOL.reduce((s, [, w]) => s + w, 0)
  let r = Math.random() * total
  for (const [id, w] of IDLE_POOL) {
    r -= w
    if (r <= 0) {
      playOnce(id)
      return
    }
  }
  playOnce('thinking')
}

const CLICK_REACTIONS: StateId[] = ['wink', 'exclaim', 'notify', 'wide', 'bounce', 'spin', 'laugh']

/** After an answer: mostly a wink, now and then something livelier. */
const DONE_REACTIONS: StateId[] = ['wink', 'wink', 'nod', 'bounce']

/** Set off by words in the answer, see REACT_RULES in chat.ts. */
const TEXT_REACTIONS: StateId[] = ['aha', 'ohno', 'laugh', 'celebrate']

const pick = <T>(list: T[]): T => list[Math.floor(Math.random() * list.length)]!

/* ------------------------------------------------------- touch feedback */

const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)')

/** Quick wobble like a poked jelly. Runs on the compositor, so the avatar state is untouched. */
function jelly(strength = 1) {
  // a running custom animation owns this transform
  if (reducedMotion.matches || activeCustomAnim || bodyRest) return
  const SECONDS = 0.72
  // a swing that dies away, written out frame by frame: it starts and ends without a kink
  const frames = Array.from({ length: 25 }, (_, i) => {
    const t = (i / 24) * SECONDS
    const k = 0.17 * strength * Math.exp(-t * 6) * Math.sin(t * Math.PI * 2 * 3.1) * smooth((SECONDS - t) / 0.2)
    return { transform: `scale(${1 + k}, ${1 - k})` }
  })
  hostSvg.animate(frames, { duration: SECONDS * 1000 })
}

/** Rubbing over Bloub without a button pressed counts as petting. */
const PET_COOLDOWN = 20
let petted = 0
let pettedAt = 0
let petFrom: { x: number; y: number } | null = null
let nextPetAt = 0

function trackPetting(x: number, y: number) {
  const geo = ballGeometry()
  if (dragging || !geo || Math.hypot(x - geo.cx, y - geo.cy) > geo.r) {
    petFrom = null
    petted = 0
    return
  }
  if (petFrom) {
    // the distance fades within about a second: passing by never adds up
    petted = petted * Math.exp(-(clock - pettedAt)) + Math.min(80, Math.hypot(x - petFrom.x, y - petFrom.y))
  }
  petFrom = { x, y }
  pettedAt = clock
  if (petted > geo.r * 6 && clock >= nextPetAt && engine.state === 'idle') {
    nextPetAt = clock + PET_COOLDOWN
    petted = 0
    playOnce('love')
  }
}

/* ------------------------------------------------------ custom anims */

/**
 * Custom-Animationen aus `pet_custom_animate`: a soft curve runs through the
 * keyframes, it slows down where the movement turns and never leaves the range
 * between two of them. Body-Track = CSS-Transformation auf dem SVG (Verschiebung,
 * Skalierung, Rotation, Squash); Expression-Track = engine.setExpression +
 * setLook pro Frame. Bei kind=both laufen beide Tracks parallel und der
 * Abschluss wird erst gemeldet, wenn BEIDE fertig sind (Main wartet darauf).
 */
interface ActiveCustomAnim {
  spec: CustomAnimSpec
  startedAt: number
  /** where the body was when it began */
  body: Partial<CustomAnimKeyframe>
}

let activeCustomAnim: ActiveCustomAnim | null = null

type FrameKey = Exclude<keyof CustomAnimKeyframe, 't'>

/** Slope at key `i`: zero at the ends and where the movement turns around, otherwise in between. */
function slopeAt(keys: Array<[number, number]>, i: number): number {
  const before = keys[i - 1]
  const [t, v] = keys[i]!
  const after = keys[i + 1]
  if (!before || !after) return 0
  const a = (v - before[1]) / Math.max(1e-4, t - before[0])
  const b = (after[1] - v) / Math.max(1e-4, after[0] - t)
  // harmonic mean: a monotone curve through the keys, without overshoot
  return a * b <= 0 ? 0 : (2 * a * b) / (a + b)
}

/** Value of one property at `time`, or undefined if no keyframe sets it. */
function sampleKey(frames: CustomAnimKeyframe[], key: FrameKey, time: number): number | undefined {
  const keys = frames.flatMap((f) => (typeof f[key] === 'number' ? [[f.t, f[key]] as [number, number]] : []))
  if (!keys.length) return undefined
  if (time <= keys[0]![0]) return keys[0]![1]
  const next = keys.findIndex(([t]) => t > time)
  if (next < 0) return keys[keys.length - 1]![1]
  const [t0, v0] = keys[next - 1]!
  const [t1, v1] = keys[next]!
  const span = t1 - t0
  const k = (time - t0) / span
  const back = (1 - k) ** 2
  return (
    v0 * (1 + 2 * k) * back +
    v1 * k * k * (3 - 2 * k) +
    span * (slopeAt(keys, next - 1) * k * back - slopeAt(keys, next) * k * k * (1 - k))
  )
}

const FRAME_KEYS: FrameKey[] = ['x', 'y', 'scale', 'rot', 'squash', 'yaw', 'pitch', 'roll', 'eyeW', 'eyeH', 'open', 'tilt', 'split']

function sampleKeyframes(
  frames: CustomAnimKeyframe[] | undefined,
  time: number
): Partial<CustomAnimKeyframe> | null {
  if (!frames || frames.length === 0) return null
  const sorted = [...frames].sort((a, b) => a.t - b.t)
  const out: Partial<CustomAnimKeyframe> = { t: time }
  for (const key of FRAME_KEYS) {
    const value = sampleKey(sorted, key, time)
    if (value !== undefined) out[key] = value
  }
  return out
}

/** Seconds a custom animation takes to leave the rest pose and to return to it. */
const CUSTOM_IN = 0.2
const CUSTOM_OUT = 0.45

/** Body of the last custom animation, on its way back to rest. */
let bodyRest: { from: Partial<CustomAnimKeyframe>; at: number } | null = null
let lastBody: Partial<CustomAnimKeyframe> = {}

const REST_BODY = { x: 0, y: 0, scale: 1, rot: 0, squash: 1 }

/** `k` = 0 is `a`, 1 is `b`. */
function mixBody(a: Partial<CustomAnimKeyframe>, b: Partial<CustomAnimKeyframe>, k: number): Partial<CustomAnimKeyframe> {
  const at = (key: keyof typeof REST_BODY) => {
    const from = a[key] ?? REST_BODY[key]
    return from + ((b[key] ?? REST_BODY[key]) - from) * k
  }
  return { x: at('x'), y: at('y'), scale: at('scale'), rot: at('rot'), squash: at('squash') }
}

function tickBodyRest() {
  if (!bodyRest) return
  const k = (clock - bodyRest.at) / CUSTOM_OUT
  if (k >= 1) {
    bodyRest = null
    lastBody = {}
    hostSvg.style.transform = ''
    return
  }
  applyBodyFrame(mixBody(bodyRest.from, REST_BODY, smooth(k)))
}

/** Body-Track: CSS-Transformation auf dem SVG (Transform-Origin = Zentrum). */
function applyBodyFrame(f: Partial<CustomAnimKeyframe>) {
  lastBody = f
  // Werte klemmen, damit uebertriebene AI-Vorgaben nie kaputt aussehen
  const x = clamp(f.x ?? 0, -60, 60)
  const y = clamp(f.y ?? 0, -60, 60)
  const scale = clamp(f.scale ?? 1, 0.6, 1.6)
  const rot = clamp(f.rot ?? 0, -90, 90)
  const squash = clamp(f.squash ?? 1, 0.5, 1.8)
  // Squash/Stretch volumen-erhaltend: hoeher = schmaler, flacher = breiter
  const sx = scale / Math.sqrt(squash)
  const sy = scale * Math.sqrt(squash)
  hostSvg.style.transformOrigin = '50% 50%'
  hostSvg.style.transform = `translate(${x}px, ${y}px) rotate(${rot}deg) scale(${sx}, ${sy})`
}

/** Expression-Track: Gesicht aus Keyframes bauen und in die Engine geben. */
function applyExpressionFrame(f: Partial<CustomAnimKeyframe>, weight: number) {
  const base = EXPRESSION_BY_ID.get(config.expression) ?? null
  if (!base) return
  const gaze = {
    yaw: clamp(f.yaw ?? base.gaze.yaw, -45, 45),
    pitch: clamp(f.pitch ?? base.gaze.pitch, -40, 40),
    roll: clamp(f.roll ?? base.gaze.roll, -45, 45)
  }
  const eyeW = clamp(f.eyeW ?? 1, 0.4, 2.2)
  const eyeH = clamp(f.eyeH ?? 1, 0.1, 2.2)
  const open = clamp(f.open ?? 1, 0, 1)
  const tilt = clamp(f.tilt ?? 0, -60, 60)
  const split = clamp(f.split ?? base.split, 8, 30)
  const mkEye = (e: EyeCfg, t: number): EyeCfg => ({
    w: e.w * eyeW,
    h: e.h * eyeH,
    open: e.open * open,
    tilt: (e.tilt ?? 0) + t
  })
  const made: BotExpression = {
    id: base.id,
    gaze,
    split,
    eyes: [mkEye(base.eyes[0], tilt), mkEye(base.eyes[1], -tilt)]
  }
  // grows out of his own face, so the first keyframe does not snap in
  engine.setExpression(blendExpression(base, made, weight), clock, 0)
}

function isExpressionCustomAnim(): boolean {
  return !!activeCustomAnim && activeCustomAnim.spec.kind !== 'body'
}

function startCustomAnim(spec: CustomAnimSpec) {
  if (activeCustomAnim) finishCustomAnim(activeCustomAnim.spec.id)
  if (pacer.paused) {
    // Ausgeblendet laeuft keine Schleife: gleich fertig melden, der Agent wartet darauf.
    if (spec.id) bridge.notifyCustomAnimDone?.(spec.id)
    return
  }
  pacer.wake()
  activeCustomAnim = { spec, startedAt: clock, body: lastBody }
  bodyRest = null
  lastActivityAt = clock
  lastInteraction = clock
  if (spec.kind !== 'body') {
    // Gesicht braucht einen baseFace-Zustand — idle
    activeExprId = null
    engine.setState('idle', clock)
    busyUntil = clock + spec.duration + 0.4
  } else {
    busyUntil = Math.max(busyUntil, clock + spec.duration + 0.2)
  }
}

function finishCustomAnim(id?: string) {
  if (activeCustomAnim) {
    // back to rest softly, whatever the last keyframe was
    if (activeCustomAnim.spec.kind !== 'expression') bodyRest = { from: lastBody, at: clock }
    activeExprId = null
    activeCustomAnim = null
    if (id) bridge.notifyCustomAnimDone?.(id)
  }
}

function tickCustomAnim() {
  const anim = activeCustomAnim
  if (!anim) return
  const elapsed = clock - anim.startedAt
  const dur = anim.spec.duration
  const done = elapsed >= dur
  lastActivityAt = clock

  if (anim.spec.kind !== 'expression') {
    const f = sampleKeyframes(anim.spec.bodyKeyframes, Math.min(elapsed, dur))
    if (f) applyBodyFrame(mixBody(anim.body, f, smooth(elapsed / CUSTOM_IN)))
  }
  if (anim.spec.kind !== 'body') {
    const f = sampleKeyframes(anim.spec.expressionKeyframes, Math.min(elapsed, dur))
    if (f) applyExpressionFrame(f, smooth(elapsed / CUSTOM_IN))
  }

  if (done) finishCustomAnim(anim.spec.id)
}

const YAW_DRAG_MAX = 24
const PITCH_DRAG_MAX = 18

let dragVx = 0
let dragVy = 0
let smoothDragVx = 0
let smoothDragVy = 0
let lastDragVelocityAt = 0
const dragX = new Spring()
const dragY = new Spring()
const dragRot = new Spring()
const dragStretch = new Spring()

/**
 * Pointer-Events koennen deutlich schneller als der Bildaufbau eintreffen.
 * Wir summieren sie deshalb bis zum naechsten Frame und schicken maximal eine
 * native Fensterbewegung pro Frame an den Main-Prozess.
 */
function flushDragMove() {
  if (dragMoveFrame) {
    cancelAnimationFrame(dragMoveFrame)
    dragMoveFrame = 0
  }
  const dx = pendingDragDx
  const dy = pendingDragDy
  pendingDragDx = 0
  pendingDragDy = 0
  if (dx !== 0 || dy !== 0) bridge.moveBy(dx, dy)
}

function queueDragMove(dx: number, dy: number) {
  pendingDragDx += dx
  pendingDragDy += dy
  if (dragMoveFrame) return
  dragMoveFrame = requestAnimationFrame(() => {
    dragMoveFrame = 0
    flushDragMove()
  })
}

/** Still hanging behind the cursor, or swinging out after it was let go. */
function swinging(): boolean {
  return dragging || !(dragX.resting(0, 0.05) && dragY.resting(0, 0.05) && dragRot.resting(0, 0.05) && dragStretch.resting(0, 0.0005))
}

/**
 * Die native Position bleibt direkt am Cursor; nur der Bloub selbst haengt mit
 * wenigen Pixeln hinterher, wie an einem Gummi. When it stops or is let go he
 * swings past the middle and settles, the tilt a little later than the body.
 */
function tickDragFollow(dt: number) {
  const speed = Math.hypot(smoothDragVx, smoothDragVy)
  const x = dragX.step(clamp(-smoothDragVx * 0.016, -18, 18), dt, 17, 0.42)
  const y = dragY.step(clamp(-smoothDragVy * 0.014, -16, 16), dt, 17, 0.42)
  const rot = dragRot.step(clamp(-smoothDragVx * 0.012, -11, 11), dt, 13, 0.32)
  const stretch = dragStretch.step(clamp(speed / 900, 0, 1) * 0.06, dt, 16, 0.5)

  if (!swinging()) {
    if (!dragWrap.style.transform) return
    for (const spring of [dragX, dragY, dragRot, dragStretch]) spring.jump(0)
    dragWrap.style.transform = ''
    return
  }
  // longer along the way he is pulled, thinner across it
  const along = speed > 1 ? (smoothDragVx ** 2 - smoothDragVy ** 2) / speed ** 2 : 0
  const sx = 1 + stretch * along
  dragWrap.style.transform = `translate3d(${x.toFixed(2)}px, ${y.toFixed(2)}px, 0) rotate(${rot.toFixed(2)}deg) scale(${sx.toFixed(4)}, ${(1 / sx).toFixed(4)})`
}

/* -------------------------------------------------------------- blick */

function ballGeometry(): { cx: number; cy: number; r: number } | null {
  const box = hostSvg.getBoundingClientRect()
  if (!box || box.width === 0 || box.height === 0) return null
  return {
    cx: box.left + box.width / 2,
    cy: box.top + box.height / 2,
    r: (100 / (DEMI_VIEWBOX * 2)) * box.width
  }
}

/* ------------------------------------------------------- monitor-id tag */

let dispTag: HTMLDivElement | null = null

function ensureDisplayTag(): HTMLDivElement {
  if (!dispTag) {
    dispTag = document.createElement('div')
    dispTag.className = 'display-tag hidden'
    document.getElementById('stage')!.appendChild(dispTag)
  }
  return dispTag
}

/**
 * Kleine Monitor-ID ("1/2") direkt am Cursor bzw. — wenn der Cursor auf dem
 * ANDEREN Monitor ist — geklemmt am Fensterrand in Richtung des Cursors.
 * So ist immer sichtbar, auf welchem Screen der globale Cursor gerade liegt.
 *
 * AUSGESCHALTET: Die Monitor-ID-Pill ist deaktiviert und bleibt dauerhaft
 * ausgeblendet. (Zum Wiedereinschalten einfach das `dispTag?.classList.add
 * ('hidden'); return` entfernen.)
 */
function tickDisplayTag(
  g: (GlobalCursorInfo & { at: number }) | null,
  show: boolean,
  lookPt: { x: number; y: number } | null
) {
  // AUSGESCHALTET: Pill immer ausblenden und nie wieder zeigen.
  dispTag?.classList.add('hidden')
  return
}

const caretMeasure = document.createElement('canvas').getContext('2d')!
let chatInput: HTMLTextAreaElement | null = null
function tickGaze(dt: number) {
  // Waehrend einer Custom-Expression-Animation steuert die Animation das
  // Gesicht — der Cursor-Suchlauf darf nicht dazwischenfunken.
  if (isExpressionCustomAnim()) {
    tickDisplayTag(null, false, null)
    engine.setLook(gaze.step(dt, null, 1.4), clock, 0)
    return
  }

  const geo = ballGeometry()
  const def = STATE_BY_ID.get(engine.state)

  if (dragging) {
    tickDisplayTag(null, false, null)
    const velocityAge = performance.now() - lastDragVelocityAt
    const targetVx = velocityAge < 90 ? dragVx : 0
    const targetVy = velocityAge < 90 ? dragVy : 0
    const blendRate = 1 - Math.exp(-dt * 24)
    smoothDragVx += (targetVx - smoothDragVx) * blendRate
    smoothDragVy += (targetVy - smoothDragVy) * blendRate

    // Traegheit: die Augen bleiben zurueck, also entgegen der Bewegung.
    // Beim schnellen Ziehen schaut er dazu etwas nach oben.
    const normVx = clamp(smoothDragVx / 650, -1, 1)
    const normVy = clamp(smoothDragVy / 650, -1, 1)
    const yaw = -normVx * YAW_DRAG_MAX
    const pitch = PITCH + 8 * Math.abs(normVx) + normVy * PITCH_DRAG_MAX
    engine.setLook(gaze.step(dt, { yaw, pitch }, 1.7), clock, 0)
    return
  }
  // Losgelassen: der Schwung laeuft aus
  smoothDragVx *= Math.exp(-dt * 16)
  smoothDragVy *= Math.exp(-dt * 16)

  // Normales Blick-Tracking auf Cursor (mit Grace-Period nach Drag).
  // Blickziel: bevorzugt der GLOBALE Cursor (vom Main gepollt, gilt auf allen
  // Monitoren — Koordinaten fensterrelativ, also auch <0 oder >620). Nur wenn
  // der globaler Cursor nicht frisch ist, faellt er auf den DOM-Zeiger
  // zurueck, der ausschliesslich das eigene Fenster sieht.
  const inGracePeriod = clock < dragGraceUntil
  const nowMs = performance.now()
  const gFresh = globalCursor && nowMs - globalCursor.at < GLOBAL_CURSOR_FRESH_MS ? globalCursor : null
  const writing = (chatInput ??= document.querySelector<HTMLTextAreaElement>('#chat-input'))
  let contentLook: { x: number; y: number } | null = null
  if (writing && document.activeElement === writing && !isAiThinking && !isAiStreaming && !chatDock.classList.contains('pet-compact')) {
    const rect = writing.getBoundingClientRect()
    const measure = caretMeasure
    measure.font = getComputedStyle(writing).font
    const line = writing.value.slice(0, writing.selectionStart).split('\n').pop() || ''
    contentLook = { x: rect.left + Math.min(rect.width - 10, 8 + measure.measureText(line).width), y: rect.top + rect.height / 2 }
  }
  const lookPt = contentLook ?? gFresh ?? pointer
  const pointerIsRecent =
    nowMs - Math.max(lastPointerMoveTime, gFresh?.at ?? 0) < 3500
  const canAim = !dragging && !inGracePeriod && !!geo && !!lookPt && (def?.baseFace ?? false)
  let active = false
  let nx = 0
  let ny = 0
  if (canAim && geo && lookPt) {
    nx = clamp((lookPt.x - geo.cx) / Math.max(1, window.innerWidth / 2), -1, 1)
    ny = clamp((lookPt.y - geo.cy) / Math.max(1, window.innerHeight / 2), -1, 1)
    const dist = Math.hypot(lookPt.x - geo.cx, lookPt.y - geo.cy)
    // Mit globalem Cursor ist die Aufmerksamkeits-Reichweite der ganze
    // virtuelle Desktop (beide Screens "zusammengefuert"); ohne ihn (alter
    // Fallback) gilt wie bisher die enge Radius-Regel des eigenen Fensters.
    const nearEnough = gFresh ? true : dist <= Math.max(geo.r * 4.5, 340)
    active = !!contentLook || (nearEnough && pointerIsRecent) || settingsOpen
  }

  if (active || dragging || settingsOpen || isAiThinking || isAiStreaming) {
    lastActivityAt = clock
  }

  // Without a target he lets go where he is looking, so a move that starts now
  // takes over from there instead of sending the eyes to the middle first.
  const look = gaze.step(dt, active ? { yaw: nx * YAW_MAX, pitch: PITCH - ny * PITCH_MAX } : null)
  tickDisplayTag(gFresh, gaze.hold > 0.05, lookPt)
  engine.setLook(look, clock, 0)
}

/* --------------------------------------------------------- durchgriff */

function rectsContain(el: Element, x: number, y: number, pad = 6): boolean {
  const r = el.getBoundingClientRect()
  return x >= r.left - pad && x <= r.right + pad && y >= r.top - pad && y <= r.bottom + pad
}

/** Cursor klar ausserhalb des Pet-Fensters: dort liegt nichts Klickbares. */
function pointerOffWindow(): boolean {
  if (!pointer) return true
  const pad = 24
  return pointer.x < -pad || pointer.y < -pad || pointer.x > window.innerWidth + pad || pointer.y > window.innerHeight + pad
}

/** What of the dock can be seen, and so be clicked. Beside it the desktop has the mouse. */
const DOCK_PARTS = '#pet-bar, #reply, #reply-close, #reply-audio, .chip, .note-line, .pet-dock-mini'

function updateIgnore(overUi: boolean) {
  if (!overUi && !dragging && pointerOffWindow()) {
    // Haeufigster Fall (Maus irgendwo auf dem Desktop): ohne Layout-Abfragen entscheiden.
    if (!ignoring) {
      ignoring = true
      bridge.setIgnore(true)
    }
    return
  }
  const geo = ballGeometry()
  let overBall = false
  if (geo && pointer) {
    overBall = Math.hypot(pointer.x - geo.cx, pointer.y - geo.cy) <= geo.r + 18
  }
  const overEdit = !!pointer && rectsContain(editBtn, pointer.x, pointer.y)
  const { x = 0, y = 0 } = pointer ?? {}
  // the box around everything first, most of the time the mouse is not even near
  const overChat = !!pointer && rectsContain(chatDock, x, y, 16) &&
    Array.from(chatDock.querySelectorAll(DOCK_PARTS)).some((part) => part.checkVisibility({ opacityProperty: true }) && rectsContain(part, x, y, part.matches('.pet-dock-mini') ? 12 : 4))
  const petMenuEl = document.getElementById('pet-menu')
  const overMenu = !!pointer && petMenuEl && !petMenuEl.classList.contains('hidden') && rectsContain(petMenuEl, pointer.x, pointer.y)
  const shouldIgnore = !(overUi || overBall || overEdit || overChat || overMenu || dragging)
  if (shouldIgnore !== ignoring) {
    ignoring = shouldIgnore
    bridge.setIgnore(shouldIgnore)
  }
}

/* ---------------------------------------------------------- interaktion */

hostSvg.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return
  const geo = ballGeometry()
  if (!geo) return
  if (Math.hypot(e.clientX - geo.cx, e.clientY - geo.cy) > geo.r + 14) return
  try {
    hostSvg.setPointerCapture(e.pointerId)
  } catch {
    /* ignore */
  }
  dragging = true
  pacer.wake()
  dragMovedTotal = 0
  lastDragScreen = { x: e.screenX, y: e.screenY }
  dragPointerId = e.pointerId
  pendingDragDx = 0
  pendingDragDy = 0
  lastMoveTime = performance.now()
  lastDragVelocityAt = lastMoveTime
  lastPointerMoveTime = performance.now()
  dragVx = 0
  dragVy = 0
  smoothDragVx = 0
  smoothDragVy = 0
  hostSvg.classList.add('dragging')
  lastInteraction = clock
  lastActivityAt = clock
  if (engine.state === 'sleep') playOnce('wake')
  updateIgnore(false)
})

window.addEventListener('pointermove', (e) => {
  pointer = { x: e.clientX, y: e.clientY }
  pointerAt = performance.now()
  lastPointerMoveTime = performance.now()
  // Nur "bei ihm" zaehlt als Aktivitaet — sonst koennte er nie einschlafen.
  if (mouseNearPet()) {
    lastActivityAt = clock
    if (engine?.state === 'sleep') playOnce('wake')
  }
  if (engine) trackPetting(e.clientX, e.clientY)
  const target = e.target as Element | null
  const overUi = !!target?.closest?.('.ui')

  if (dragging && lastDragScreen) {
    const dx = e.screenX - lastDragScreen.x
    const dy = e.screenY - lastDragScreen.y
    const now = performance.now()
    const dt = Math.max(0.001, (now - lastMoveTime) / 1000)
    lastMoveTime = now

    if (dx !== 0 || dy !== 0) {
      queueDragMove(dx, dy)
      dragMovedTotal += Math.hypot(dx, dy)
      lastDragScreen = { x: e.screenX, y: e.screenY }

      const instVx = dx / dt
      const instVy = dy / dt
      dragVx = instVx
      dragVy = instVy
      lastDragVelocityAt = now
    }
  }

  updateIgnore(overUi)
})

function finishDrag(pointerId?: number) {
    if (!dragging || (pointerId !== undefined && dragPointerId !== pointerId)) return
    try {
      if (dragPointerId !== null) hostSvg.releasePointerCapture(dragPointerId)
    } catch {
      /* ignore */
    }
    flushDragMove()
    dragging = false
    dragPointerId = null
    lastDragScreen = null
    dragGraceUntil = clock + 1.65
    bridge.dragEnd?.()
    hostSvg.classList.remove('dragging')
    lastInteraction = clock
    updateIgnore(false)
    // Nur bei einem wirklich heftigen Schleudern benommen werden: hohe
    // Wildness (Speed deutlich ueber der Scared-Schwelle) UND eine
    // nennenswerte Distanz — kleine Zupfer oder kurze Verschiebungen
    // loesen nichts.
    if (dragMovedTotal > 40) bridge.onboardingTried?.('move')
    if (wildness > 0.85 && dragMovedTotal > 150) {
      playOnce('dizzy')
    } else if (dragMovedTotal > 40) {
      jelly()
    }
}

window.addEventListener('pointerup', (e) => finishDrag(e.pointerId), true)
window.addEventListener('pointercancel', (e) => finishDrag(e.pointerId), true)
window.addEventListener('blur', () => finishDrag())

// Klick (ohne Drag): Reaktion. Doppelklick: Zerplatzen UND Chat-Summon
// (Fallback neben dem globalen Hotkey).
hostSvg.addEventListener('click', (e) => {
  if (dragMovedTotal > 8) return
  const detail = (e as MouseEvent).detail
  lastInteraction = clock
  if (detail >= 2) {
    playOnce('burst')
    bridge.toggleChat?.()
  } else {
    jelly(0.6)
    playOnce(pick(CLICK_REACTIONS))
  }
})

/* ------------------------------------------------- drop target (fuettern) */

// Strays abfangen, damit Electron nie navigiert — der Ball ist das einzige
// echte Drop-Ziel (der Rest des Fensters ist Click-through).
document.addEventListener('dragover', (e) => e.preventDefault())
document.addEventListener('drop', (e) => e.preventDefault())

let dragOverActive = false
/** When the last drop went down. */
let swallowedAt = -10

/** Vortex (absorb) fuer Dragover: einmalig starten, laeuft dann stabil in Rotation. */
function tickDragVortex() {
  if (!dragOverActive) return
  if (engine.state !== 'absorb') {
    playOnce('absorb')
  }
  // Der absorb-State laeuft jetzt selbst: Phase 1 (Aufbau) -> Phase 2 (stabile Rotation,
  // Koerper ausgeblendet). Nie neu starten — der state bleibt, bis dragleave oder drop.
}

hostSvg.addEventListener('dragover', (e) => {
  e.preventDefault()
  e.stopPropagation()
  pointer = { x: e.clientX, y: e.clientY }
  lastActivityAt = clock
  if (!dragOverActive) {
    dragOverActive = true
    playOnce('absorb')
  }
})

hostSvg.addEventListener('dragleave', () => {
  if (!dragOverActive) return
  dragOverActive = false
  // null zwingt updateDragExpression, die konfigurierte Expression zurueckzuholen
  activeExprId = null
  if (engine.state === 'absorb') playOnce('idle')
})

hostSvg.addEventListener('drop', (e) => {
  e.preventDefault()
  e.stopPropagation()
  dragOverActive = false
  activeExprId = null
  // Swallowed: he grows back out of the vortex and wobbles. The main process
  // answers with one more 'absorb', which `onPlayState` leaves out then.
  if (engine.state === 'absorb') {
    swallowedAt = clock
    playOnce('idle')
    setTimeout(() => jelly(0.9), 260)
  }
  const files = Array.from(e.dataTransfer?.files ?? [])
  const paths = files
    .map((f) => bridge.pathForFile?.(f))
    .filter((p): p is string => typeof p === 'string' && p.length > 0)
  if (paths.length > 0) void bridge.attachPaths?.(paths)
})

/* ------------------------------------------------- context menu */

function showPetMenu(clientX: number, clientY: number) {
  const stage = document.getElementById('stage')!
  const stageRect = stage.getBoundingClientRect()

  // Erst sichtbar machen, damit die echte Groesse des neuen, inhaltlichen
  // Menues gemessen werden kann. So bleibt es auch bei kuenftigen Eintraegen
  // vollstaendig innerhalb der Stage.
  petMenu.classList.remove('hidden')
  // offsetWidth/offsetHeight: das Menue blendet noch ein und bewegt sich dabei.
  const menuWidth = petMenu.offsetWidth
  const menuHeight = petMenu.offsetHeight

  // Gewuenschte Stage-relative Position aus der Cursorposition
  const rawLeft = clientX - stageRect.left
  const rawTop = clientY - stageRect.top

  // Menue immer sicher innerhalb des 620x620 Stage-Containers halten (funktioniert auf jedem Monitor)
  const left = clamp(rawLeft, 8, Math.max(8, (stageRect.width || 620) - menuWidth - 8))
  const top = clamp(rawTop, 8, Math.max(8, (stageRect.height || 620) - menuHeight - 8))

  petMenu.style.left = `${left}px`
  petMenu.style.top = `${top}px`
  updateIgnore(true)
}

function hidePetMenu() {
  if (!petMenu.classList.contains('hidden')) {
    petMenu.classList.add('hidden')
    updateIgnore(false)
  }
}

hostSvg.addEventListener('contextmenu', (e) => {
  e.preventDefault()
  e.stopPropagation()
  lastInteraction = clock
  lastActivityAt = clock
  if (engine.state === 'sleep') playOnce('wake')
  showPetMenu(e.clientX, e.clientY)
  bridge.onboardingTried?.('menu')
})

menuChatBtn?.addEventListener('click', (e) => {
  e.stopPropagation()
  hidePetMenu()
  void bridge.openChatWindow?.()
})

menuSettingsBtn?.addEventListener('click', (e) => {
  e.stopPropagation()
  hidePetMenu()
  bridge.toggleSettings()
})

menuQuitBtn?.addEventListener('click', (e) => {
  e.stopPropagation()
  hidePetMenu()
  closePet()
})

document.addEventListener('pointerdown', (e) => {
  if (!petMenu.classList.contains('hidden') && !petMenu.contains(e.target as Node)) {
    hidePetMenu()
  }
})

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') hidePetMenu()
})

document.addEventListener('contextmenu', (e) => {
  if (!(e.target as Element).closest?.('.ui')) e.preventDefault()
})

function scheduleNextEvent(min = 7, max = 16) {
  nextEventAt = clock + min + Math.random() * (max - min)
}

/* -------------------------------------------------- settings & config */

editBtn.addEventListener('click', () => {
  lastActivityAt = clock
  if (engine.state === 'sleep') playOnce('wake')
  // Update verfuegbar? Dann Settings direkt auf dem About-Tab oeffnen.
  if (editBtn.classList.contains('update-available') && bridge.openSettingsTab) {
    bridge.openSettingsTab('about')
  } else {
    bridge.toggleSettings()
  }
  playOnce('swirl')
})

// Wird der Edit-Button blau, sobald ein Update verfuegbar ist.
bridge.onUpdateAvailable?.((available) => {
  editBtn.classList.toggle('update-available', !!available)
})

function watchOver() {
  settingsOpen = settingsVisible || onboarding !== 'off'
  if (settingsOpen) {
    lastActivityAt = clock
    if (engine?.state === 'sleep') playOnce('wake')
  } else {
    updateIgnore(false)
  }
}

bridge.onSettingsVisible((visible) => {
  settingsVisible = visible
  document.body.classList.toggle('settings-open', visible)
  watchOver()
})

function setOnboarding(place: OnboardingPlace) {
  onboarding = place
  document.body.classList.toggle('on-card', place === 'card')
  if (config) standOnCard()
  watchOver()
}
bridge.onOnboardingPlace?.(setOnboarding)

bridge.onConfigChanged((fresh) => {
  config = fresh
  applyConfig()
  if (config.eventsEnabled) scheduleNextEvent(3, 8)
})

// Ein-Shots aus dem Main-Prozess (absorb beim Drop, wink nach der Antwort, Bot-Tools)
bridge.onPlayState?.((id, duration) => {
  // The introduction can be faster than his own start, and there he waves anyway.
  if (!engine) return
  if (id === 'absorb' && clock - swallowedAt < 2) return
  playOnce(id === 'answered' ? pick(DONE_REACTIONS) : id, duration)
})

// Animations-Lock: haelt den Zustand, bis die Aktion (z. B. Zeichnen) fertig ist.
bridge.onAnimationHold?.((hold) => setAnimHold(hold))

// Custom-Animationen aus dem Bot-Tool pet_custom_animate
bridge.onCustomAnim?.((spec) => startCustomAnim(spec))

// Globaler Cursor (alle Monitore): Blickquelle Nr. 1. Bewegung zaehlt nur
// als Aktivitaet, wenn die Maus in der Naehe des Bloub ist — sonst schlaeft
// er nach einiger Zeit der Abwesenheit ein.
bridge.onGlobalCursor?.((p) => {
  globalCursor = { ...p, at: performance.now() }
  // Das Pet-Fenster ist ausserhalb seiner Controls click-through. Die globale
  // Cursor-Position ist deshalb die verlaessliche Hit-Test-Quelle: sonst kann
  // der erste Druck auf den Chat-/Hold-Button an Windows durchgereicht werden.
  pointer = { x: p.x, y: p.y }
  pointerAt = performance.now()
  lastPointerMoveTime = performance.now()
  updateIgnore(false)
  if (mouseNearPet()) {
    if (engine) lastActivityAt = clock
    if (!dragging && engine?.state === 'sleep') playOnce('wake')
  }
})

// The dock sits right under the ball, in the same window.
mountChat(chatDock, {
  onThinkingStart: () => {
    lastActivityAt = clock
    isAiThinking = true
    isAiStreaming = false
    engine.setState('thinking', clock)
  },
  onStreamingStart: () => {
    lastActivityAt = clock
    if (isAiThinking) {
      isAiThinking = false
      isAiStreaming = true
      engine.setState('talk', clock)
      busyUntil = clock + 60
    }
  },
  onTurnEnd: (success: boolean) => {
    lastActivityAt = clock
    isAiThinking = false
    isAiStreaming = false
    // Let a laugh or confetti from the last words finish.
    if (success && clock < busyUntil && TEXT_REACTIONS.includes(engine.state)) return
    if (success) playOnce(pick(DONE_REACTIONS))
    else engine.setState('idle', clock)
  },
  onReact: (kind) => {
    // Reaktion aus dem Text ("aha" / "oh nein" / "haha") — haelt den
    // Streaming-Zustand intakt; der tick kehrt danach zum Reden zurueck.
    lastActivityAt = clock
    playReaction(kind)
  },
  onListeningChange: (active) => {
    // Push-to-talk or live voice: attentive while he listens, idle afterwards.
    // A sent message switches to "thinking" by itself.
    lastActivityAt = clock
    isListening = active
    if (active) {
      engine.setState('focus', clock)
    } else if (!isAiThinking && !isAiStreaming) {
      engine.setState('idle', clock)
    }
  }
})

function updateDragExpression(dt: number) {
  if (!config || isAiThinking) return
  // Waehrend einer Custom-Expression-Animation ist die Engine schon vom
  // Animations-Player gesteuert — nicht mit der Konfig-Expression ueberschreiben.
  if (isExpressionCustomAnim()) return
  // Waehrend des Dragover-Vortex nicht die Expression umschalten
  if (dragOverActive) return
  let targetExpr: BotExpression | null = null
  let targetKey = ''

  const inactiveDuration = clock - lastActivityAt

  if (dragging) {
    const speed = Math.hypot(smoothDragVx, smoothDragVy)
    // Bei normaler Bewegung: excited (excite). Bei schnellem/wildem Schleudern: scared (effraye)
    const targetWild = speed > 550 ? 1 : 0
    wildness = clamp(wildness + (targetWild ? dt / 0.1 : -dt / 0.25))

    if (wildness > 0.35) {
      targetExpr = EXPRESSION_BY_ID.get('effraye') ?? null
      targetKey = 'effraye'
    } else {
      targetExpr = EXPRESSION_BY_ID.get('excite') ?? null
      targetKey = 'excite'
    }
  } else if (inactiveDuration >= TIME_TO_SLEEPY && engine.state !== 'sleep') {
    // Untouched & untracked -> sleepy eyes!
    wildness = 0
    targetExpr = EXPRESSION_BY_ID.get('somnolent') ?? null
    targetKey = 'somnolent'
  } else {
    wildness = 0
    targetExpr = EXPRESSION_BY_ID.get(config.expression) ?? null
    targetKey = config.expression
  }

  if (targetKey !== activeExprId) {
    activeExprId = targetKey
    engine.setExpression(targetExpr, clock)
    stayLively(0.7)
  }
}

/* ---------------------------------------------------------------- loop */

let lastMs = 0
let yawned = false

/** Blinzelt er gerade oder gleich? Ein Blinzeln dauert nur 0,18 s und wirkt im Ruhetakt abgehackt. */
function blinking(): boolean {
  return liveliness(clock).lid < 1 || liveliness(clock + 0.05).lid < 1
}

/**
 * Tempo bis zum naechsten Bild. Ruhig ist der Bloub nur, solange er atmet und
 * den Blick treiben laesst; alles andere bleibt fluessig.
 */
function framePace(): FramePace {
  if (dragging) return 'full'
  if (engine.state !== pacedState) {
    pacedState = engine.state
    // The longest way takes 1.1 s (into sleep), and up to 0.45 s more from behind his back.
    stayLively(1.6)
  }
  const resting = engine.state === 'idle' || engine.state === 'sleep'
  if (
    !resting || clock < livelyUntil || gaze.moving || swinging() ||
    activeCustomAnim || bodyRest || blinking() || glancing(clock)
  ) return 'smooth'
  return 'calm'
}

function tick(ms: number): FramePace {
  const dt = lastMs ? Math.min((ms - lastMs) / 1000, 0.1) : 0
  lastMs = ms
  clock += dt

  if (!dragging) {
    dragVx = 0
    dragVy = 0
  }

  const inactiveDuration = clock - lastActivityAt

  if (animHold) {
    // Lock aktiv: Zustand festhalten, nichts ueberschreiben (Alert beim Zeichnen etc.)
    // tickCustomAnim() laeuft weiter unten ohnehin an.
  } else if (dragOverActive) {
    // Vortex laeuft solange, bis Drop oder Drag-Leave — kein Sleep, kein Idle
    tickDragVortex()
  } else if (isAiThinking) {
    if (engine.state !== 'thinking') {
      engine.setState('thinking', clock)
    }
  } else if (isListening) {
    // Mikrofon-Aufnahme: aufmerksam bleiben (kein Sleep, kein Idle-Wechsel)
    if (engine.state !== 'focus') {
      engine.setState('focus', clock)
    }
  } else if (isAiStreaming && engine.state !== 'talk' && clock >= busyUntil) {
    // Nach einer Reaktion (aha/ohno) mitten im Stream zurueck zum Reden
    engine.setState('talk', clock)
  } else if (!isAiStreaming && !dragging && !settingsOpen && inactiveDuration >= TIME_TO_SLEEP) {
    // Deep sleep state with floating rotating Zs
    if (engine.state !== 'sleep') {
      engine.setState('sleep', clock)
    }
  } else if (!isAiStreaming && engine.state !== 'idle' && engine.state !== 'sleep' && clock >= busyUntil) {
    engine.setState('idle', clock)
  }

  if (
    config.eventsEnabled &&
    !settingsOpen &&
    !dragging &&
    !dragOverActive &&
    !isAiThinking &&
    !isAiStreaming &&
    !isListening &&
    inactiveDuration < TIME_TO_SLEEPY &&
    Number.isFinite(nextEventAt) &&
    clock >= nextEventAt &&
    engine.state === 'idle' &&
    clock - lastInteraction > 3
  ) {
    playRandomIdle()
    scheduleNextEvent()
  }

  // One yawn on the way from awake to sleepy
  if (inactiveDuration < TIME_TO_SLEEPY) {
    yawned = false
  } else if (!yawned && engine.state === 'idle' && !animHold && !settingsOpen && !isAiStreaming && !isListening) {
    yawned = true
    playOnce('yawn')
  }

  updateDragExpression(dt)
  tickGaze(dt)
  tickDragFollow(dt)
  tickCustomAnim()
  tickBodyRest()
  bot.update(engine.sample(clock), ink())
  return framePace()
}

// Ausgeblendetes Fenster: nichts zeichnen. backgroundThrottling ist fuer das
// Pet aus, Chromium pausiert die Schleife deshalb nicht von selbst.
bridge.onPetShown?.((shown) => {
  if (!shown && activeCustomAnim) finishCustomAnim(activeCustomAnim.spec.id)
  lastMs = 0
  // Fuer CSS-Animationen: die laufen ausgeblendet sonst ebenfalls weiter.
  document.body.classList.toggle('pet-hidden', !shown)
  pacer.setPaused(!shown)
})

let isExiting = false

function closePet() {
  if (isExiting) return
  isExiting = true
  // Laufende Custom-Animation sauber beenden (Body-Transform zuruecksetzen)
  if (activeCustomAnim) finishCustomAnim(activeCustomAnim.spec.id)
  // Chat-Dock mit Ausblend-Animation schliessen, falls sichtbar
  if (!chatDock.classList.contains('hidden')) {
    chatDock.classList.add('closing')
  }
  hidePetMenu()
  ballWrap.classList.remove('spawn-in')
  ballWrap.classList.add('despawn-out')
  playOnce('burst')
  setTimeout(() => {
    bridge.confirmQuit?.()
  }, 480)
}

bridge.onQuitRequested?.(() => closePet())

/* ---------------------------------------------------------------- init */

async function init() {
  setOnboarding(await bridge.getOnboardingPlace?.() ?? 'off')
  config = await bridge.getConfig()

  engine = new BotEngine(RAYON, 'idle', null, null)

  bot = makeBotSvg()
  hostSvg.setAttribute('viewBox', bot.svg.getAttribute('viewBox')!)
  while (bot.svg.firstChild) hostSvg.appendChild(bot.svg.firstChild)

  applyConfig()
  scheduleNextEvent(4, 9)

  ballWrap.classList.add('spawn-in')
  playOnce('wave')

  bot.update(engine.sample(0), ink())
  pacer.start()

  // Debug-Hook (CDP/Selbstkontrolle): Zustaende und Anims von aussen erzwingen.
  ;(window as unknown as Record<string, unknown>).__bloubDebug = {
    play: playOnce,
    state: () => engine.state
  }
}

void init()
