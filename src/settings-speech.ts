/** Settings, Voice: who turns speech into text, and the models that do it on this PC. */
import type { KeyService, PetBridge, PetConfigShape, SpeechModel, SpeechService, SpeechStatus } from './shared'
import { attachMenu, openMenu, type MenuItem } from './ui/context-menu'
import { uiIcon } from './ui/icons'
import { confirmDialog, createSelect } from './ui/kit'
import { resize } from './ui/motion'

const SERVICES: Array<{ value: SpeechService; label: string; description: string; about: string }> = [
  { value: 'local', label: 'On this PC', description: 'Free, also without internet', about: 'Turns what you say into text. Your voice stays on this PC.' },
  { value: 'groq', label: 'Groq', description: 'Very fast, free up to a daily limit', about: 'Turns what you say into text. Your voice goes to Groq. It is free up to a daily limit.' },
  { value: 'openai', label: 'OpenAI', description: 'With your key', about: 'Turns what you say into text. Your voice goes to OpenAI.' },
  { value: 'gemini', label: 'Gemini', description: 'With your key', about: 'Turns what you say into text. Your voice goes to Gemini.' },
  { value: 'server', label: 'Your own server', description: 'A Whisper server on this PC', about: 'Turns what you say into text. Your voice stays on this PC.' }
]
const KEYED: Partial<Record<SpeechService, KeyService>> = { groq: 'groq', openai: 'openai', gemini: 'gemini' }

const megabytes = (bytes: number) => (bytes < 995e6 ? `${Math.round(bytes / 1e6)} MB` : `${(bytes / 1e9).toFixed(1)} GB`)

