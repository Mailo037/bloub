// Speech to text over the internet, or with a Whisper server of one's own.
// Gemini has its own way (gemini-audio.cjs), models on this PC are in electron/speech.
const SERVICES = {
  openai: { name: 'OpenAI', url: 'https://api.openai.com/v1/audio/transcriptions', model: 'gpt-4o-mini-transcribe' },
  // On the free plan the large model has the same limits as the turbo one, and it hears better.
  groq: { name: 'Groq', url: 'https://api.groq.com/openai/v1/audio/transcriptions', model: 'whisper-large-v3' }
}
const HOME = ['127.0.0.1', 'localhost', '[::1]']

function serverAddress(address = '') {
  const url = URL.parse(address || 'http://127.0.0.1:8080/inference')
  if (!HOME.includes(url?.hostname) || !['http:', 'https:'].includes(url.protocol)) throw new Error('The Whisper address must be on this PC, like http://127.0.0.1:8080/inference. Change it in Settings → Voice.')
  return url
}

/** "in 4 minutes", from the seconds a service asks us to wait. */
function waitingTime(seconds) {
  if (!(seconds > 0)) return 'later'
  if (seconds < 90) return 'in a minute'
  return seconds < 5400 ? `in ${Math.round(seconds / 60)} minutes` : `in ${Math.round(seconds / 3600)} hours`
}

/** What went wrong on the way, in words for the person. */
function trouble(error, service) {
  const name = service?.name ?? 'Whisper'
  if (error?.name === 'TimeoutError') return `${name} took too long. Try again, or record less at once.`
  // Node's words for a connection that did not work, or that broke off in the middle
  if (/^(fetch failed|terminated)$/.test(error?.message)) return service
    ? `Bloub cannot reach ${name}. Check your internet connection.`
    : 'Whisper does not answer. Start your Whisper server and check its address in Settings → Voice.'
  return error?.message || 'Transcription failed.'
}

function refusal(service, response, result) {
  if (service && response.status === 401) return `${service.name} does not accept this key. Check it in Settings → AI model.`
  if (service === SERVICES.groq && response.status === 429) return `The free limit of Groq is used up. Try again ${waitingTime(Number(response.headers?.get('retry-after')))}, or pick “On this PC” in Settings → Voice.`
  if (service && response.status === 413) return `This recording is too long for ${service.name}.`
  return result?.error?.message || result?.error || `Transcription failed (${response.status}).`
}

async function transcribe({ provider = 'openai', apiKey, localUrl, audioBuffer, mime = 'audio/webm' }) {
  const server = provider === 'server'
  const service = Object.hasOwn(SERVICES, provider) ? SERVICES[provider] : null
  try {
    if (!server && !service) throw new Error('Unknown transcription provider.')
    if (service && !apiKey) throw new Error(`There is no ${service.name} key yet. Add one in Settings → AI model.`)
    const url = server ? serverAddress(localUrl) : new URL(service.url)
    const body = new FormData()
    const ext = mime.includes('wav') ? 'wav' : mime.includes('ogg') ? 'ogg' : 'webm'
    body.append('file', new Blob([audioBuffer], { type: mime }), `dictation.${ext}`)
    body.append('response_format', 'json')
    if (service) body.append('model', service.model)
    else body.append('language', 'auto')
    const response = await fetch(url, {
      method: 'POST', body,
      headers: service ? { Authorization: `Bearer ${apiKey}` } : {},
      signal: AbortSignal.timeout(server ? 180000 : 60000)
    })
    const result = await response.json().catch((error) => {
      // A refusal is judged by its number, and an answer that is no JSON has no text.
      if (response.ok && !(error instanceof SyntaxError)) throw error
      return null
    })
    if (!response.ok) throw new Error(refusal(service, response, result))
    if (typeof result?.text !== 'string') throw new Error('The transcription service returned no text.')
    return { ok: true, text: result.text.trim() }
  } catch (error) {
    return { ok: false, text: '', error: trouble(error, service) }
  }
}
module.exports = { transcribe, serverAddress }
