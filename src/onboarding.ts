/** The introduction for new people: say hello, choose a look, an AI and what is allowed, try it out. */
import { COLORS, SHAPES } from '../vendor/bot/skins'
import { friendlyError } from './chat-format'
import { addLooks } from './looks'
import { chatProvider, presets, type Provider } from './provider-settings'
import { SHAPE_LABELS, getBridge, type ChatConfig, type OnboardingTask, type PetConfigShape } from './shared'
import { uiIcon, type IconName } from './ui/icons'
import './ui/keyboard'
import { createSwitch, feedback, keyLabel } from './ui/kit'
import { faded, fold, resize } from './ui/motion'

const bridge = getBridge()
const element = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T
const pick = <T>(list: readonly T[]): T => list[Math.floor(Math.random() * list.length)]!
const play = (move: string) => bridge.onboardingPlay?.(move)

let config: PetConfigShape

const save = (partial: Partial<PetConfigShape>) => bridge.updateConfig(partial)
/** Only what changes: the app keeps the rest of the block. */
const saveChat = (partial: Partial<ChatConfig>) => save({ chat: partial as ChatConfig })

function button(className: string, label: string, click: () => void): HTMLButtonElement {
  const el = document.createElement('button')
  el.type = 'button'
  el.className = className
  el.textContent = label
  el.addEventListener('click', click)
  return el
}

/** A title and a sentence below it. */
function copy(title: string, text: string): HTMLElement {
  const el = document.createElement('span')
  el.className = 'row-copy'
  const strong = document.createElement('strong')
  strong.textContent = title
  const small = document.createElement('small')
  small.textContent = text
  el.append(strong, small)
  return el
}

function tick(): HTMLElement {
  const el = document.createElement('span')
  el.className = 'tick'
  el.append(uiIcon('check', 14))
  return el
}

/* ---------------------------------------------------------------- the steps */

const STEPS = ['hello', 'look', 'ai', 'allow', 'try'] as const
type Step = (typeof STEPS)[number]

const steps = element('steps')
const next = element<HTMLButtonElement>('next')
const back = element<HTMLButtonElement>('back')
const dots = element('dots')
const sections = STEPS.map((id) => steps.querySelector<HTMLElement>(`[data-step="${id}"]`)!)
let step: Step = 'hello'

back.append(uiIcon('chevron-left', 18))
dots.append(...STEPS.map(() => document.createElement('i')))
for (const icon of steps.querySelectorAll<HTMLElement>('[data-icon]')) icon.append(uiIcon(icon.dataset.icon as IconName, 18))
for (const section of sections) [...section.children].forEach((child, line) => (child as HTMLElement).style.setProperty('--line', String(line)))

/** What Bloub does when a step begins. */
const ENTER: Record<Step, () => void> = {
  hello: () => play('wave'),
  look: () => play('spin'),
  ai: () => play('lookaround'),
  allow: () => play('nod'),
  try: () => {}
}

function go(to: Step) {
  const from = STEPS.indexOf(step)
  const at = STEPS.indexOf(to)
  steps.style.setProperty('--way', at < from ? '-1' : '1')
  step = to
  sections.forEach((section, i) => {
    section.classList.toggle('hidden', i !== at)
    section.inert = i !== at
  })
  ;[...dots.children].forEach((dot, i) => {
    dot.classList.toggle('now', i === at)
    dot.classList.toggle('past', i < at)
  })
  dots.setAttribute('aria-label', `Step ${at + 1} of ${STEPS.length}`)
  back.classList.toggle('away', at === 0)
  back.inert = at === 0
  element('skip').classList.toggle('hidden', to === 'try')
  sections[at]!.scrollTop = 0
  sections[at]!.querySelector('h1')!.focus({ preventScroll: true })
  showNext()
  // For the last step he leaves the card, on the way back he jumps up again.
  if ((to === 'try') !== (STEPS[from] === 'try')) bridge.onboardingStand?.(to !== 'try')
  if (to !== STEPS[from]) ENTER[to]()
}

