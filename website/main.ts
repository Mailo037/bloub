import { BotEngine, type Look } from '../vendor/bot/engine'
import { EXPRESSION_BY_ID, DEFAULT_EXPRESSION } from '../vendor/bot/expressions'
import { SHAPES, COLORS, SHAPE_BY_ID, COLOR_BY_ID } from '../vendor/bot/skins'
import { STATE_BY_ID, type StateId } from '../vendor/bot/states'
import { EXTRA_STATES } from '../vendor/bot/states-extra'
import { RAYON } from '../vendor/bot/repere'
import { clamp, r2 } from '../vendor/bot/math'
import { recoil, ramp } from '../vendor/bot/motion'
import { YAW_MAX, PITCH_MAX, PITCH } from '../vendor/ui/gaze'
import { GazeFollower } from '../src/gaze-follow'
import { makeBotSvg, markOn, SVG_NS, SHAPE_LABELS, COLOR_LABELS } from '../src/shared'
import { iconStack, uiIcon } from '../src/ui/icons'
import { fetchRelease, isRelease, releaseView, type Release, type ReleaseState } from './release'

/* Startwerte; squircle + bleu entsprechen dem App-Icon. */
const START_SHAPE = 'squircle'
const START_COLOR = 'bleu'
const FOLLOW_CURSOR = true

const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)')

const byId = <T extends Element = HTMLElement>(id: string) => document.getElementById(id) as unknown as T

/* ------------------------------------------------------------ avatare */

/**
 * Drei Instanzen der echten Engine (Hero, Desktop-Buehne, Customize). Jede hat
 * ihren eigenen Blick, Form und Farbe teilen sie sich.
 */
interface Avatar {
  host: SVGSVGElement
  group: SVGGElement
  engine: BotEngine
  bot: ReturnType<typeof makeBotSvg>
  gaze: GazeFollower
  /** End of a move, then back to 'idle'. 0 = none is playing. */
  moveUntil: number
}

let shapeId = START_SHAPE
let colorId = START_COLOR
let clock = 0
let lastMs = 0
let bounceAt = -10
let pointer: { x: number; y: number } | null = null
let lastPointerMove = -Infinity

const radiiOf = (id: string) => SHAPE_BY_ID.get(id)?.radii ?? null

function mountAvatar(host: SVGSVGElement): Avatar {
  const engine = new BotEngine(RAYON, 'idle', radiiOf(shapeId), EXPRESSION_BY_ID.get(DEFAULT_EXPRESSION) ?? null)
  const bot = makeBotSvg()
  // Wie pet.ts: Inhalt in das vorhandene SVG umhaengen. Die Gruppe traegt den Bounce.
  const group = document.createElementNS(SVG_NS, 'g')
  while (bot.svg.firstChild) group.appendChild(bot.svg.firstChild)
  host.appendChild(group)
  return { host, group, engine, bot, gaze: new GazeFollower(), moveUntil: 0 }
}

const hero = mountAvatar(byId('hero-bot').querySelector('svg')!)
const desk = mountAvatar(byId<SVGSVGElement>('desk-bot'))
const studio = mountAvatar(byId<SVGSVGElement>('studio-bot'))
const helper = mountAvatar(byId<SVGSVGElement>('control-bot'))
const avatars = [hero, desk, studio, helper]

/** Ohne Bewegung: Blick der Pose, keine Drift. */
const STILL: Look = { yaw: 0, pitch: 0, mix: 0, spin: 0, wander: 0 }

/** The gaze rule of pet.ts, for the page instead of the pet's window. */
function aim(a: Avatar, rect: DOMRect, dt: number, recent: boolean) {
  let target: { yaw: number; pitch: number } | null = null
  if (FOLLOW_CURSOR && pointer && recent && STATE_BY_ID.get(a.engine.state)?.baseFace) {
    const nx = clamp((pointer.x - (rect.left + rect.width / 2)) / Math.max(1, window.innerWidth / 2), -1, 1)
    const ny = clamp((pointer.y - (rect.top + rect.height / 2)) / Math.max(1, window.innerHeight / 2), -1, 1)
    target = { yaw: nx * YAW_MAX, pitch: PITCH - ny * PITCH_MAX }
  }
  const look = a.gaze.step(dt, target)
  if (reducedMotion.matches) a.engine.setLook(look ? { ...look, wander: 0, leanX: 0, leanY: 0 } : STILL, clock, 0)
  else a.engine.setLook(look, clock, 0)
}

