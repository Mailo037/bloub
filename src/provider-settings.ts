import { createSelect, feedback } from './ui/kit'
import { uiIcon } from './ui/icons'
import { setupOpencodeSettings } from './opencode-settings'
import type { PetBridge, PetConfigShape } from './shared'

export type Provider = 'openai' | 'gemini'
type ChatProvider = Provider | 'custom' | 'opencode'
export const presets = {
  openai: { baseUrl: 'https://api.openai.com/v1', model: 'gpt-6-luna', protocol: 'openai-completions' },
  gemini: { baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-2.5-flash', protocol: 'openai-completions' }
}
const element = (id: string) => document.getElementById(id)!
const input = (id: string) => element(id) as HTMLInputElement
const show = (id: string, visible: boolean) => element(id).classList.toggle('hidden', !visible)
export function chatProvider(config: { chat?: { baseUrl?: string; backend?: string } }): ChatProvider {
  if (config.chat?.backend === 'opencode') return 'opencode'
  try {
    const u = new URL(config.chat?.baseUrl || '')
    if (u.protocol !== 'https:' || u.port || u.username || u.password || u.search || u.hash) return 'custom'
    const p = u.pathname.replace(/\/$/, '')
    if (u.hostname === 'api.openai.com' && p === '/v1') return 'openai'
    if (u.hostname === 'generativelanguage.googleapis.com' && ['/v1', '/v1beta', '/v1/openai', '/v1beta/openai'].includes(p)) return 'gemini'
  } catch { /* Custom or not configured. */ }
  return 'custom'
}

export function setupProviderSettings(bridge: PetBridge, getConfig: () => PetConfigShape, switchTab: (tab: string) => void) {
  const providers = [{ value: 'openai', label: 'OpenAI' }, { value: 'gemini', label: 'Gemini' }]
  const nameOf = (provider: Provider) => (provider === 'openai' ? 'OpenAI' : 'Gemini')
  let voiceProvider: Provider = 'gemini'
  let statusRound = 0
  const keyStates = new Map<string, { input: HTMLInputElement; status: HTMLElement; busy: boolean; dirty: boolean }>()
  function bindKey(name: string, inputId: string, buttonId: string, statusId: string, save: (key: string) => Promise<{ ok: boolean; error?: string }> | undefined) {
    const field = input(inputId)
    const button = element(buttonId) as HTMLButtonElement
    const status = element(statusId)
    const state = { input: field, status, busy: false, dirty: false }
    keyStates.set(name, state)
    field.setAttribute('aria-describedby', statusId)
    field.addEventListener('input', () => { state.dirty = true; status.textContent = field.value ? 'Not saved yet. Click Save.' : ''; if (!field.value) { state.dirty = false; void refreshStatus() } })
    const submit = async () => {
      if (state.busy) return
      const value = field.value.trim()
      if (!value) { status.textContent = 'Paste a key first.'; return }
      state.busy = true
      button.disabled = true
      field.readOnly = true
      status.textContent = 'Saving…'
      try {
        const result = await save(value)
        if (!result?.ok) throw new Error(result?.error || 'Could not save the key. Restart Bloub and try again.')
        field.value = ''
        field.placeholder = 'Saved'
        state.dirty = false
        status.textContent = 'Saved.'
      } catch (error) {
        // Keep the draft and the previous stored key after any failure.
        state.dirty = true
        status.textContent = error instanceof Error ? error.message : 'Could not save the key. Try again.'
      } finally {
        state.busy = false
        button.disabled = false
        field.readOnly = false
        void refreshStatus()
      }
    }
    button.addEventListener('click', () => void submit())
    field.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); void submit() } })
  }
  bindKey('openai', 'openai-apikey', 'openai-key-save', 'openai-key-status', key => bridge.setProviderApiKey?.('openai', key))
  bindKey('gemini', 'audio-apikey', 'gemini-key-save', 'gemini-key-status', key => bridge.setProviderApiKey?.('gemini', key))
  bindKey('custom', 'chat-apikey', 'custom-key-save', 'custom-key-status', key => bridge.setApiKey?.(key))

  async function refreshStatus() {
    const round = ++statusRound
    for (const provider of ['openai', 'gemini', 'custom'] as const) {
      try {
        const result = provider === 'custom' ? await bridge.getApiKeyStatus?.() : await bridge.getProviderKeyStatus?.(provider)
        if (round !== statusRound) return
        const state = keyStates.get(provider)!
        const hasKey = !!result?.hasKey
        if (provider === 'gemini') show('audio-test-btn', hasKey)
        state.input.placeholder = hasKey ? 'Saved' : 'No key yet'
        if (!state.busy && !state.dirty) {
          state.status.textContent = !result ? 'Restart Bloub to see this key.'
            : hasKey ? 'Saved.'
              : provider === 'custom' ? 'Leave it empty if the service needs none.'
                : provider === chatProvider(getConfig()) ? 'No key yet. Bloub needs one to answer you.'
                  : provider === voiceProvider ? 'No key yet. Bloub needs one to talk.' : 'No key yet.'
        }
        if (provider === voiceProvider) {
          element('voice-key-status').textContent = hasKey ? `Your ${nameOf(provider)} key is saved.` : `There is no ${nameOf(provider)} key yet.`
          element('voice-manage-key').textContent = hasKey ? 'Change key' : 'Add key'
        }
      } catch {
        if (round !== statusRound) return
        const state = keyStates.get(provider)!
        if (!state.busy && !state.dirty) state.status.textContent = 'Restart Bloub to see this key.'
      }
    }
  }

  const opencode = setupOpencodeSettings(bridge, getConfig)
  let customFields: { baseUrl: string; model: string; protocol: string } | null = null
  const chatSelect = createSelect({ options: [
    { value: 'opencode', label: 'opencode', description: 'Free models or your subscriptions, without a key' },
    ...providers.map(p => ({ ...p, description: 'With your key' })),
    { value: 'custom', label: 'Other service', description: 'Any service with a web address' }
  ], onChange: async value => {
    const previous = getConfig()
    if (value === 'opencode') {
      // The API provider stays configured, so switching back needs no new setup.
      try { await bridge.updateConfig({ chat: { ...previous.chat, backend: 'opencode' } } as Parameters<PetBridge['updateConfig']>[0]); sync() }
      catch { feedback(element('chat-test-result'), 'Could not save this. Try again.', 'err'); sync() }
      return
    }
    if (chatProvider(previous) === 'custom') customFields = { baseUrl: input('chat-baseurl').value, model: input('chat-model').value, protocol: previous.chat?.protocol || 'openai-completions' }
    const saved = previous.chat?.modelProfiles?.find(p => chatProvider({ chat: p }) === value)
    const fields = saved || (value === 'custom' ? (customFields || { baseUrl: '', model: '', protocol: 'openai-completions' }) : presets[value as Provider])
    // Update visible values immediately so a queued text-field debounce cannot restore the old endpoint.
    input('chat-baseurl').value = fields.baseUrl
    input('chat-model').value = fields.model
    try { await bridge.updateConfig({ chat: { ...previous.chat, ...fields, backend: 'api' } }); sync() }
    catch { feedback(element('chat-test-result'), 'Could not save this. Try again.', 'err'); sync() }
  } })
  element('chat-provider-slot').replaceChildren(chatSelect.el)

  const voiceSelect = createSelect({ options: providers, onChange: async value => {
    const previous = getConfig()
    const audio = { ...previous.audio, liveProvider: value, transcriptionProvider: previous.audio?.transcriptionProvider === 'local' ? 'local' : value, ...(value === 'openai' ? { voiceEnabled: false } : {}) }
    try {
      await bridge.updateConfig({ audio, ...(value === 'openai' ? { chat: { ...previous.chat, voiceAlways: false } } : {}) } as Parameters<PetBridge['updateConfig']>[0])
      sync()
    } catch { element('voice-key-status').textContent = 'Could not save this. Try again.' }
  } })
  element('voice-provider-slot').replaceChildren(voiceSelect.el)
  const transcriptionSelect = createSelect({ options: [{ value: 'cloud', label: 'Voice service', description: 'The one chosen above' }, { value: 'local', label: 'On this PC', description: 'With your own Whisper server' }], onChange: async value => {
    try { await bridge.updateConfig({ audio: { ...getConfig().audio, transcriptionProvider: value === 'local' ? 'local' : voiceProvider } } as Parameters<PetBridge['updateConfig']>[0]); sync() }
    catch { element('transcription-cloud-description').textContent = 'Could not save this. Try again.' }
  } })
  element('transcription-provider-slot').replaceChildren(transcriptionSelect.el)
  input('transcription-local-url').addEventListener('change', async () => {
    const field = input('transcription-local-url')
    try {
      const url = new URL(field.value.trim())
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error()
      field.setCustomValidity('')
      await bridge.updateConfig({ audio: { ...getConfig().audio, whisperUrl: url.href } } as Parameters<PetBridge['updateConfig']>[0])
    } catch { field.setCustomValidity('This is not a full web address. It starts with http://'); field.reportValidity() }
  })
  element('voice-manage-key').addEventListener('click', () => {
    switchTab('connections')
    element('provider-credentials').scrollIntoView({ block: 'center' })
    input(voiceProvider === 'openai' ? 'openai-apikey' : 'audio-apikey').focus()
  })
  const modelDraft = input('chat-model-add')
  const modelStatus = element('chat-models-status')
  async function editModel(action: 'add' | 'remove', id: string) {
    modelStatus.textContent = 'Saving…'
    try {
      const result = await bridge.editChatModels?.(action, id)
      if (!result?.ok) throw new Error(result?.error || 'Could not save this. Restart Bloub and try again.')
      if (action === 'add') modelDraft.value = ''
      modelStatus.textContent = action === 'add' ? 'Added. You can pick it in the chat window.' : 'Removed.'
      renderModels()
    } catch (error) { modelStatus.textContent = error instanceof Error ? error.message : 'Could not save this. Try again.' }
  }
  element('chat-model-add-btn').addEventListener('click', () => void editModel('add', modelDraft.value.trim()))
  modelDraft.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); void editModel('add', modelDraft.value.trim()) } })
  function renderModels() {
    const chat = getConfig().chat
    const profile = chat?.modelProfiles?.find(p => p.baseUrl.replace(/\/$/, '') === (chat.baseUrl || '').replace(/\/$/, '') && p.protocol === chat.protocol)
    const ids = [...new Set([...(profile?.models || []), chat?.model || ''].filter(Boolean))]
    element('chat-saved-models').replaceChildren(...ids.map(id => {
      const row = document.createElement('div'); row.className = 'model-chip'
      const name = document.createElement('span'); name.textContent = id
      row.append(name)
      if (id === chat?.model) {
        const active = document.createElement('small'); active.textContent = 'In use'
        row.append(active)
        return row
      }
      const remove = document.createElement('button'); remove.type = 'button'; remove.className = 'icon-btn'; remove.title = 'Remove'
      remove.setAttribute('aria-label', `Remove ${id}`)
      remove.append(uiIcon('close', 14))
      remove.onclick = () => void editModel('remove', id)
      row.append(remove); return row
    }))
  }
  function sync() {
    renderModels()
    const cfg = getConfig()
    if (!cfg) return
    const chat = chatProvider(cfg)
    voiceProvider = cfg.audio?.liveProvider === 'openai' ? 'openai' : 'gemini'
    chatSelect.setValue(chat)
    show('custom-chat-fields', chat === 'custom')
    show('custom-chat-key-row', chat === 'custom')
    show('chat-model-row', chat !== 'opencode')
    show('chat-saved-models-group', chat !== 'opencode')
    opencode.sync(chat === 'opencode')
    element('chat-credential-hint').textContent = chat === 'opencode' ? 'Checks opencode and the model.'
      : chat === 'custom' ? 'Checks the web address, the key and the model.' : `Checks your ${nameOf(chat)} key and the model.`
    voiceSelect.setValue(voiceProvider)
    const gemini = voiceProvider === 'gemini'
    show('gemini-voice-settings', gemini)
    show('openai-voice-note', !gemini)
    element('live-model-description').textContent = `For live talks and dictation. Live talks use ${gemini ? 'Gemini 3.1 Flash Live' : 'GPT-Live 1'}, without tools.`
    const local = cfg.audio?.transcriptionProvider === 'local'
    transcriptionSelect.setValue(local ? 'local' : 'cloud')
    show('transcription-local-fields', local)
    element('transcription-cloud-description').textContent = local ? 'Turns what you say into text. Your voice stays on this PC.' : `Turns what you say into text. Your voice goes to ${nameOf(voiceProvider)}.`
    if (document.activeElement !== input('transcription-local-url')) input('transcription-local-url').value = cfg.audio?.whisperUrl || 'http://127.0.0.1:8080/inference'
    void refreshStatus()
  }
  return { sync }
}
