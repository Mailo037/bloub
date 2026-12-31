/** The settings window: pages, and every setting that is one switch, choice or number. */
import { EXPRESSIONS } from '../vendor/bot/expressions'
import { SHAPES, COLORS } from '../vendor/bot/skins'
import {
  getBridge,
  frozenPreview,
  EXPRESSION_LABELS,
  SHAPE_LABELS,
  COLOR_LABELS,
  markOn,
  type AudioConfig,
  type ChatConfig,
  type Grant,
  type PetConfigShape
} from './shared'
import { attachMenu } from './ui/context-menu'
import { uiIcon } from './ui/icons'
import './ui/keyboard'
import { confirmDialog, createHotkey, createSelect, createSwitch, feedback, keyLabel, type SelectOption } from './ui/kit'
import { leave } from './ui/motion'
import { setupAbout } from './settings-about'
import { setupProviderSettings } from './provider-settings'
import { setupRecall } from './settings-recall'
import { setupRecordings } from './settings-recordings'
import { setupSettingsSearch } from './settings-search'
import { setupSettingsSidebar } from './settings-sidebar'

const bridge = getBridge()
const element = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T

let config: PetConfigShape
let grants: Grant[] = []

const save = (partial: Partial<PetConfigShape>) => void bridge.updateConfig(partial)
/** The app stores the chat and voice blocks as a whole, so the rest goes along. */
const saveChat = (partial: Partial<ChatConfig>) => save({ chat: { ...config.chat, grants, ...partial } })
const saveAudio = (partial: Partial<AudioConfig>) => save({ audio: { ...config.audio, ...partial } })

function debounce(ms: number, fn: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  return () => {
    clearTimeout(timer)
    timer = setTimeout(fn, ms)
  }
}

/* ------------------------------------------------------------- building blocks */

function addSwitch(slot: string, label: string, description: string, onChange: (on: boolean) => void, { risky = false } = {}) {
  const control = createSwitch({ label, description, onChange, risky })
  element(slot).replaceChildren(control.el)
  return control
}

function addChoice(slot: string, options: SelectOption[], onChange: (value: string) => void) {
  const control = createSelect({ options, onChange })
  element(slot).replaceChildren(control.el)
  return control
}

/** A whole number that is saved when the field is left and stays within its limits. */
function addNumber(id: string, fallback: number, onChange: (value: number) => void) {
  const input = element<HTMLInputElement>(id)
  input.addEventListener('change', () => {
    const wanted = Math.round(Number(input.value))
    const value = Math.min(Number(input.max), Math.max(Number(input.min), Number.isFinite(wanted) && input.value ? wanted : fallback))
    input.value = String(value)
    onChange(value)
  })
  return { setValue: (value: number | undefined) => { if (document.activeElement !== input) input.value = String(value ?? fallback) } }
}

/* ------------------------------------------------------------------ appearance */

const sizeRange = element<HTMLInputElement>('size-range')
const sizeValue = element('size-val')

interface Look { id: string; button: HTMLButtonElement; draw?: () => void }

/** Buttons for one part of the look. They are built once, so the focus stays where it is. */
function addLooks(container: HTMLElement, kind: 'expression' | 'shape' | 'color', looks: Look[]) {
  for (const { id, button } of looks) {
    button.type = 'button'
    button.dataset.id = id
    button.addEventListener('click', () => save({ [kind]: id }))
  }
  container.replaceChildren(...looks.map((look) => look.button))
  return (selected: string) => {
    for (const { id, button, draw } of looks) {
      draw?.()
      button.classList.toggle('selected', id === selected)
      button.setAttribute('aria-pressed', String(id === selected))
    }
  }
}