function showNext() {
  const connect = step === 'ai' && draft()
  const later = step === 'ai' && !connect && !connected
  next.classList.toggle('primary', !later)
  next.disabled = busy && step === 'ai'
  next.textContent =
    step === 'hello' ? "Let's go"
    : step === 'try' ? 'Done'
    : connect ? 'Connect'
    : later ? 'Later'
    : 'Next'
}

function forward() {
  if (step === 'try') return close()
  if (step === 'ai' && draft()) return void connectKey(chosen as Provider)
  go(STEPS[STEPS.indexOf(step) + 1]!)
}

function close() {
  play(step === 'try' ? 'celebrate' : 'wave')
  const card = element('card')
  card.inert = true
  card.classList.add('closing')
  void faded(card).then(() => bridge.closeOnboarding?.())
}

next.addEventListener('click', forward)
back.addEventListener('click', () => go(STEPS[STEPS.indexOf(step) - 1]!))
element('skip').addEventListener('click', close)
document.addEventListener('keydown', (e) => {
  if (e.repeat) return
  if (e.key === 'Enter' && !(e.target as Element).closest('button, input, [role="switch"]')) forward()
  if (e.key === 'Escape' && step !== 'hello') go(STEPS[STEPS.indexOf(step) - 1]!)
})

/* --------------------------------------------------------------------- look */

const showColor = addLooks(element('colors'), 'color', (look) => void save(look))
const showShape = addLooks(element('shapes'), 'shape', (look) => void save(look))
for (const pill of element('shapes').querySelectorAll('button')) pill.title = SHAPE_LABELS[pill.dataset.id!] ?? ''

element('surprise').addEventListener('click', () => {
  void save({
    color: pick(COLORS.filter(({ id }) => id !== config.color)).id,
    shape: pick(SHAPES.filter(({ id }) => id !== config.shape)).id
  })
  play(pick(['bounce', 'spin', 'laugh']))
})

/* ----------------------------------------------------------------------- ai */

type ServiceId = Provider | 'opencode' | 'other'
interface Service {
  el: HTMLElement
  head: HTMLButtonElement
  more: HTMLElement
  result: HTMLElement
  key?: HTMLInputElement
  /** The app has a key for it already. */
  saved?: boolean
  /** This key did not work. */
  refused?: string
}

const services = new Map<ServiceId, Service>()
/** The row that is open, and the one that answers. */
let chosen: ServiceId | '' = ''
let connected: ServiceId | '' = ''
let busy = false
/** Counts up whenever `connected` is asked for or set, so that an older answer can be told apart. */
let connectionTurn = 0

/** A key is waiting to be connected: a new one, or the saved one of another service. */
function draft(): boolean {
  if (!chosen) return false
  const { key, saved, refused } = services.get(chosen)!
  const typed = key?.value.trim() ?? ''
  if (typed === refused) return false
  return !!typed || (!!saved && chosen !== connected)
}

function addService(id: ServiceId, title: string, text: string, fill: (service: Service) => Array<Node>) {
  const el = document.createElement('div')
  el.className = 'service'
  el.dataset.id = id
  const head = button('service-head', '', () => choose(id))
  head.setAttribute('aria-expanded', 'false')
  head.append(tick(), copy(title, text))
  const more = document.createElement('div')
  more.className = 'service-more reveal hidden'
  const result = document.createElement('p')
  result.className = 'test-feedback'
  result.setAttribute('role', 'status')
  const service: Service = { el, head, more, result }
  more.append(...fill(service), result)
  el.append(head, more)
  services.set(id, service)
  element('services').append(el)
}

function keyGuide(service: Service, provider: Provider, site: string, url: string, note?: string): Array<Node> {
  const guide = document.createElement('ol')
  guide.className = 'guide'
  const line = (...parts: Array<string | Node>) => {
    const li = document.createElement('li')
    li.append(...parts)
    guide.append(li)
  }
  line('Open ', button('k-link-btn', site, () => {
    bridge.onboardingAside?.()
    void bridge.openExternal?.(url)
  }), ' and sign in.')
  line('Create an API key, copy it and paste it here:')
  const key = service.key = document.createElement('input')
  key.type = 'password'
  key.autocomplete = 'off'
  key.spellcheck = false
  key.placeholder = 'Your key'
  key.setAttribute('aria-label', `Key from ${site}`)
  key.addEventListener('input', () => {
    say(service, '')
    showNext()
  })
  // A key comes in one piece, so it replaces what was there.
  key.addEventListener('paste', (e) => {
    e.preventDefault()
    if (busy) return
    key.value = e.clipboardData?.getData('text').trim() ?? ''
    void connectKey(provider)
  })
  key.addEventListener('keydown', (e) => { if (e.key === 'Enter') void connectKey(provider) })
  if (!note) return [guide, key]
  const hint = document.createElement('p')
  hint.className = 'hint'
  hint.textContent = note
  return [guide, key, hint]
}

