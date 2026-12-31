// Turns speech into text: on this PC, or with the service that was chosen in Settings, Voice.
const { createEngine, electronProcess } = require('./engine.cjs')
const { createModelStore } = require('./store.cjs')
const { createDecoder } = require('./decode.cjs')
const { MODELS } = require('./models.cjs')
const { serverAddress } = require('../chat/transcription.cjs')

const KEYED = { groq: 'Groq', openai: 'OpenAI', gemini: 'Gemini' }
const CHOICES = ['local', 'server', ...Object.keys(KEYED)]

/**
 * `audio()` is the part of the settings about voice, `hasKey(service)` tells whether there is one,
 * `online(service, recording)` asks one of the services, `changed()` tells the windows about a model,
 * `choose(settings)` saves a part of `audio()`.
 */
function createSpeech({ dir, ipcMain, utilityProcess, fetch, audio, hasKey, online, changed, choose, log = () => {} }) {
  let telling = null
  const tell = (now) => {
    if (now) { clearTimeout(telling); telling = null; return changed() }
    telling ??= setTimeout(() => { telling = null; changed() }, 250)
  }
  const store = createModelStore({ dir, models: MODELS, fetch, onChange: tell })
  const engine = createEngine({ start: () => electronProcess(utilityProcess) })
  const decode = createDecoder(ipcMain)

  /** The chosen model. While that one is missing, any other that is there. */
  function model() {
    const chosen = store.find(audio().speechModel) ?? MODELS[0]
    return store.installed(chosen.id) ? chosen : MODELS.find(({ id }) => store.installed(id)) ?? chosen
  }

  /** Nothing chosen yet: the voice service or another one that has a key, or else this PC. */
  function service() {
    const { transcriptionProvider: chosen, liveProvider, speechModel } = audio()
    if (CHOICES.includes(chosen)) return chosen
    // The name that old versions had for it
    if (chosen === 'whisper-local') return 'server'
    // Whoever picked a model for this PC, or something Bloub does not know, does not expect the internet.
    if (chosen || speechModel) return 'local'
    return [liveProvider === 'openai' ? 'openai' : 'gemini', 'openai', 'gemini', 'groq'].find(hasKey) ?? 'local'
  }

  /** What is missing before Bloub can listen, in words for the person. Empty when all is well. */
  function problem() {
    const now = service()
    if (now === 'local') {
      if (store.installed(model().id)) return ''
      return store.list().find(({ id }) => id === model().id).downloading
        ? 'The speech model is still downloading. It takes a moment.'
        : 'Bloub needs a speech model first. Download it in Settings → Voice.'
    }
    if (now === 'server') {
      try { serverAddress(audio().whisperUrl) } catch (error) { return error.message }
    }
    return KEYED[now] && !hasKey(now) ? `There is no ${KEYED[now]} key yet. Add one in Settings → AI model.` : ''
  }

  async function onThisPc(sender, recording) {
    try {
      const samples = await decode(sender, recording.audioBuffer)
      return { ok: true, text: await engine.transcribe(plan(model()), samples) }
    } catch (error) {
      log('speech-model', error.cause ?? error)
      return { ok: false, text: '', error: error.message }
    }
  }

  /** What the process needs to know about a model. */
  const plan = ({ id, kind, parts, maxSeconds }) => ({ id, dir: store.folder({ id }), kind, files: parts, maxSeconds })

  return {
    status: () => ({ service: service(), problem: problem(), model: model().id, models: store.list() }),
    /** Someone starts to talk. Says at once if that will not work, and wakes up the model if it will. */
    prepare() {
      const missing = problem()
      if (!missing && service() === 'local') engine.prepare(plan(model())).catch((error) => log('speech-model', error.cause ?? error))
      return { ok: !missing, error: missing }
    },
    async transcribe(sender, recording) {
      const missing = problem()
      if (missing) return { ok: false, text: '', error: missing }
      return service() === 'local' ? onThisPc(sender, recording) : online(service(), recording)
    },
    async download(id) {
      const { detail, ...result } = await store.download(id)
      if (detail) log('speech-download', detail.cause ?? detail)
      // Whoever gets a model wants to use it, unless another service was chosen in the meantime.
      if (result.ok) choose({ speechModel: id, ...(!CHOICES.includes(audio().transcriptionProvider) && { transcriptionProvider: 'local' }) })
      return result
    },
    cancelDownload: (id) => store.cancel(id),
    async remove(id) {
      // Windows does not delete files that are in use.
      await engine.stop(id)
      return store.remove(id)
    },
    stop: () => engine.stop()
  }
}

module.exports = { createSpeech }