/** A small still Bloub with its name. It wears the rest of the current look. */
function miniature(label: string, part: Parameters<typeof frozenPreview>[1]): Omit<Look, 'id'> {
  const button = document.createElement('button')
  button.className = 'pill'
  const name = document.createElement('span')
  name.textContent = label
  let drawn = ''
  return {
    button,
    draw: () => {
      const look = { expressionId: config.expression, shapeId: config.shape, colorId: config.color, ...part }
      const key = JSON.stringify(look)
      if (key === drawn) return
      drawn = key
      button.replaceChildren(frozenPreview(42, look), name)
    }
  }
}

function swatch(hex: string, label: string): Omit<Look, 'id'> {
  const button = document.createElement('button')
  button.className = 'swatch'
  button.style.background = hex
  button.style.color = markOn(hex)
  button.title = label
  button.setAttribute('aria-label', label)
  button.append(uiIcon('check', 16))
  return { button }
}

const showExpression = addLooks(element('expr-pills'), 'expression',
  EXPRESSIONS.map(({ id }) => ({ id, ...miniature(EXPRESSION_LABELS[id] ?? id, { expressionId: id }) })))
const showShape = addLooks(element('shape-pills'), 'shape',
  SHAPES.map(({ id }) => ({ id, ...miniature(SHAPE_LABELS[id] ?? id, { shapeId: id }) })))
const showColor = addLooks(element('color-row'), 'color',
  COLORS.map(({ id, hex }) => ({ id, ...swatch(hex, COLOR_LABELS[id] ?? id) })))

function showSize(size: number) {
  sizeValue.textContent = `${size} px`
}

sizeRange.addEventListener('input', () => {
  showSize(Number(sizeRange.value))
  save({ ballSize: Number(sizeRange.value) })
})

function syncLook() {
  showExpression(config.expression)
  showShape(config.shape)
  showColor(config.color)
  if (!sizeRange.matches(':active')) sizeRange.value = String(config.ballSize)
  showSize(config.ballSize)
}

/* -------------------------------------------------------------------- AI model */

const addressInput = element<HTMLInputElement>('chat-baseurl')
const modelInput = element<HTMLInputElement>('chat-model')
const testButton = element<HTMLButtonElement>('chat-test-btn')
const testResult = element('chat-test-result')

let pickedType = false
const connectionType = addChoice('chat-protocol', [
  { value: 'openai-completions', label: 'Chat Completions', description: 'OpenAI and most other services' },
  { value: 'openai-responses', label: 'Responses', description: "OpenAI's newer interface" },
  { value: 'anthropic-messages', label: 'Messages', description: 'Anthropic, for Claude' }
], () => {
  pickedType = true
  saveService()
})

const saveServiceNow = () => saveChat({
  baseUrl: addressInput.value.trim(),
  protocol: connectionType.getValue(),
  model: modelInput.value.trim()
})
const saveService = debounce(400, saveServiceNow)
for (const field of [addressInput, modelInput]) field.addEventListener('change', saveServiceNow)

/** The connection type for a known address. A choice made by hand always wins. */
function typeFor(address: string): string | null {
  try {
    const host = new URL(address).hostname.toLowerCase()
    if (host === 'api.anthropic.com') return 'anthropic-messages'
    if (host === 'localhost' || host === '127.0.0.1' || host.endsWith('.localhost')) return 'openai-completions'
  } catch { /* not a full address yet */ }
  return null
}

addressInput.addEventListener('input', () => {
  const type = pickedType ? null : typeFor(addressInput.value.trim())
  if (type) connectionType.setValue(type)
  saveService()
})
modelInput.addEventListener('input', saveService)

testButton.addEventListener('click', () => {
  testButton.disabled = true
  feedback(testResult, 'Testing…')
  void bridge.testProvider?.()?.then((res) => {
    testButton.disabled = false
    feedback(testResult, res.ok ? 'It works.' : (res.error ?? 'It did not work.'), res.ok ? 'ok' : 'err')
  })
})

/* ------------------------------------------------------------------------ chat */

