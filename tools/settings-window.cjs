// The built settings page with a stand-in for the app: nothing is saved, no key, no network.
// It is the preload script and the opener in one. Used by the settings tests.
const { app, BrowserWindow, contextBridge } = require('electron')

if (process.type === 'renderer') {
  let config = {
    ballSize: 200, expression: 'neutre', shape: 'cercle', color: 'bleu', eventsEnabled: true,
    chat: { baseUrl: 'https://api.openai.com/v1', model: 'gpt-6-luna', protocol: 'openai-completions', chatHotkey: 'Super+Alt+X', verbosity: 'balanced', fileAccess: 'read', autoPilot: 'silent', grants: [] },
    audio: { liveProvider: 'gemini', pttHotkey: 'Alt+X' },
    recall: { enabled: true, browserLink: 'extension' }
  }
  let recordings = [
    { id: 'a', text: 'Water the plants tomorrow', createdAt: Date.now(), hasAudio: true },
    { id: 'b', text: '', createdAt: Date.now() - 86_400_000, hasAudio: true }
  ]
  const calls = []
  // Speech models: a download goes on for as long as the test lets it
  const megabytes = { parakeet: 671, whisper: 375 }
  const models = Object.entries({ parakeet: ['Parakeet', 'Best choice. German, English and 23 more languages of Europe.'], whisper: ['Whisper', 'About 100 languages, also outside of Europe. Makes more mistakes.'] })
    .map(([id, [name, about]]) => ({ id, name, about, size: megabytes[id] * 1e6, received: 0, installed: false, downloading: false, error: '' }))
  let speechChanged = () => {}
  const downloads = new Map()
  const speechStatus = () => {
    const service = config.audio.transcriptionProvider ?? 'local'
    const used = models.find((m) => m.id === config.audio.speechModel && m.installed) ?? models.find((m) => m.installed) ?? models[0]
    return { service, problem: '', model: used.id, models: models.map((m) => ({ ...m })) }
  }
  const setModel = (id, change) => { Object.assign(models.find((m) => m.id === id), change); speechChanged(speechStatus()) }
  // The app itself uses what it got
  const endDownload = (id, change, result) => {
    if (result.ok) merge({ audio: { ...config.audio, transcriptionProvider: 'local', speechModel: id } })
    setModel(id, { downloading: false, ...change })
    downloads.get(id)?.(result)
    downloads.delete(id)
  }
  contextBridge.exposeInMainWorld('speechTest', { setModel, endDownload })
  let changed = () => {}
  const merge = (partial) => { config = { ...config, ...partial }; setTimeout(() => changed(config), 0) }
  const call = (name, result) => async (...args) => { calls.push([name, ...args]); return typeof result === 'function' ? result(...args) : result }
  contextBridge.exposeInMainWorld('calls', () => calls)
  contextBridge.exposeInMainWorld('bloubPet', {
    getConfig: async () => config,
    onConfigChanged: (cb) => { changed = cb },
    updateConfig: call('updateConfig', merge),
    closeSettings: call('closeSettings'),
    openOnboarding: call('openOnboarding'),
    // "Ctrl+Alt+T" belongs to another app
    setHotkey: call('setHotkey', (keys) => {
      merge({ chat: { ...config.chat, chatHotkey: keys } })
      return { activeHotkey: keys === 'Ctrl+Alt+T' ? 'Ctrl+Alt+B' : keys }
    }),
    getHotkeyStatus: async () => ({ activeHotkey: config.chat.chatHotkey }),
    setAudioPttHotkey: call('setAudioPttHotkey', (keys) => { merge({ audio: { ...config.audio, pttHotkey: keys ?? '' } }); return { activeHotkey: keys } }),
    getProviderKeyStatus: async (provider) => ({ hasKey: provider === 'openai' }),
    getApiKeyStatus: async () => ({ hasKey: false }),
    addGrant: call('addGrant', () => { merge({ chat: { ...config.chat, grants: [{ path: 'C:\\Users\\me\\Notes' }] } }); return config.chat.grants }),
    setGrantSecrets: call('setGrantSecrets', (folder, allowSecrets) => { merge({ chat: { ...config.chat, grants: [{ path: folder, allowSecrets }] } }); return config.chat.grants }),
    removeGrant: call('removeGrant', () => { merge({ chat: { ...config.chat, grants: [] } }); return [] }),
    getSpeechStatus: async () => speechStatus(),
    onSpeechChanged: (cb) => { speechChanged = cb },
    downloadSpeechModel: call('downloadSpeechModel', (id) => new Promise((resolve) => { downloads.set(id, resolve); setModel(id, { downloading: true, error: '' }) })),
    cancelSpeechDownload: call('cancelSpeechDownload', (id) => endDownload(id, {}, { ok: false, stopped: true })),
    removeSpeechModel: call('removeSpeechModel', (id) => { setModel(id, { installed: false, received: 0 }); return true }),
    listDictations: async () => recordings,
    copyDictation: call('copyDictation', true),
    deleteDictation: call('deleteDictation', (id) => { recordings = recordings.filter((entry) => entry.id !== id); return true }),
    recallGetStatus: async () => ({ enabled: config.recall.enabled, shellHooks: [{ file: 'profile.ps1', installed: false }], storage: { bytes: 20480, lines: 12, oldestTs: Date.now() } }),
    recallSetConfig: call('recallSetConfig', (partial) => merge({ recall: { ...config.recall, ...partial } })),
    openExternal: call('openExternal', true)
  })
} else {
  const path = require('node:path')
  module.exports = async function openSettings({ width = 900, height = 900 } = {}) {
    app.setPath('userData', require('node:fs').mkdtempSync(path.join(require('node:os').tmpdir(), 'bloub-settings-')))
    await app.whenReady()
    const win = new BrowserWindow({ width, height, show: true, webPreferences: { preload: __filename, sandbox: false, contextIsolation: true } })
    const errors = []
    win.webContents.on('console-message', (_event, level, message) => { if (level === 3) errors.push(message) })
    const load = () => win.loadFile(path.join(__dirname, '../dist-renderer/settings.html'))
    await load()
    const run = (code) => win.webContents.executeJavaScript(code)
    const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
    await wait(150)
    return {
      win, run, wait, errors, load,
      press: async (keyCode, modifiers = []) => {
        for (const type of ['keyDown', 'keyUp']) win.webContents.sendInputEvent({ type, keyCode, modifiers })
        await wait(30)
      },
      /** Types a search and returns the names of the settings that are left. */
      search: async (text) => run(`(async () => {
        const input = document.getElementById('search-input')
        input.focus(); input.value = ${JSON.stringify(text)}; input.dispatchEvent(new Event('input'))
        const visible = '.pane:not(.hidden) .well:not(.search-hidden) .well-body > :not(.search-hidden, .hidden)'
        return [...document.querySelectorAll(visible)].map(window.nameOf)
      })()`),
      names: () => run(`(window.nameOf = (row) => (row.querySelector('.setting-copy > :is(span, label), .k-switch-label')
        ?? row.closest('.well').querySelector('.well-head')).textContent.trim(), true)`)
    }
  }
}