export function setupSpeech(bridge: PetBridge, getConfig: () => PetConfigShape, addKey: (service: KeyService) => void): { sync(): void } {
  const element = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T
  const show = (id: string, visible: boolean) => element(id).classList.toggle('hidden', !visible)
  const saveAudio = (partial: Partial<NonNullable<PetConfigShape['audio']>>) => bridge.updateConfig({ audio: { ...getConfig().audio, ...partial } })
  const list = element('speech-models')
  const rows = new Map<string, ReturnType<typeof createRow>>()
  let status: SpeechStatus | null = null

  const choice = createSelect({
    options: SERVICES,
    onChange: (service) => void saveAudio({ transcriptionProvider: service as SpeechService })
  })
  element('speech-service-slot').replaceChildren(choice.el)
  element('speech-key-btn').addEventListener('click', () => {
    const service = status && KEYED[status.service]
    if (service) addKey(service)
  })

  const address = element<HTMLInputElement>('speech-server-url')
  address.addEventListener('change', async () => {
    const url = URL.parse(address.value.trim())
    const right = url && ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password
    const here = ['127.0.0.1', 'localhost', '[::1]'].includes(url?.hostname ?? '')
    address.setCustomValidity(!right ? 'This is not a full web address. It starts with http://' : !here ? 'The server has to run on this PC. Its address starts with http://127.0.0.1' : '')
    if (address.reportValidity()) await saveAudio({ whisperUrl: url!.href })
  })

  async function remove(model: SpeechModel) {
    const sure = await confirmDialog({
      title: `Delete ${model.name}?`,
      message: `This frees ${megabytes(model.received)}. You can download it again at any time.`,
      okLabel: 'Delete',
      danger: true
    })
    if (sure) await bridge.removeSpeechModel?.(model.id)
  }

  function createRow(first: SpeechModel) {
    let model = first
    const el = document.createElement('div')
    el.className = 'speech-model'
    const copy = document.createElement('div')
    copy.className = 'speech-model-copy'
    const name = document.createElement('span')
    name.className = 'grant-name'
    name.textContent = model.name
    const about = document.createElement('small')
    const state = document.createElement('small')
    // The numbers change all the time. Only what happens is read out.
    const news = document.createElement('span')
    news.className = 'speech-news'
    news.setAttribute('role', 'status')
    copy.append(name, about, state, news)
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'k-action-btn'
    const used = document.createElement('small')
    used.className = 'reveal'
    used.textContent = 'In use'
    const more = document.createElement('button')
    more.type = 'button'
    more.className = 'icon-btn reveal'
    more.title = 'More'
    more.setAttribute('aria-label', `More about ${model.name}`)
    more.setAttribute('aria-haspopup', 'menu')
    more.append(uiIcon('more'))
    const actions = document.createElement('div')
    actions.className = 'grant-actions'
    actions.append(used, button, more)
    const bar = document.createElement('div')
    bar.className = 'update-progress-bar reveal hidden'
    bar.setAttribute('role', 'progressbar')
    bar.setAttribute('aria-label', `Download of ${model.name}`)
    const fill = document.createElement('div')
    fill.className = 'update-progress-fill'
    bar.append(fill)
    el.append(copy, actions, bar)

    const menu = (): MenuItem[] => (model.received && !model.downloading
      ? [{ label: model.installed ? 'Delete' : 'Delete what is here', icon: 'trash', danger: true, run: () => void remove(model) }]
      : [])
    more.addEventListener('click', (e) => { e.stopPropagation(); openMenu(menu(), more, `Actions for ${model.name}`) })
    attachMenu(el, menu, `Actions for ${model.name}`)
    button.addEventListener('click', (e) => {
      // The second click of a double click would stop what the first one started.
      if (e.detail > 1) return
      if (model.downloading) void bridge.cancelSpeechDownload?.(model.id)
      else if (model.installed) void saveAudio({ transcriptionProvider: 'local', speechModel: model.id })
      else void bridge.downloadSpeechModel?.(model.id)
    })
    // So would a key that is held down.
    button.addEventListener('keydown', (e) => { if (e.repeat) e.preventDefault() })

    return {
      el,
      update(fresh: SpeechModel, inUse: boolean) {
        model = fresh
        const started = !model.installed && model.received > 0
        about.textContent = model.about
        state.textContent = model.error || (model.downloading || started
          ? `${megabytes(model.received)} of ${megabytes(model.size)}`
          : model.installed ? '' : `${megabytes(model.size)} to download, once`)
        state.classList.toggle('err', !!model.error)
        button.textContent = model.downloading ? 'Stop' : model.installed ? 'Use' : started ? 'Go on' : 'Download'
        button.setAttribute('aria-label', `${button.textContent} ${model.name}`)
        button.classList.toggle('primary', !model.installed && !model.downloading && !status?.models.some((other) => other.installed || other.downloading) && model.id === status?.models[0]?.id)
        const working = model.installed && inUse
        const focused = document.activeElement === button
        button.classList.toggle('hidden', working)
        used.classList.toggle('hidden', !working)
        more.classList.toggle('hidden', !menu().length)
        if (focused && working) more.focus()
        if (bar.classList.contains('hidden') === model.downloading) resize(el, () => bar.classList.toggle('hidden', !model.downloading))
        const percent = Math.floor(100 * model.received / model.size)
        fill.style.width = `${percent}%`
        bar.setAttribute('aria-valuenow', String(percent))
        const what = model.error || (model.downloading ? `Downloading ${model.name}` : working ? `${model.name} is in use` : '')
        if (news.textContent !== what) news.textContent = what
      }
    }
  }

  async function showKey(service: SpeechService) {
    const wanted = KEYED[service]
    // The key of the voice service is already shown above.
    const voice = getConfig().audio?.liveProvider === 'openai' ? 'openai' : 'gemini'
    show('speech-key-row', !!wanted && wanted !== voice)
    if (!wanted) return
    const { label } = SERVICES.find(({ value }) => value === service)!
    const { hasKey } = await bridge.getProviderKeyStatus?.(wanted) ?? { hasKey: false }
    if (status?.service !== service) return
    element('speech-key-name').textContent = `${label} key`
    element('speech-key-status').textContent = hasKey ? `Your ${label} key is saved.` : service === 'groq' ? 'There is no Groq key yet. Groq gives you one for free.' : `There is no ${label} key yet.`
    element('speech-key-btn').textContent = hasKey ? 'Change key' : 'Add key'
  }

  function render(fresh: SpeechStatus) {
    status = fresh
    choice.setValue(fresh.service)
    element('speech-service-about').textContent = SERVICES.find(({ value }) => value === fresh.service)!.about
    show('speech-local', fresh.service === 'local')
    show('speech-server', fresh.service === 'server')
    for (const model of fresh.models) {
      let row = rows.get(model.id)
      if (!row) {
        rows.set(model.id, row = createRow(model))
        list.append(row.el)
      }
      row.update(model, model.id === fresh.model)
    }
    void showKey(fresh.service)
  }

  bridge.onSpeechChanged?.(render)
  return {
    sync() {
      if (document.activeElement !== address) address.value = getConfig().audio?.whisperUrl || 'http://127.0.0.1:8080/inference'
      void bridge.getSpeechStatus?.()?.then(render)
    }
  }
}