const hotkeyStatus = element('hotkey-status')
const chatHotkey = createHotkey({
  label: 'Shortcut that opens the chat',
  onChange: (keys) => void bridge.setHotkey?.(keys)?.then(({ activeHotkey }) => showHotkeyState(activeHotkey))
})
element('chat-hotkey').replaceChildren(chatHotkey.el)

/** Only speaks up when the keys are taken. */
function showHotkeyState(active: string | null) {
  if (active === chatHotkey.getValue()) feedback(hotkeyStatus, '')
  else if (active) feedback(hotkeyStatus, `Another app uses these keys. Until you pick others, ${keyLabel(active)} opens the chat.`, 'err')
  else feedback(hotkeyStatus, 'Another app uses these keys. Pick others.', 'err')
}

const answerLength = addChoice('chat-verbosity-slot', [
  { value: 'concise', label: 'Short', description: 'One or two sentences' },
  { value: 'balanced', label: 'Medium', description: 'Short, with the useful details' },
  { value: 'detailed', label: 'Long', description: 'With steps and examples' }
], (verbosity) => saveChat({ verbosity }))

const memorySwitch = addSwitch('memory-toggle-slot', 'Remember things about me',
  'Your name, what you like, your projects. Saved on this PC and used in every chat.',
  (memoryEnabled) => saveChat({ memoryEnabled }))

const newChatButton = element<HTMLButtonElement>('clear-memory-btn')
newChatButton.addEventListener('click', () => {
  void bridge.clearMemory?.()?.then(() => {
    newChatButton.textContent = 'Done'
    setTimeout(() => { newChatButton.textContent = 'New chat' }, 2000)
  })
})

/* ----------------------------------------------------------------------- voice */

// Two older switches did the same thing. This one turns both on or off.
const readAloudSwitch = addSwitch('audio-voice-slot', 'Read answers aloud', 'Bloub speaks every answer.', (on) => {
  save({ audio: { ...config.audio, voiceEnabled: on }, chat: { ...config.chat, grants, voiceAlways: on } })
})

const voiceChoice = addChoice('audio-voice-picker-slot', [
  { value: 'Achird', label: 'Friendly', description: 'Achird' },
  { value: 'Kore', label: 'Firm', description: 'Kore' },
  { value: 'Puck', label: 'Cheerful', description: 'Puck' },
  { value: 'Aoede', label: 'Light', description: 'Aoede' },
  { value: 'Sulafat', label: 'Warm', description: 'Sulafat' },
  { value: 'Leda', label: 'Young', description: 'Leda' }
], (voice) => {
  stopPreview()
  saveAudio({ voice })
})

const holdToTalk = createHotkey({
  label: 'Keys to hold while you speak',
  clearable: true,
  onChange: (keys) => void bridge.setAudioPttHotkey?.(keys || null)
})
element('audio-ptt').replaceChildren(holdToTalk.el)

const listenButton = element<HTMLButtonElement>('audio-preview-btn')
const listenResult = element('audio-preview-result')
let preview: { audio: HTMLAudioElement; url: string } | null = null

function stopPreview() {
  if (!preview) return
  preview.audio.pause()
  URL.revokeObjectURL(preview.url)
  preview = null
}

listenButton.addEventListener('click', async () => {
  stopPreview()
  listenButton.disabled = true
  feedback(listenResult, 'One moment…')
  try {
    const res = await bridge.previewAudioVoice?.(voiceChoice.getValue())
    if (!res?.ok || !res.data) throw new Error(res?.error || 'The voice did not load.')
    const bytes = Uint8Array.from(atob(res.data), (c) => c.charCodeAt(0))
    const url = URL.createObjectURL(new Blob([bytes], { type: res.mime || 'audio/wav' }))
    preview = { audio: new Audio(url), url }
    preview.audio.onended = () => {
      stopPreview()
      feedback(listenResult, '')
    }
    feedback(listenResult, 'Playing…')
    await preview.audio.play()
  } catch (error) {
    stopPreview()
    feedback(listenResult, error instanceof Error ? error.message : String(error), 'err')
  } finally {
    listenButton.disabled = false
  }
})

