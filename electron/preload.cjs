const { contextBridge, ipcRenderer } = require('electron')

// The speech model on this PC wants plain samples, 16000 a second, and only a page can read a WebM recording.
ipcRenderer.on('audio:decode', async (_e, id, recording) => {
  let samples = null
  try {
    const audio = await new OfflineAudioContext(1, 1, 16000).decodeAudioData(new Uint8Array(recording).buffer)
    samples = audio.getChannelData(0)
    for (let channel = 1; channel < audio.numberOfChannels; channel++) {
      const other = audio.getChannelData(channel)
      for (let i = 0; i < samples.length; i++) samples[i] += (other[i] - samples[i]) / (channel + 1)
    }
  } catch { /* Not a recording. */ }
  ipcRenderer.send('audio:decoded', id, samples)
})

contextBridge.exposeInMainWorld('bloubPet', {
  // pet window
  moveBy: (dx, dy) => ipcRenderer.send('pet:moveBy', dx, dy),
  dragEnd: () => ipcRenderer.send('pet:dragEnd'),
  setIgnore: (ignore) => ipcRenderer.send('pet:setIgnore', ignore),
  toggleSettings: () => ipcRenderer.send('ui:toggle-settings'),
  // Settings direkt auf einem bestimmten Tab oeffnen (z. B. "about" beim Update-Click)
  openSettingsTab: (tab) => ipcRenderer.send('ui:open-settings-tab', tab),
  // Update-Verfuegbarkeit (Edit-Button wird blau)
  onUpdateAvailable: (cb) => ipcRenderer.on('pet:update-available', (_e, available) => cb(available)),
  closeSettings: () => ipcRenderer.send('ui:close-settings'),
  resizeSettings: (x, y, width, height) =>
    ipcRenderer.send('ui:resize-settings', x, y, width, height),
  // shared
  getConfig: () => ipcRenderer.invoke('config:get'),
  updateConfig: (partial) => ipcRenderer.invoke('config:set', partial),
  onConfigChanged: (cb) => ipcRenderer.on('config:changed', (_e, config) => cb(config)),
  onSettingsVisible: (cb) => ipcRenderer.on('settings:visibility', (_e, visible) => cb(visible)),
  // Vorbestimmter Tab, auf den das Settings-Fenster wechseln soll
  onOpenTab: (cb) => ipcRenderer.on('settings:open-tab', (_e, tab) => cb(tab)),
  onQuitRequested: (cb) => ipcRenderer.on('pet:quit-requested', () => cb()),
  confirmQuit: () => ipcRenderer.send('pet:quit-confirm'),
  quit: () => ipcRenderer.send('pet:quit'),
  // introduction: the card and Bloub on its edge
  openOnboarding: () => ipcRenderer.send('onboarding:open'),
  closeOnboarding: () => ipcRenderer.send('onboarding:close'),
  onboardingStand: (onTheCard) => ipcRenderer.send('onboarding:stand', onTheCard),
  onboardingPlay: (id) => ipcRenderer.send('onboarding:play', id),
  onboardingAside: () => ipcRenderer.send('onboarding:aside'),
  onboardingTried: (what) => ipcRenderer.send('onboarding:tried', what),
  onOnboardingTried: (cb) => ipcRenderer.on('onboarding:tried', (_e, what) => cb(what)),
  getOnboardingPlace: () => ipcRenderer.invoke('onboarding:place'),
  onOnboardingPlace: (cb) => ipcRenderer.on('onboarding:place', (_e, place) => cb(place)),
  // pet: chat summon + drop target
  toggleChat: () => ipcRenderer.send('pet:request-chat-toggle'),
  attachPaths: (paths, opts) => ipcRenderer.invoke('chat:attach', paths, opts),
  attachData: (payload) => ipcRenderer.invoke('chat:attach-data', payload),
  onPlayState: (cb) => ipcRenderer.on('pet:play-state', (_e, id, duration) => cb(id, duration)),
  onAnimationHold: (cb) => ipcRenderer.on('pet:anim-hold', (_e, hold) => cb(hold)),
  onCustomAnim: (cb) => ipcRenderer.on('pet:custom-anim', (_e, spec) => cb(spec)),
  notifyCustomAnimDone: (id) => ipcRenderer.send('pet:custom-anim-done', id),
  // globaler Cursor ueber alle Monitore (Main pollt screen.getCursorScreenPoint)
  onGlobalCursor: (cb) => ipcRenderer.on('pet:global-cursor', (_e, p) => cb(p)),
  onPetShown: (cb) => ipcRenderer.on('pet:shown', (_e, shown) => cb(shown)),
  pathForFile: (file) => {
    const { webUtils } = require('electron')
    return webUtils.getPathForFile(file)
  },
  // chat window & multi-chat
  sendChat: (payload) => ipcRenderer.invoke('chat:send', payload),
  retryChat: (chatId) => ipcRenderer.invoke('chat:retry', { chatId }),
  abortChat: (chatId) => ipcRenderer.send('chat:abort', chatId),
  onChatEvent: (cb) => ipcRenderer.on('chat:event', (_e, ev) => cb(ev)),
  testProvider: (draft) => ipcRenderer.invoke('chat:test-provider', draft),
  clearMemory: () => ipcRenderer.invoke('chat:clear-memory'),
  getApiKeyStatus: () => ipcRenderer.invoke('chat:get-api-key-status'),
  setApiKey: (key) => ipcRenderer.invoke('chat:set-api-key', key),
  setHotkey: (combo) => ipcRenderer.invoke('hotkey:set', combo),
  getHotkeyStatus: () => ipcRenderer.invoke('hotkey:status'),
  setGrantSecrets: (path, allowSecrets) => ipcRenderer.invoke('grants:set-secrets', path, allowSecrets),
  removeGrant: (path) => ipcRenderer.invoke('grants:remove', path),
  addGrant: () => ipcRenderer.invoke('grants:add'),

  // Multi-chat management
  listChats: () => ipcRenderer.invoke('chat:list'),
  getChat: (id) => ipcRenderer.invoke('chat:get', id),
  newChat: (title) => ipcRenderer.invoke('chat:new', title),
  selectChat: (id) => ipcRenderer.invoke('chat:select', id),
  renameChat: (id, title) => ipcRenderer.invoke('chat:rename', id, title),
  archiveChat: (id) => ipcRenderer.invoke('chat:archive', id),
  deleteChat: (id) => ipcRenderer.invoke('chat:delete', id),
  searchChats: (query) => ipcRenderer.invoke('chat:search', query),
  regenerateChatTitle: (id) => ipcRenderer.invoke('chat:regenerate-title', id),
  getActiveChat: () => ipcRenderer.invoke('chat:get-active'),

  // Compact separate chat window controls
  openChatWindow: () => ipcRenderer.send('ui:open-chat-window'),
  chatReady: () => ipcRenderer.send('chat:ready'),
  closeChatWindow: () => ipcRenderer.send('ui:close-chat-window'),
  minimizeChatWindow: () => ipcRenderer.send('ui:minimize-chat-window'),
  maximizeChatWindow: () => ipcRenderer.send('ui:maximize-chat-window'),

  // activity recall
  recallGetStatus: () => ipcRenderer.invoke('recall:get-status'),
  recallSetConfig: (partial) => ipcRenderer.invoke('recall:set-config', partial),
  recallShellInstall: () => ipcRenderer.invoke('recall:shell-install'),
  recallShellRemove: () => ipcRenderer.invoke('recall:shell-remove'),
  recallIndexNow: () => ipcRenderer.invoke('recall:index-now'),
  recallPurge: () => ipcRenderer.invoke('recall:purge'),
  recallTogglePause: () => ipcRenderer.invoke('recall:toggle-pause'),
  recallExtensionFolder: () => ipcRenderer.invoke('recall:extension-folder'),
  setProviderApiKey: (provider, key) => ipcRenderer.invoke('provider:set-api-key', provider, key),
  getProviderKeyStatus: (provider) => ipcRenderer.invoke('provider:key-status', provider),
  // audio / voice
  setAudioApiKey: (key) => ipcRenderer.invoke('audio:set-api-key', key),
  startLiveVoice: (id) => ipcRenderer.invoke('voice:start', id),
  sendLiveAudio: (id, data) => ipcRenderer.send('voice:audio', id, data),
  stopLiveVoice: (id) => ipcRenderer.send('voice:stop', id),
  onLiveVoice: (cb) => { const handler = (_e, event) => cb(event); ipcRenderer.on('voice:event', handler); return () => ipcRenderer.removeListener('voice:event', handler) },
  setTranscriptionApiKey: (key) => ipcRenderer.invoke('audio:set-transcription-key', key),
  getTranscriptionKeyStatus: () => ipcRenderer.invoke('audio:has-transcription-key'),
  getAudioKeyStatus: () => ipcRenderer.invoke('audio:has-key'),
  setAudioPttHotkey: (combo) => ipcRenderer.invoke('audio:set-ptt-hotkey', combo),
  testAudioConnection: () => ipcRenderer.invoke('audio:test'),
  deleteDictation: (id) => ipcRenderer.invoke('audio:delete-dictation', id),
  downloadDictation: (id) => ipcRenderer.invoke('audio:download-dictation', id),
  retryDictation: (id) => ipcRenderer.invoke('audio:retry-dictation', id),
  copyDictation: (id) => ipcRenderer.invoke('audio:copy-dictation', id),
  getOpencodeStatus: (options) => ipcRenderer.invoke('opencode:status', options),
  listChatModels: (options) => ipcRenderer.invoke('chat:models', options),
  editChatModels: (action, id) => ipcRenderer.invoke('chat:edit-models', action, id),
  selectChatModel: (key, level) => ipcRenderer.invoke('chat:select-model', key, level),
  listDictations: () => ipcRenderer.invoke('audio:dictations'),
  transcribeAudio: (payload) => ipcRenderer.invoke('audio:transcribe', payload),
  // speech to text: what it uses, and the models on this PC
  getSpeechStatus: () => ipcRenderer.invoke('speech:status'),
  onSpeechChanged: (cb) => ipcRenderer.on('speech:changed', (_e, status) => cb(status)),
  prepareSpeech: () => ipcRenderer.invoke('speech:prepare'),
  downloadSpeechModel: (id) => ipcRenderer.invoke('speech:download', id),
  cancelSpeechDownload: (id) => ipcRenderer.invoke('speech:cancel', id),
  removeSpeechModel: (id) => ipcRenderer.invoke('speech:remove', id),
  // TTS: Text in base64-Audio umwandeln
  speakText: (text) => ipcRenderer.invoke('audio:speak', text),
  startSpeechStream: (text) => ipcRenderer.invoke('audio:speak-stream', text),
  cancelSpeechStream: (requestId) => ipcRenderer.invoke('audio:cancel-speak', requestId),
  previewAudioVoice: (voice) => ipcRenderer.invoke('audio:preview-voice', voice),
  onSpeechStreamEvent: (cb) => ipcRenderer.on('audio:speak-event', (_e, payload) => cb(payload)),
  // PTT: Main signalisiert Start/Ende der Aufnahme (via before-input-event)
  onPttStart: (cb) => ipcRenderer.on('chat:ptt-start', () => cb()),
  onPttEnd: (cb) => ipcRenderer.on('chat:ptt-end', () => cb()),
  // about & updates
  getAppSpecs: () => ipcRenderer.invoke('app:get-specs'),
  checkForUpdates: () => ipcRenderer.invoke('app:check-updates'),
  installUpdate: (target) => ipcRenderer.invoke('app:install-update', target),
  openExternal: (url) => ipcRenderer.invoke('shell:open-external', url),
  onUpdateProgress: (cb) => ipcRenderer.on('app:update-progress', (_e, progress) => cb(progress)),

  // the bar while Bloub uses the PC
  onControl: (cb) => ipcRenderer.on('control:state', (_e, state) => cb(state)),
  controlReady: () => ipcRenderer.send('control:ready'),
  answerControl: (id, yes) => ipcRenderer.send('control:answer', id, yes),
  showControlFile: (id, index) => ipcRenderer.send('control:show', id, index),
  stopControl: () => ipcRenderer.send('control:stop'),
  hoverControl: (over) => ipcRenderer.send('control:hover', over)
})
