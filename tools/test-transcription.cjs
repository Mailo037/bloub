const assert = require('node:assert/strict')
const { transcribe } = require('../electron/chat/transcription.cjs')

async function main() {
  const originalFetch = global.fetch
  const requests = []
  global.fetch = async (url, init) => {
    requests.push({ url: String(url), ...init })
    return { ok: true, json: async () => ({ text: ' Guten Tag. ' }) }
  }
  try {
    const audio = { audioBuffer: Buffer.from('test audio'), mime: 'audio/webm' }
    assert.equal((await transcribe(audio)).ok, false)
    assert.equal((await transcribe(audio)).error, 'There is no OpenAI key yet. Add one in Settings → AI model.')
    assert.equal((await transcribe({ ...audio, provider: 'unknown' })).error, 'Unknown transcription provider.')
    assert.equal(requests.length, 0)
    assert.deepEqual(await transcribe({ ...audio, apiKey: 'test-key' }), { ok: true, text: 'Guten Tag.' })
    assert.equal(requests[0].url, 'https://api.openai.com/v1/audio/transcriptions')
    assert.equal(requests[0].body.get('model'), 'gpt-4o-mini-transcribe')
    assert.equal(requests[0].headers.Authorization, 'Bearer test-key')
    assert.equal(await requests[0].body.get('file').text(), 'test audio')
    assert.equal((await transcribe({ ...audio, provider: 'server', apiKey: 'must-not-leak' })).ok, true)
    assert.equal(requests[1].url, 'http://127.0.0.1:8080/inference')
    assert.deepEqual(requests[1].headers, {})
    assert.equal(requests[1].body.get('language'), 'auto')
    assert.equal(requests[1].body.get('model'), null)
    assert.match((await transcribe({ ...audio, provider: 'server', localUrl: 'https://example.com/inference' })).error, /must be on this PC/)
    assert.equal(requests.length, 2)
    // Groq
    assert.equal((await transcribe({ ...audio, provider: 'groq' })).error, 'There is no Groq key yet. Add one in Settings → AI model.')
    assert.deepEqual(await transcribe({ ...audio, provider: 'groq', apiKey: 'groq-key' }), { ok: true, text: 'Guten Tag.' })
    const groq = requests.pop()
    assert.equal(groq.url, 'https://api.groq.com/openai/v1/audio/transcriptions')
    assert.equal(groq.body.get('model'), 'whisper-large-v3')
    assert.equal(groq.body.get('file').name, 'dictation.webm')
    assert.equal(groq.headers.Authorization, 'Bearer groq-key')
    // What went wrong, in words for a person
    const answer = (status, message, headers = {}) => { global.fetch = async () => ({ ok: false, status, headers: new Headers(headers), json: async () => ({ error: { message } }) }) }
    answer(401, 'Invalid API Key')
    assert.equal((await transcribe({ ...audio, apiKey: 'invalid' })).error, 'OpenAI does not accept this key. Check it in Settings → AI model.')
    assert.equal((await transcribe({ ...audio, provider: 'groq', apiKey: 'invalid' })).error, 'Groq does not accept this key. Check it in Settings → AI model.')
    for (const [seconds, words] of [['12', 'in a minute'], ['240', 'in 4 minutes'], ['7600', 'in 2 hours'], [undefined, 'later']]) {
      answer(429, 'Rate limit reached for model', seconds ? { 'retry-after': seconds } : {})
      assert.equal((await transcribe({ ...audio, provider: 'groq', apiKey: 'k' })).error, `The free limit of Groq is used up. Try again ${words}, or pick “On this PC” in Settings → Voice.`)
    }
    answer(413, 'Request Entity Too Large')
    assert.equal((await transcribe({ ...audio, provider: 'groq', apiKey: 'k' })).error, 'This recording is too long for Groq.')
    answer(400, 'Audio file is too short.')
    assert.equal((await transcribe({ ...audio, provider: 'groq', apiKey: 'k' })).error, 'Audio file is too short.')
    global.fetch = async () => ({ ok: false, status: 502, json: async () => { throw new SyntaxError('Unexpected token <') } })
    assert.equal((await transcribe({ ...audio, provider: 'groq', apiKey: 'k' })).error, 'Transcription failed (502).')
    global.fetch = async () => { throw new TypeError('fetch failed') }
    assert.match((await transcribe({ ...audio, provider: 'server' })).error, /Whisper does not answer/)
    assert.match((await transcribe({ ...audio, provider: 'groq', apiKey: 'k' })).error, /cannot reach Groq/)
    global.fetch = async () => ({ ok: true, status: 200, json: async () => { throw new TypeError('terminated') } })
    assert.match((await transcribe({ ...audio, provider: 'groq', apiKey: 'k' })).error, /cannot reach Groq/, 'the connection broke off')
    global.fetch = async () => { throw new DOMException('The operation was aborted due to timeout', 'TimeoutError') }
    assert.match((await transcribe({ ...audio, provider: 'groq', apiKey: 'k' })).error, /^Groq took too long/)
    assert.match((await transcribe({ ...audio, provider: 'server', localUrl: 'no address' })).error, /must be on this PC.*Settings → Voice/)
    console.log('Transcription request routing, payload, credential separation and error handling passed.')
  } finally { global.fetch = originalFetch }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