const geminiTestButton = element<HTMLButtonElement>('audio-test-btn')
geminiTestButton.addEventListener('click', () => {
  const result = element('audio-test-result')
  geminiTestButton.disabled = true
  feedback(result, 'Testing…')
  void bridge.testAudioConnection?.()?.then((res) => {
    geminiTestButton.disabled = false
    feedback(result, res.ok ? 'It works.' : res.error || 'It did not work.', res.ok ? 'ok' : 'err')
  })
})

/* -------------------------------------------------------------------- behavior */

const autostartSwitch = addSwitch('autostart-toggle-slot', 'Open when the PC starts',
  'Bloub is there as soon as you sign in.', (autostart) => save({ autostart }))
const eventsSwitch = addSwitch('events-toggle-slot', 'Little moves on its own',
  'Bloub yawns, hops or looks around now and then.', (eventsEnabled) => save({ eventsEnabled }))
const cursorSwitch = addSwitch('global-cursor-slot', 'Eyes follow the mouse',
  'On every screen. When off, only while the mouse is close to Bloub.', (globalCursorTracking) => save({ globalCursorTracking }))

const autopilotDetails = element('autopilot-details')
const autopilotMode = addChoice('autopilot-mode-slot', [
  { value: 'off', label: 'Off', description: 'Bloub only acts when you ask' },
  { value: 'silent', label: 'Without words', description: 'Moves and drawings, no messages' },
  { value: 'visible', label: 'With messages', description: 'May also write to you' }
], (autoPilot) => saveChat({ autoPilot }))
const autopilotInterval = addChoice('autopilot-interval-slot', [
  { value: '30', label: '30 seconds' },
  { value: '60', label: '1 minute' },
  { value: '120', label: '2 minutes' },
  { value: '300', label: '5 minutes' }
], (value) => saveChat({ autoPilotInterval: Number(value) }))
const autopilotChance = addChoice('autopilot-chance-slot', [
  { value: '100', label: 'Every time' },
  { value: '50', label: 'Half of the time' },
  { value: '25', label: 'A quarter of the time' }
], (value) => saveChat({ autoPilotChance: Number(value) }))

const faceSwitch = addSwitch('expr-access-slot', 'Change its face',
  'So it fits what you talk about.', (expressionAccess) => saveChat({ expressionAccess }))
const moveSwitch = addSwitch('anim-access-slot', 'Play animations',
  'Bloub hops, wiggles and reacts.', (animationAccess) => saveChat({ animationAccess }))
const lookSwitch = addSwitch('appear-access-slot', 'Change its look',
  'Shape, color and size, when you ask for it.', (appearanceAccess) => saveChat({ appearanceAccess }))
const drawSwitch = addSwitch('draw-access-slot', 'Draw on the screen',
  'Bloub glides across the screen and draws, for example a heart.', (drawAccess) => saveChat({ drawAccess }))

element('quit-btn').addEventListener('click', () => bridge.quit())

/* ----------------------------------------------------------------- permissions */

const toolsSwitch = addSwitch('chat-tools-toggle-slot', 'Let Bloub use tools',
  'With tools it can open files, look at your screen, run commands and move. Without them it can only write.',
  (toolsEnabled) => saveChat({ toolsEnabled }))

const fileAccess = addChoice('file-access-slot', [
  { value: 'none', label: 'Nothing', description: 'Bloub opens no files' },
  { value: 'read', label: 'Read', description: 'Open and search files' },
  { value: 'readwrite', label: 'Read and change', description: 'Also create and edit files' }
], (value) => saveChat({ fileAccess: value as ChatConfig['fileAccess'] }))

const driveSwitch = addSwitch('drive-toggle-slot', 'The whole C: drive',
  'Every file on this PC, private ones too. Only turn this on if you really need it.',
  (fullDriveAccess) => saveChat({ fullDriveAccess }), { risky: true })
