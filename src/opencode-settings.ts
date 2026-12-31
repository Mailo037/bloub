import { createSelect, feedback } from './ui/kit'
import type { SelectHandle } from './ui/kit'
import { EFFORT_LABELS } from './shared'
import type { OpencodeStatus, PetBridge, PetConfigShape } from './shared'

const element = (id: string) => document.getElementById(id)!
const show = (id: string, visible: boolean) => element(id).classList.toggle('hidden', !visible)

/** Local opencode on the page "AI model": status, model, effort and path. */
export function setupOpencodeSettings(bridge: PetBridge, getConfig: () => PetConfigShape) {
  const path = element('opencode-path') as HTMLInputElement
  const refresh = element('opencode-refresh') as HTMLButtonElement
  const statusText = element('opencode-status')
  let status: OpencodeStatus | null = null
  let active = false
  let round = 0
  let loadedFor = ''
  /** Skip rebuilding an unchanged select: that would close an open menu. */
  let modelKey = ''
  let effortKey = ''
  let modelSelect: SelectHandle | undefined
  let effortSelect: SelectHandle | undefined

  async function save(fields: { opencodeModel?: string; opencodeEffort?: string; opencodePath?: string }) {
    try {
      await bridge.updateConfig({ chat: { ...getConfig().chat, ...fields } } as Parameters<PetBridge['updateConfig']>[0])
    } catch {
      statusText.textContent = 'Could not save this. Try again.'
    }
  }

  function renderModels() {
    const chat = getConfig().chat
    const selected = chat?.opencodeModel || ''
    const models = status?.models || []
    const automatic = models.find((m) => m.id === status?.automatic)
    element('opencode-model-hint').textContent =
      `${automatic ? `Automatic uses ${automatic.name}. ` : ''}Free models have a limit, and some services keep your messages or learn from them.`
    const options = [
      { value: '', label: 'Automatic', description: automatic ? `Uses ${automatic.name}` : 'Muse Ember (free) if available' },
      ...[...models]
        .sort((a, b) => Number(b.free) - Number(a.free) || a.providerName.localeCompare(b.providerName) || a.name.localeCompare(b.name))
        .map((m) => ({ value: m.id, label: m.name, description: m.free ? 'Free, no login needed' : m.providerName }))
    ]
    if (selected && !models.some((m) => m.id === selected)) {
      options.push({ value: selected, label: selected, description: status?.models.length ? 'Not offered by opencode right now' : 'Selected' })
    }
    const key = JSON.stringify(options)
    if (!modelSelect || key !== modelKey) {
      modelKey = key
      modelSelect = createSelect({ options, value: selected, onChange: (value) => {
        feedback(element('chat-test-result'), '')
        void save({ opencodeModel: value, opencodeEffort: '' })
      } })
      element('opencode-model-slot').replaceChildren(modelSelect.el)
    } else modelSelect.setValue(selected)
  }

  function renderEffort() {
    const levels = status?.levels || []
    const wanted = getConfig().chat?.opencodeEffort || ''
    const selected = levels.includes(wanted) ? wanted : 'default'
    show('opencode-effort-row', active && levels.some((level) => level !== 'default'))
    const options = [...new Set(['default', ...levels])].map((level) => ({ value: level, label: EFFORT_LABELS[level] || level }))
    const key = JSON.stringify(options)
    if (!effortSelect || key !== effortKey) {
      effortKey = key
      effortSelect = createSelect({ options, value: selected, onChange: (value) => void save({ opencodeEffort: value === 'default' ? '' : value }) })
      element('opencode-effort-slot').replaceChildren(effortSelect.el)
    } else effortSelect.setValue(selected)
  }

  function render(loading = false) {
    show('opencode-status-row', active)
    show('opencode-path-row', active)
    show('opencode-login-row', active && status?.installed !== false)
    show('opencode-setup', active && !loading && status?.installed === false)
    show('opencode-model-row', active && status?.installed !== false)
    if (loading) statusText.textContent = 'Starting opencode …'
    else if (!status) statusText.textContent = 'Restart Bloub to use opencode.'
    else if (!status.installed) statusText.textContent = status.error || 'opencode is not on this PC yet.'
    else if (status.error) statusText.textContent = status.error
    else statusText.textContent = `Ready · version ${status.version || 'unknown'} · ${status.models.length} models`
    statusText.title = status?.path || ''
    renderModels()
    renderEffort()
  }

  async function load(refreshNow = false) {
    const current = ++round
    refresh.disabled = true
    render(true)
    let next: OpencodeStatus | null = null
    try {
      next = await bridge.getOpencodeStatus?.({ start: true, refresh: refreshNow }) ?? null
    } catch {
      /* shown as unavailable */
    }
    if (current !== round) return
    status = next
    refresh.disabled = false
    render()
  }

  refresh.addEventListener('click', () => void load(true))
  element('opencode-website').addEventListener('click', () => void bridge.openExternal?.('https://opencode.ai/docs'))
  path.addEventListener('change', () => void save({ opencodePath: path.value.trim() }))

  return {
    /** Call on every config change; asks opencode only when something relevant changed. */
    sync(isActive: boolean) {
      active = isActive
      if (!active) { loadedFor = ''; round++; render(); return }
      const chat = getConfig().chat
      if (document.activeElement !== path) path.value = chat?.opencodePath || ''
      const wanted = JSON.stringify([chat?.opencodePath || '', chat?.opencodeModel || ''])
      if (wanted === loadedFor) render(refresh.disabled)
      else { loadedFor = wanted; void load() }
    }
  }
}