if (bridge.getOpencodeStatus) {
  addService('opencode', 'opencode on this PC', 'Free models or your own subscriptions, without a key.', () => {
    const hint = document.createElement('p')
    hint.className = 'hint'
    hint.textContent = 'Free models have a limit, and some of them learn from what you write.'
    const actions = document.createElement('div')
    actions.className = 'actions hidden'
    actions.id = 'opencode-install'
    actions.append(button('k-btn', 'Get opencode', () => {
      bridge.onboardingAside?.()
      void bridge.openExternal?.('https://opencode.ai/docs')
    }))
    return [hint, actions]
  })
}
addService('gemini', 'Google Gemini', 'Free to start with, you need a Google account.', (service) =>
  keyGuide(service, 'gemini', 'Google AI Studio', 'https://aistudio.google.com/app/apikey'))
addService('openai', 'OpenAI', 'The AI behind ChatGPT. Every answer costs a little.', (service) =>
  keyGuide(service, 'openai', 'the OpenAI website', 'https://platform.openai.com/api-keys', 'A ChatGPT subscription does not include this.'))
addService('other', 'Something else', 'Another service, or an AI that runs on this PC.', () =>
  [button('k-btn', 'Enter it in the settings', () => bridge.openSettingsTab?.('connections'))])

function choose(id: ServiceId | '') {
  if (busy) return
  chosen = id === chosen ? '' : id
  for (const [name, { el, head, more }] of services) {
    const open = name === chosen
    el.classList.toggle('on', open)
    head.setAttribute('aria-expanded', String(open))
    if (open !== (more.dataset.open === 'true')) fold(el, more, open)
  }
  showNext()
  if (!chosen) return
  const { el, key } = services.get(chosen)!
  key?.focus({ preventScroll: true })
  comeIntoView(el)
  if (id === 'opencode' && connected !== 'opencode') void connectOpencode()
}

/** On a small screen an open row may reach below the card. */
function comeIntoView(el: HTMLElement) {
  void faded(el).then(() => el.scrollIntoView({ block: 'nearest', behavior: 'smooth' }))
}

/** The line below a service. The card makes room for it. */
function say({ el, result }: Service, text: string, kind?: 'ok' | 'err') {
  resize(el, () => feedback(result, text, kind))
  if (text) comeIntoView(el)
}

/** While a service is being tried, the others wait and look like it. */
function setBusy(on: boolean) {
  busy = on
  element('services').classList.toggle('busy', on)
  for (const { head } of services.values()) head.setAttribute('aria-disabled', String(on))
}

/** One attempt at a time. Bloub thinks meanwhile and then shows how it went. */
async function attempt(id: ServiceId, waiting: string, work: () => Promise<string>) {
  if (busy) return
  const service = services.get(id)!
  setBusy(true)
  showNext()
  say(service, waiting)
  play('thinking')
  try {
    say(service, await work(), 'ok')
    connected = id
    connectionTurn++
    play('celebrate')
  } catch (error) {
    say(service, error instanceof Error ? error.message : String(error), 'err')
    service.result.append(' ', button('k-link-btn', 'Try again', () => void attempt(id, waiting, work)))
    play('ohno')
  } finally {
    setBusy(false)
    showConnection()
  }
}

/** The model of this service that someone has used before, or else our choice. */
function modelOf(provider: Provider) {
  const used = [config.chat, ...(config.chat?.modelProfiles ?? [])]
  const { baseUrl, model, protocol } = used.find((chat) => chat?.model && chatProvider({ chat: { baseUrl: chat.baseUrl } }) === provider) ?? presets[provider]
  return { baseUrl, model, protocol }
}