const terminalSwitch = addSwitch('terminal-toggle-slot', 'Run commands',
  'Bloub may use the terminal, up to 30 seconds per command. Commands can change or delete things.',
  (shellEnabled) => saveChat({ shellEnabled }), { risky: true })
const pcControl = addChoice('pc-control-slot', [
  { value: 'never', label: 'Never', description: 'Bloub only looks and explains' },
  { value: 'ask', label: 'Ask every time', description: 'One question before each task' },
  { value: 'allowed', label: 'Always allow', description: 'Still asks before it sends, buys or deletes', risky: true }
], (value) => saveChat({ pcControl: value as ChatConfig['pcControl'] }))
const screensSwitch = addSwitch('screenshot-all-slot', 'See all screens',
  'For a look without mouse and keyboard. When off, Bloub sees only the screen it is on.',
  (screenshotAllDisplays) => save({ screenshotAllDisplays }))

const toolLimit = addNumber('max-tool-calls', 12, (maxToolCallsPerTurn) => saveChat({ maxToolCallsPerTurn }))
const pcLimit = addNumber('max-pc-steps', 40, (maxPcStepsPerTurn) => saveChat({ maxPcStepsPerTurn }))
const drawLimit = addNumber('max-draw-calls', 2, (maxDrawCallsPerTurn) => saveChat({ maxDrawCallsPerTurn }))

element('add-folder-btn').addEventListener('click', () => {
  void bridge.addGrant?.()?.then(showGrants)
})

const grantList = element('grant-list')
const noGrants = document.createElement('p')
noGrants.className = 'list-empty reveal'
noGrants.textContent = 'No folders yet.'
grantList.append(noGrants)
/** The rows on the page, by path. A row stays when its folder does, so nothing jumps. */
const grantRows = new Map<string, { el: HTMLElement; sync(grant: Grant): void }>()

function showGrants(fresh: Grant[]) {
  grants = fresh
  for (const [path, row] of grantRows) {
    if (grants.some((grant) => grant.path === path)) continue
    grantRows.delete(path)
    leave(row.el)
  }
  for (const grant of grants) {
    let row = grantRows.get(grant.path)
    if (!row) {
      row = grantRow(grant)
      grantRows.set(grant.path, row)
      grantList.append(row.el)
    }
    row.sync(grant)
  }
}

function grantRow({ path, isRoot }: Grant) {
  const name = isRoot ? 'The whole C: drive' : path.split(/[\\/]/).filter(Boolean).pop() ?? path
  const el = document.createElement('div')
  el.className = 'grant-chip reveal'
  const copy = document.createElement('div')
  copy.className = 'grant-copy'
  const title = document.createElement('strong')
  title.className = 'grant-name'
  title.textContent = name
  const detail = document.createElement('span')
  detail.className = 'grant-detail'
  detail.textContent = detail.title = path
  copy.append(title, detail)

  const setSecrets = (allow: boolean) => void bridge.setGrantSecrets?.(path, allow)?.then(showGrants)
  const secrets = createSwitch({ label: 'Secret files', onChange: setSecrets, risky: true })
  secrets.el.title = 'Files with passwords and keys, such as .env'
  const removeLabel = isRoot ? 'Turn off access' : 'Remove folder'
  const remove = document.createElement('button')
  remove.type = 'button'
  remove.className = 'icon-btn'
  remove.title = removeLabel
  remove.setAttribute('aria-label', isRoot ? removeLabel : `Remove ${name}`)
  remove.append(uiIcon('trash'))
  const removeGrant = () => void bridge.removeGrant?.(path)?.then(showGrants)
  remove.addEventListener('click', removeGrant)
  const actions = document.createElement('div')
  actions.className = 'grant-actions'
  actions.append(secrets.el, remove)
  el.append(copy, actions)

  let allowed = false
  attachMenu(el, () => [
    { label: allowed ? 'Block secret files' : 'Allow secret files', icon: allowed ? 'close' : 'warn', danger: !allowed, run: () => setSecrets(!allowed) },
    { label: removeLabel, icon: 'trash', danger: true, run: removeGrant }
  ], 'Folder actions')
  return {
    el,
    sync(grant: Grant) {
      allowed = !!grant.allowSecrets
      secrets.setValue(allowed)
    }
  }
}