/** Wobble of a new shape. Starts softly, dies away, and the feet stay on the ground. */
function wobble(t: number): string {
  if (reducedMotion.matches || t < 0 || t >= 1.4) return ''
  const b = recoil(t, 0, 2.2, 4.2) * ramp(t, 0, 0.12) * 0.14
  const sy = 1 - b
  const sx = 1 + b * 0.7
  return `translate(0 ${r2((1 - sy) * RAYON)}) scale(${sx.toFixed(4)} ${sy.toFixed(4)})`
}

/** Spielt einen Move wie im Pet: einmal ganz, dann zurueck zur Ruhe. */
function play(a: Avatar, id: StateId) {
  const def = STATE_BY_ID.get(id)
  if (!def) return
  a.engine.setState(id, clock)
  a.moveUntil = clock + Math.max(def.duration, def.minDuration ?? 0)
}

function tick(ms: number) {
  requestAnimationFrame(tick)
  const dt = lastMs ? Math.min((ms - lastMs) / 1000, 0.064) : 0
  lastMs = ms
  clock += dt

  const ink = COLOR_BY_ID.get(colorId)?.hex ?? '#3b93f0'
  const squash = wobble(clock - bounceAt)
  const recent = performance.now() - lastPointerMove < 3500

  for (const a of avatars) {
    if (a.moveUntil && clock >= a.moveUntil) {
      a.moveUntil = 0
      a.engine.setState('idle', clock)
      if (a === studio) markMove(null)
    }
    const rect = a.host.getBoundingClientRect()
    // ausserhalb des Viewports nichts zeichnen (und kein 0/0 in den Blick)
    if (!rect.width || rect.bottom < 0 || rect.top > window.innerHeight) continue
    aim(a, rect, dt, recent)
    if (squash) a.group.setAttribute('transform', squash)
    else a.group.removeAttribute('transform')
    a.bot.update(a.engine.sample(clock), ink)
  }
}

window.addEventListener(
  'pointermove',
  (e) => {
    pointer = { x: e.clientX, y: e.clientY }
    lastPointerMove = performance.now()
  },
  { passive: true }
)

/** Antippen zeigt der Reihe nach, was Bloub kann. */
const HERO_MOVES: StateId[] = ['wave', 'bounce', 'love', 'spin', 'laugh', 'celebrate', 'dance']
let heroTaps = 0
byId('hero-bot').addEventListener('click', () => {
  play(hero, HERO_MOVES[heroTaps++ % HERO_MOVES.length]!)
})

/* ---------------------------------------------------------- customize */

const shapeList = byId('shape-list')
const colorList = byId('color-list')

function syncPickers() {
  for (const btn of shapeList.querySelectorAll<HTMLButtonElement>('button')) {
    btn.setAttribute('aria-pressed', String(btn.dataset.id === shapeId))
  }
  for (const btn of colorList.querySelectorAll<HTMLButtonElement>('button')) {
    btn.setAttribute('aria-pressed', String(btn.dataset.id === colorId))
  }
  byId('shape-label').textContent = SHAPE_LABELS[shapeId] ?? shapeId
  byId('color-label').textContent = COLOR_LABELS[colorId] ?? colorId
}

function pickShape(id: string) {
  shapeId = id
  for (const a of avatars) a.engine.setShape(radiiOf(id), clock)
  bounceAt = clock
  syncPickers()
}

function pickColor(id: string) {
  colorId = id
  syncPickers()
}

for (const shape of SHAPES) {
  const btn = document.createElement('button')
  btn.type = 'button'
  btn.className = 'option'
  btn.dataset.id = shape.id
  btn.textContent = SHAPE_LABELS[shape.id] ?? shape.id
  btn.addEventListener('click', () => pickShape(shape.id))
  shapeList.append(btn)
}