/** First the key has to work, then it is saved. So what worked before keeps working. */
function connectKey(provider: Provider) {
  const service = services.get(provider)!
  if (!service.key!.value.trim() && !service.saved) return say(service, 'Paste a key first.')
  return attempt(provider, 'Trying it out…', async () => {
    const field = service.key!
    const key = service.refused = field.value.trim()
    field.readOnly = true
    try {
      const test = await bridge.testProvider?.({ provider, key })
      if (!test?.ok) throw new Error(`${friendlyError(test?.error).title}.`)
      const stored = !key || await bridge.setProviderApiKey?.(provider, key)
      if (stored !== true && !stored?.ok) throw new Error(stored?.error || 'Could not save the key. Try again.')
      await saveChat({ ...modelOf(provider), backend: 'api' })
      service.saved = true
      service.refused = undefined
      field.value = ''
      field.placeholder = 'Saved'
      await useForVoice(provider)
      return 'It works.'
    } finally {
      field.readOnly = false
      if (document.activeElement === field) field.select()
    }
  })
}

/** Talking needs a key as well. If there is none for the service that does it now, take the new one. */
async function useForVoice(provider: Provider) {
  const current = config.audio?.liveProvider === 'openai' ? 'openai' : 'gemini'
  if (current === provider || (await bridge.getProviderKeyStatus?.(current))?.hasKey) return
  await save({
    audio: {
      ...config.audio!,
      liveProvider: provider,
      ...(config.audio?.transcriptionProvider === current && { transcriptionProvider: provider })
    }
  })
}

function connectOpencode() {
  const install = element('opencode-install')
  return attempt('opencode', 'Looking for opencode…', async () => {
    const status = await bridge.getOpencodeStatus!({ start: true, refresh: true })
    install.classList.toggle('hidden', status.installed)
    if (!status.installed) throw new Error('opencode is not on this PC yet. It is a free app.')
    if (status.error) throw new Error(status.error)
    // A model chosen earlier may be gone by now.
    const chosen = status.models.find(({ id }) => id === config.chat?.opencodeModel)
    await saveChat({ backend: 'opencode', ...(!chosen && { opencodeModel: '', opencodeEffort: '' }) })
    const model = (chosen ?? status.models.find(({ id }) => id === status.automatic))?.name
    return model ? `Found it. I use ${model}.` : 'Found it.'
  })
}

/** Which service answers right now, or nothing if there is no key for it. */
async function findConnection(): Promise<ServiceId | ''> {
  if (config.chat?.backend === 'opencode') return (await bridge.getOpencodeStatus?.())?.installed ? 'opencode' : ''
  if (!config.chat?.model || !config.chat.baseUrl) return ''
  const current = chatProvider(config)
  // Whether another service needs a key is something only the person knows.
  if (current === 'custom') return 'other'
  return (await bridge.getApiKeyStatus?.())?.hasKey ? current : ''
}

function showConnection() {
  for (const [name, { el, result }] of services) {
    const done = name === connected
    if (done === el.classList.contains('done')) continue
    resize(el, () => {
      // An old error or "It works." must not stay when it is no longer true.
      if (done === result.classList.contains('err')) feedback(result, '')
      el.classList.toggle('done', done)
    })
  }
  showNext()
  showTasks()
}

/* --------------------------------------------------------------- permissions */

function addSwitch(slot: string, label: string, description: string, change: (on: boolean) => void) {
  const control = createSwitch({ label, description, onChange: (on) => {
    change(on)
    play(on ? 'nod' : 'shake')
  } })
  element(slot).append(control.el)
  return control
}

const toolsSwitch = addSwitch('tools-switch', 'Let me use tools',
  'I can open files and look at your screen, and with your OK I use the mouse and keyboard. Without tools I can only write.', (toolsEnabled) => void saveChat({ toolsEnabled }))
const memorySwitch = addSwitch('memory-switch', 'Let me remember things',
  'Your name, what you like, your projects. Saved on this PC.', (memoryEnabled) => void saveChat({ memoryEnabled }))