/* ----------------------------------------------------------------------- pages */

const pages = element('scroll')
const tabs = [...document.querySelectorAll<HTMLButtonElement>('#tabs [data-tab]')]

function showPage(id: string) {
  const tab = tabs.find((candidate) => candidate.dataset.tab === id)
  if (!tab) return
  for (const other of tabs) {
    other.classList.toggle('on', other === tab)
    other.setAttribute('aria-selected', String(other === tab))
    other.tabIndex = other === tab ? 0 : -1
  }
  for (const pane of document.querySelectorAll<HTMLElement>('.pane')) pane.classList.toggle('hidden', pane.id !== `pane-${id}`)
  pages.scrollTo({ top: 0, behavior: 'instant' })
  if (id === 'audio') void recordings.refresh()
}

/** One sentence under the heading, where the name of the page does not say it all. */
const INTROS: Record<string, string> = {
  connections: 'Pick the AI that answers you.',
  access: 'You decide what Bloub may see and do on this PC.',
  recall: 'Bloub can note what you do, so you can ask about it later. The notes stay on this PC. When you ask, the parts that match go to your AI service.'
}

for (const tab of tabs) {
  const id = tab.dataset.tab!
  const intro = document.createElement('div')
  intro.className = 'pane-intro'
  const title = document.createElement('h2')
  title.textContent = tab.querySelector('span')!.textContent
  intro.append(title)
  if (INTROS[id]) {
    const text = document.createElement('p')
    text.textContent = INTROS[id]
    intro.append(text)
  }
  element(`pane-${id}`).prepend(intro)
}

const recordings = setupRecordings(bridge)
const search = setupSettingsSearch(showPage)
const sidebar = setupSettingsSidebar(() => search.clear())

for (const tab of tabs) {
  tab.addEventListener('click', () => {
    search.clear()
    showPage(tab.dataset.tab!)
  })
}
element('tabs').addEventListener('keydown', (e) => {
  const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0
  const at = tabs.indexOf(document.activeElement as HTMLButtonElement)
  if (!step || at < 0) return
  e.preventDefault()
  const next = tabs[(at + step + tabs.length) % tabs.length]!
  next.click()
  next.focus()
})

function startSearch() {
  sidebar.expand()
  search.focus()
}
element('search-toggle').addEventListener('click', startSearch)

document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && !e.altKey && ['k', 'f'].includes(e.key.toLowerCase())) {
    e.preventDefault()
    startSearch()
  }
  // Esc leaves the search first, then the window.
  if (e.key === 'Escape' && !search.clear()) closeWindow()
})

// Links in the texts open in the browser.
document.addEventListener('click', (e) => {
  const url = (e.target as Element).closest<HTMLElement>('[data-open]')?.dataset.open
  if (url) void bridge.openExternal?.(url)
})

function closeWindow() {
  // Leaving a field saves it, also when the window closes with it.
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
  stopPreview()
  element('card').classList.add('closing')
  setTimeout(() => bridge.closeSettings(), 160)
}
element('close').addEventListener('click', closeWindow)
bridge.onOpenTab?.((tab) => {
  search.clear()
  showPage(tab)
})

/* ------------------------------------------------------------------ window size */

const MIN_W = 300
const MIN_H = 360