for (const color of COLORS) {
  const label = COLOR_LABELS[color.id] ?? color.id
  const btn = document.createElement('button')
  btn.type = 'button'
  btn.className = 'swatch'
  btn.dataset.id = color.id
  btn.title = label
  btn.setAttribute('aria-label', label)
  btn.style.background = color.hex
  btn.style.color = markOn(color.hex)
  btn.append(uiIcon('check', 14))
  btn.addEventListener('click', () => pickColor(color.id))
  colorList.append(btn)
}

const moveList = byId('move-list')

function markMove(id: StateId | null) {
  for (const btn of moveList.querySelectorAll<HTMLButtonElement>('button')) btn.classList.toggle('is-playing', btn.dataset.id === id)
}

for (const move of EXTRA_STATES) {
  const btn = document.createElement('button')
  btn.type = 'button'
  btn.className = 'option'
  btn.dataset.id = move.id
  btn.textContent = move.id
  btn.addEventListener('click', () => {
    play(studio, move.id)
    markMove(move.id)
  })
  moveList.append(btn)
}

// Anzahl direkt aus skins.ts, damit die Ueberschrift nie veraltet
for (const el of document.querySelectorAll<HTMLElement>('[data-count="shapes"]')) el.textContent = String(SHAPES.length)
for (const el of document.querySelectorAll<HTMLElement>('[data-count="colors"]')) el.textContent = String(COLORS.length)

syncPickers()

/* -------------------------------------------------------------- tools */

const toolRows = [...byId('tool-list').querySelectorAll<HTMLButtonElement>('[role="switch"]')]

function syncToolCount() {
  const on = toolRows.filter((row) => row.getAttribute('aria-checked') === 'true').length
  byId('tool-count').textContent = `${on} of ${toolRows.length} tools enabled`
}

for (const row of toolRows) {
  row.addEventListener('click', () => {
    row.setAttribute('aria-checked', String(row.getAttribute('aria-checked') !== 'true'))
    syncToolCount()
  })
}
syncToolCount()

/* The bar from src/control.ts, with a few things Bloub could be doing. */
const TASKS = ['Opening your music', 'Filling in the form', 'Tidying up the downloads', 'Looking for the setting']
const CONTROL_MS = 2600
let task = 0

function say(id: string, text: string) {
  const line = byId(id)
  const old = [...line.children].filter((child) => !child.classList.contains('leaving'))
  if (old.at(-1)?.textContent === text) return
  for (const span of old) {
    span.classList.add('leaving')
    window.setTimeout(() => span.remove(), 300)
  }
  const span = document.createElement('span')
  span.textContent = text
  line.append(span)
}

let controlTimer = 0
function control(stopped = false) {
  window.clearTimeout(controlTimer)
  say('control-title', stopped ? 'Stopped' : 'Bloub is using your PC')
  say('control-note', stopped ? 'The mouse is all yours.' : TASKS[task++ % TASKS.length]!)
  controlTimer = window.setTimeout(control, CONTROL_MS)
}
controlTimer = window.setTimeout(control, CONTROL_MS)
byId('control-stop').addEventListener('click', () => {
  play(helper, 'nod')
  control(true)
})
byId('control-switch').addEventListener('click', () => {
  const on = byId('control-switch').getAttribute('aria-checked') === 'true'
  byId('control-demo').classList.toggle('off', !on)
  byId('control-demo').inert = !on
})

/* --------------------------------------------------------- dock demo */

const DESK: Array<[prompt: string, reply: string, move: StateId]> = [
  ['Rename these screenshots by date?', 'Done — 23 files renamed to YYYY-MM-DD. Want me to sort them into folders too?', 'celebrate'],
  ['What did I name the API test file?', 'It’s api/tests/smoke.test.ts — last edited this morning.', 'wink'],
  ['Remind me what Ctrl+K does here', 'It opens the chat list. Ctrl+N starts a new chat.', 'bounce']
]

const deskPrompt = byId('desk-prompt')
const deskReply = byId('desk-reply')
const deskThinking = byId('desk-thinking')
const deskBubble = byId('desk-bubble')
const deskAction = byId('desk-action')
const deskIcon = iconStack(['send', 'stop', 'voice'], 18)
deskAction.append(deskIcon.el)
byId('desk-chat').append(uiIcon('open', 18))

