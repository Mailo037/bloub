import { BotEngine } from '../vendor/bot/engine'
import { RAYON } from '../vendor/bot/repere'
import { COLOR_BY_ID, DEFAULT_COLOR, DEFAULT_SHAPE, SHAPE_BY_ID } from '../vendor/bot/skins'
import { DEFAULT_EXPRESSION, EXPRESSION_BY_ID } from '../vendor/bot/expressions'
import { getBridge, makeBotSvg, type ControlState, type PetConfig } from './shared'
import { uiIcon } from './ui/icons'
import { sayRisky } from './ui/kit'
import { leave, resize } from './ui/motion'

const element = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T
const bridge = getBridge()
const bar = element('control')
const stop = element<HTMLButtonElement>('control-stop')
const yes = element<HTMLButtonElement>('control-yes')
const no = element<HTMLButtonElement>('control-no')

/** So long a new question ignores clicks: the hand may be on its way to something else. */
const TOO_SOON_MS = 450
let state: ControlState = { view: 'off' }
let askedAt = 0

/* ------------------------------------------------------------------ Bloub itself */

const bot = makeBotSvg()
const engine = new BotEngine(RAYON, 'idle', null, null)
let ink = ''
let running = false
element('control-bot').append(bot.svg)

function wear(config: PetConfig) {
  const clock = performance.now() / 1000
  engine.setShape(SHAPE_BY_ID.get(config.shape ?? DEFAULT_SHAPE)?.radii ?? null, clock)
  engine.setExpression(EXPRESSION_BY_ID.get(config.expression ?? DEFAULT_EXPRESSION) ?? null, clock)
  ink = COLOR_BY_ID.get(config.color ?? DEFAULT_COLOR)?.hex ?? ''
}

function draw(now: number) {
  if (!running) return
  bot.update(engine.sample(now / 1000), ink)
  requestAnimationFrame(draw)
}

/* ----------------------------------------------------------------------- the bar */

function say(id: string, text: string, risky = false) {
  const line = element(id)
  const old = [...line.children].filter((child) => !child.classList.contains('leaving')) as HTMLElement[]
  if (old.length === 1 && old[0]!.textContent === text && old[0]!.classList.contains('risky') === risky) return
  for (const span of old) leave(span)
  const span = document.createElement('span')
  sayRisky(span, text, risky)
  span.title = text
  line.append(span)
}

/** What the question is about, as it lies on the disk. A click shows it there. */
function files({ id, items, more }: ControlState & { view: 'ask' }) {
  const rows = items.map(({ name, path, folder }, index) => {
    const row = document.createElement('li')
    const file: HTMLElement = document.createElement(path ? 'button' : 'div')
    const text = document.createElement('span')
    text.textContent = name
    file.className = 'control-file'
    file.append(uiIcon(folder ? 'folder' : 'file', 18), text)
    if (path) {
      file.title = path
      file.append(uiIcon('chevron-right', 14))
      file.addEventListener('click', (event) => {
        // A double click is meant once.
        if (event.detail < 2 && state.view === 'ask' && state.id === id && !tooSoon()) bridge.showControlFile?.(id, index)
      })
    }
    row.append(file)
    return row
  })
  if (more > 0) {
    const others = document.createElement('li')
    others.className = 'control-others'
    others.textContent = `and ${more} more`
    rows.push(others)
  }
  const list = element('control-files')
  list.replaceChildren(...rows)
  list.scrollTop = 0
}

function show(next: ControlState) {
  const before = state.view
  const same = next.view === 'ask' && state.view === 'ask' && next.id === state.id
  state = next
  element('control-enter').classList.toggle('hidden', next.view !== 'ask' || !next.enter)
  if (same) return
  bar.classList.toggle('hidden', next.view === 'off')
  if (next.view === 'off') {
    window.setTimeout(() => { if (state.view === 'off') running = false }, 400)
    return
  }
  if (before === 'off') void bridge.getConfig().then(wear)
  if (!running) {
    running = true
    requestAnimationFrame(draw)
  }
  const asking = next.view === 'ask'
  bar.setAttribute('role', asking ? 'alertdialog' : 'status')
  const turn = () => {
    bar.classList.toggle('asking', asking)
    stop.classList.toggle('hidden', asking)
  }
  if (next.view === 'ask') {
    turn()
    if (before !== 'ask') engine.setState('wave', performance.now() / 1000)
    askedAt = performance.now()
    say('control-title', next.title, next.risky)
    say('control-note', next.detail)
    const text = element('control-text')
    text.textContent = next.text
    text.scrollTop = 0
    files(next)
    const long = element('control-long')
    long.classList.toggle('hidden', !next.cut)
    element('control-said').textContent = next.said
    yes.textContent = next.yes
    yes.className = `k-btn ${next.risky ? 'danger' : 'primary'}`
    no.textContent = next.no
  } else {
    const words = () => {
      turn()
      say('control-title', next.view === 'wait' ? 'You have the mouse' : 'Bloub is using your PC')
      say('control-note', next.view === 'wait' ? 'It goes on when you let go.' : next.note || 'Getting started')
    }
    if (before === 'ask') {
      engine.setState('idle', performance.now() / 1000)
      // A question may be three lines high.
      resize(bar.querySelector<HTMLElement>('.control-row')!, words)
    } else words()
    element('control-esc').classList.toggle('hidden', !next.esc)
  }
}

const tooSoon = () => performance.now() - askedAt < TOO_SOON_MS
const answer = (ok: boolean) => {
  if (state.view !== 'ask' || tooSoon()) return
  bridge.answerControl?.(state.id, ok)
}
yes.addEventListener('click', () => answer(true))
no.addEventListener('click', () => answer(false))
stop.addEventListener('click', () => bridge.stopControl?.())

// Beside the bar the mouse belongs to whatever is below.
let over = false
window.addEventListener('mousemove', (event) => {
  const now = bar.contains(document.elementFromPoint(event.clientX, event.clientY))
  if (now === over) return
  over = now
  bridge.hoverControl?.(over)
})
document.addEventListener('mouseleave', () => {
  if (!over) return
  over = false
  bridge.hoverControl?.(false)
})

bridge.onControl?.(show)
void bridge.getConfig().then((config) => {
  wear(config)
  bridge.controlReady?.()
})