for (const handle of document.querySelectorAll<HTMLElement>('.rz')) {
  handle.addEventListener('pointerdown', (e) => {
    e.preventDefault()
    const dir = handle.dataset.dir ?? ''
    const start = {
      mx: e.screenX,
      my: e.screenY,
      x: window.screenX,
      y: window.screenY,
      w: window.innerWidth,
      h: window.innerHeight
    }

    const move = (ev: PointerEvent) => {
      const dx = ev.screenX - start.mx
      const dy = ev.screenY - start.my
      let { x, y, w, h } = start
      if (dir.includes('e')) w = start.w + dx
      if (dir.includes('s')) h = start.h + dy
      if (dir.includes('w')) {
        w = start.w - dx
        x = start.x + dx
      }
      if (dir.includes('n')) {
        h = start.h - dy
        y = start.y + dy
      }
      // At the smallest size the opposite edge stays where it is.
      if (w < MIN_W) {
        if (dir.includes('w')) x -= MIN_W - w
        w = MIN_W
      }
      if (h < MIN_H) {
        if (dir.includes('n')) y -= MIN_H - h
        h = MIN_H
      }
      bridge.resizeSettings(Math.round(x), Math.round(y), Math.round(w), Math.round(h))
    }
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  })
}

/* ------------------------------------------------------------------------ sync */

/** Show what is saved. A field someone is typing in stays as it is. */
function sync() {
  const chat = config.chat ?? {}
  const audio = config.audio ?? {}
  const focused = document.activeElement
  syncLook()
  about.showLook(config)

  if (focused !== addressInput) addressInput.value = chat.baseUrl ?? ''
  if (focused !== modelInput) modelInput.value = chat.model ?? ''
  connectionType.setValue(chat.protocol ?? 'openai-completions')

  chatHotkey.setValue(chat.chatHotkey ?? '')
  answerLength.setValue(chat.verbosity ?? 'balanced')
  memorySwitch.setValue(!!chat.memoryEnabled)

  readAloudSwitch.setValue(!!audio.voiceEnabled || !!chat.voiceAlways)
  voiceChoice.setValue(audio.voice ?? 'Achird')
  holdToTalk.setValue(audio.pttHotkey ?? '')

  autostartSwitch.setValue(!!config.autostart)
  eventsSwitch.setValue(config.eventsEnabled)
  cursorSwitch.setValue(config.globalCursorTracking !== false)
  autopilotMode.setValue(chat.autoPilot ?? 'off')
  autopilotInterval.setValue(String(chat.autoPilotInterval ?? 60))
  autopilotChance.setValue(String(chat.autoPilotChance ?? 100))
  autopilotDetails.classList.toggle('hidden', (chat.autoPilot ?? 'off') === 'off')
  faceSwitch.setValue(chat.expressionAccess !== false)
  moveSwitch.setValue(chat.animationAccess !== false)
  lookSwitch.setValue(chat.appearanceAccess !== false)
  drawSwitch.setValue(chat.drawAccess !== false)

  toolsSwitch.setValue(!!chat.toolsEnabled)
  fileAccess.setValue(chat.fileAccess ?? 'read')
  driveSwitch.setValue(!!chat.fullDriveAccess)
  terminalSwitch.setValue(!!chat.shellEnabled)
  screensSwitch.setValue(config.screenshotAllDisplays !== false)
  pcControl.setValue(chat.pcControl ?? 'ask')
  toolLimit.setValue(chat.maxToolCallsPerTurn)
  pcLimit.setValue(chat.maxPcStepsPerTurn)
  drawLimit.setValue(chat.maxDrawCallsPerTurn)
  showGrants(chat.grants ?? [])

  provider.sync()
  recall.sync()
}

const about = setupAbout(bridge)
const recall = setupRecall(bridge, () => config)
let provider: ReturnType<typeof setupProviderSettings>

async function init() {
  config = await bridge.getConfig()
  provider = setupProviderSettings(bridge, () => config, (page) => {
    search.clear()
    showPage(page)
  })
  sync()
  // Changes come back from the app, also the ones made here.
  bridge.onConfigChanged((fresh) => {
    config = fresh
    sync()
  })
  void bridge.getHotkeyStatus?.()?.then(({ activeHotkey }) => showHotkeyState(activeHotkey))
}

void init()