const autostartSwitch = addSwitch('autostart-switch', 'Open when the PC starts',
  'I am there as soon as you sign in.', (autostart) => void save({ autostart }))

element('add-folder').addEventListener('click', () => void bridge.addGrant?.())

function showPermissions() {
  toolsSwitch.setValue(!!config.chat?.toolsEnabled)
  memorySwitch.setValue(!!config.chat?.memoryEnabled)
  autostartSwitch.setValue(!!config.autostart)
  const names = (config.chat?.grants ?? []).map(({ path, isRoot }) => isRoot ? 'The whole C: drive' : path.split(/[\\/]/).filter(Boolean).pop() ?? path)
  const line = element('folder-names')
  line.textContent = names.join(', ') || 'I only open files in folders you add.'
  line.title = names.join(', ')
}

/* ---------------------------------------------------------------- try it out */

const TASKS: Record<OnboardingTask, [title: string, text: string]> = {
  chat: ['Write to me', 'Use the bar below me. Enter sends it.'],
  move: ['Move me', 'Hold me with the mouse and pull.'],
  menu: ['Open my menu', 'Click me with the right mouse button.']
}
const tasks = new Map(Object.entries(TASKS).map(([id, [title, text]]) => {
  const el = document.createElement('div')
  el.className = 'row task'
  el.append(tick(), copy(title, text))
  return [id as OnboardingTask, el]
}))
const chooseAi = button('k-btn', 'Choose one', () => go('ai'))
tasks.get('chat')!.append(chooseAi)
element('tasks').append(...tasks.values())

const isDone = (id: OnboardingTask) => tasks.get(id)!.classList.contains('done')

function showTasks() {
  const chat = tasks.get('chat')!
  const ready = !!connected || isDone('chat')
  chooseAi.classList.toggle('hidden', ready)
  chat.querySelector('small')!.textContent = ready ? TASKS.chat[1] : 'I need an AI for that first.'
  element('try-lead').textContent = [...tasks.keys()].every(isDone) ? "That's all you need to know." : 'Now it is your turn.'
}

bridge.onOnboardingTried?.((id) => {
  const task = tasks.get(id)
  if (!task || isDone(id)) return
  // Without an AI a message only gets an error back.
  if (id === 'chat' && !connected) return
  task.classList.add('done')
  showTasks()
  if (step !== 'try' || id === 'chat') return
  play([...tasks.keys()].every(isDone) ? 'celebrate' : 'nod')
})

/** The shortcuts that work right now. Talking needs a key or a speech model. */
async function showShortcuts() {
  const [open, speech] = await Promise.all([bridge.getHotkeyStatus?.(), bridge.getSpeechStatus?.()])
  const rows: Array<[string, string]> = []
  if (open?.activeHotkey) rows.push([open.activeHotkey, 'opens the chat from anywhere'])
  if (speech && !speech.problem && config.audio?.pttHotkey) rows.push([config.audio.pttHotkey, 'hold it to talk to me'])
  element('shortcuts').replaceChildren(...rows.flatMap(([keys, what]) => {
    const dt = document.createElement('dt')
    dt.textContent = keyLabel(keys)
    const dd = document.createElement('dd')
    dd.textContent = what
    return [dt, dd]
  }))
}

/* -------------------------------------------------------------------- start */

function sync(fresh: PetConfigShape) {
  config = fresh
  showColor(config)
  showShape(config)
  showPermissions()
  void showShortcuts()
  void refresh()
}

async function refresh() {
  const turn = ++connectionTurn
  for (const provider of ['gemini', 'openai'] as const) {
    const service = services.get(provider)!
    service.saved = !!(await bridge.getProviderKeyStatus?.(provider))?.hasKey
    if (service.saved) service.key!.placeholder = 'Saved'
  }
  const found = await findConnection()
  // Something newer is known by now: this answer is from before, and would take "It works." away again.
  if (busy || turn !== connectionTurn) return
  connected = found
  showConnection()
}

async function init() {
  sync(await bridge.getConfig())
  go('hello')
  await refresh()
  if (connected) {
    choose(connected)
    feedback(services.get(connected)!.result, 'This is what I use now.')
  }
  bridge.onConfigChanged(sync)
}

void init()