/** The bar as in src/chat.ts: the right button sends, stops or starts a talk. */
function deskBar(action: 'send' | 'stop' | 'voice', text = '') {
  deskAction.dataset.action = action
  deskIcon.show(action)
  deskPrompt.textContent = text || 'Message Bloub…'
  deskPrompt.classList.toggle('is-placeholder', !text)
}

function deskState(id: StateId) {
  desk.moveUntil = 0
  desk.engine.setState(id, clock)
}

/**
 * As in the pet window: write, send, 'thinking', the answer streams in as 'talk',
 * then a short reaction. With reduced motion the demo shows a finished answer and
 * goes on when the setting is off again.
 */
function runDesk(i: number) {
  const [prompt, reply, move] = DESK[i % DESK.length]!
  if (reducedMotion.matches) {
    deskBar('voice')
    deskBubble.classList.remove('is-empty')
    deskReply.textContent = reply
    deskThinking.hidden = true
    deskState('idle')
    reducedMotion.addEventListener('change', () => runDesk(i + 1), { once: true })
    return
  }
  deskBar('send', prompt)
  deskBubble.classList.add('is-empty')
  window.setTimeout(() => {
    deskBar('stop')
    deskReply.textContent = ''
    deskThinking.hidden = false
    deskBubble.classList.remove('is-empty')
    deskState('thinking')
  }, 1300)
  window.setTimeout(() => {
    deskThinking.hidden = true
    deskState('talk')
    let n = 0
    const step = () => {
      n += 2
      deskReply.textContent = reply.slice(0, n)
      if (n < reply.length) {
        window.setTimeout(step, 28)
      } else {
        deskBar('voice')
        play(desk, move)
        window.setTimeout(() => runDesk(i + 1), 3200)
      }
    }
    step()
  }, 2400)
}

/* ------------------------------------------------------------ release */

const CACHE_KEY = 'bloub-landing-release'
const CACHE_TTL = 10 * 60 * 1000

function applyReleaseToDom(state: ReleaseState) {
  const view = releaseView(state)
  for (const el of document.querySelectorAll<HTMLElement>('[data-release-text]')) {
    const value = view.text[el.dataset.releaseText as keyof typeof view.text]
    if (value !== undefined) el.textContent = value
  }
  for (const el of document.querySelectorAll<HTMLAnchorElement>('[data-release-href]')) {
    const value = view.href[el.dataset.releaseHref as keyof typeof view.href]
    if (value !== undefined) el.href = value
  }
}

/** Beim Build eingebettetes Release (vite.config.ts), falls die API gerade nicht antwortet. */
function readSeed(): Release | null {
  try {
    const data: unknown = JSON.parse(document.getElementById('release-seed')?.textContent || 'null')
    return isRelease(data) ? data : null
  } catch {
    return null
  }
}

function readCache(): Release | null {
  try {
    const cached = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null') as { at?: number; data?: unknown } | null
    if (cached && typeof cached.at === 'number' && Date.now() - cached.at < CACHE_TTL && isRelease(cached.data)) {
      return cached.data
    }
  } catch {
    /* localStorage gesperrt oder kaputt: einfach neu laden */
  }
  return null
}

function writeCache(data: Release) {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify({ at: Date.now(), data }))
  } catch {
    /* ohne Cache weiter */
  }
}

/** Holt bei jedem Aufruf das neueste Release (max. alle 10 min pro Browser, API-Limit 60/h). */
async function loadRelease() {
  const cached = readCache()
  if (cached) return applyReleaseToDom(cached)
  try {
    const release = await fetchRelease({ timeoutMs: 10000 })
    writeCache(release)
    applyReleaseToDom(release)
  } catch {
    applyReleaseToDom(readSeed() ?? 'failed')
  }
}

/* --------------------------------------------------------------- start */

for (const a of avatars) a.bot.update(a.engine.sample(0), COLOR_BY_ID.get(colorId)?.hex ?? '#3b93f0')
requestAnimationFrame(tick)
if (!reducedMotion.matches) play(hero, 'wave')
runDesk(0)
void loadRelease()
