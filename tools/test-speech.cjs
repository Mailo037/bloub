// Speech to text on this PC, without a real model: getting models, cutting recordings, the process
// that runs them, and which service is asked. The real model is tried in test-speech-model.cjs.
// node tools/test-speech.cjs
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { EventEmitter } = require('node:events')
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const { splitAtPauses, RATE } = require('../electron/speech/pauses.cjs')
const { createModelStore } = require('../electron/speech/store.cjs')
const { createEngine } = require('../electron/speech/engine.cjs')
const { createSpeech } = require('../electron/speech/index.cjs')
const { MODELS } = require('../electron/speech/models.cjs')

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function testPauses() {
  // a word of 0.8 s, then 0.4 s of nothing, for 100 s
  const talk = Float32Array.from({ length: 100 * RATE }, (_, i) => (i / RATE % 1.2 < 0.8 ? Math.sin(i / 5) * 0.3 : 0.001))
  const parts = splitAtPauses(talk, 30)
  assert(parts.length >= 4)
  assert.equal(parts.reduce((sum, part) => sum + part.length, 0), talk.length, 'nothing is lost')
  let at = 0
  for (const part of parts) {
    assert(part.length <= 30 * RATE)
    at += part.length
    if (at < talk.length) assert(Math.abs(talk[at]) < 0.01 && Math.abs(talk[at - 1]) < 0.01, 'no cut inside a word')
  }
  assert.equal(splitAtPauses(talk.subarray(0, RATE), 30).length, 1)
  assert.equal(splitAtPauses(new Float32Array(0), 30).length, 1)
  assert(splitAtPauses(new Float32Array(70 * RATE), 30).every((part) => part.length <= 30 * RATE), 'silence')
  console.log('PASS long recordings are cut between words')
}

async function testStore() {
  const files = { 'a.bin': Buffer.alloc(300_000, 'a1b2'), 'b.txt': Buffer.from('hello') }
  const requests = []
  let trouble = () => false
  const server = http.createServer((req, res) => {
    const name = req.url.slice(1)
    requests.push([name, req.headers.range ?? ''])
    if (trouble(res, name)) return
    const start = Number(/bytes=(\d+)-/.exec(req.headers.range ?? '')?.[1] ?? 0)
    res.writeHead(start ? 206 : 200)
    res.end(files[name].subarray(start))
  }).listen(0)
  await new Promise((resolve) => server.once('listening', resolve))
  const url = `http://127.0.0.1:${server.address().port}/`
  const model = { id: 'tiny', name: 'Tiny', about: '', files: Object.entries(files).map(([name, data]) => ({ name, size: data.length, url: url + name, ...(name === 'b.txt'
    ? { gitId: 'b6fc4c620b67d95f953a5c1c1230aaab5db5a1b0' }
    : { sha256: createHash('sha256').update(data).digest('hex') }) })) }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bloub-speech-'))
  const create = (models = [model]) => createModelStore({ dir, models, pause: () => wait(1) })
  let store = create()
  const now = () => store.list()[0]
  try {
    assert.deepEqual([now().installed, now().received, now().size], [false, 0, 300_005])

    // The connection breaks twice. It goes on where it stopped.
    let breaks = 2
    trouble = (res, name) => {
      if (name !== 'a.bin' || !breaks) return false
      const start = 100_000 * (2 - breaks--)
      res.writeHead(start ? 206 : 200, { 'content-length': 300_000 - start })
      res.write(files[name].subarray(start, start + 100_000))
      void (async () => { while (now().received < start + 100_000) await wait(5); res.destroy() })()
      return true
    }
    assert.deepEqual(await store.download('tiny'), { ok: true })
    const ranges = requests.filter(([name]) => name === 'a.bin').map(([, range]) => range)
    assert.equal(ranges[0], '')
    assert(ranges.length === 3 && ranges.slice(1).every((range) => /^bytes=[1-9]\d*-$/.test(range)), `goes on: ${ranges}`)
    assert.deepEqual(fs.readdirSync(store.folder(model)).sort(), ['a.bin', 'b.txt'])
    assert(fs.readFileSync(path.join(store.folder(model), 'a.bin')).equals(files['a.bin']))
    assert(now().installed && store.installed('tiny'))
    requests.length = 0
    assert.deepEqual(await store.download('tiny'), { ok: true })
    assert.equal(requests.length, 0, 'what is there is not downloaded again')
    assert.equal(await store.remove('tiny'), true)
    assert.deepEqual([now().installed, now().received], [false, 0])

    // Stop keeps what is there, also after a restart of the app
    trouble = (res) => { res.writeHead(200); res.write(files['a.bin'].subarray(0, 50_000)); return true }
    const first = store.download('tiny')
    assert.equal(store.download('tiny'), first, 'one download at a time')
    while (now().received < 50_000) await wait(5)
    assert.equal(now().downloading, true)
    await store.cancel('tiny')
    assert.deepEqual(await first, { ok: false, stopped: true })
    assert.deepEqual([now().downloading, now().received, now().error], [false, 50_000, ''])
    store = create()
    assert.equal(now().received, 50_000)

    // No connection, then a server that does not know the file, then a broken file
    trouble = (res) => { res.destroy(); return true }
    assert.match((await store.download('tiny')).error, /Check your internet connection/)
    assert.match(now().error, /Check your internet connection/)
    assert.equal(now().received, 50_000, 'what was there stays')
    trouble = (res) => { res.writeHead(404); res.end(); return true }
    requests.length = 0
    assert.match((await store.download('tiny')).error, /not available/)
    assert.equal(requests.length, 1, 'no second try')
    trouble = (res, name) => { res.writeHead(200); res.end(name === 'a.bin' ? Buffer.alloc(300_000, 'x') : 'hello'); return true }
    assert.match((await store.download('tiny')).error, /damaged/)
    assert.equal(now().installed, false)
    assert.equal(now().received, 0, 'a broken file is thrown away')
    trouble = () => false
    assert.deepEqual(await store.download('tiny'), { ok: true })
    assert.equal(now().error, '')
    assert.equal((await store.download('../evil')).ok, false)
    assert.equal(await store.remove('../evil'), false)

    // Answers that are not the file: it ends, and nothing wrong is kept
    const send = (status, body, headers = {}) => { trouble = (res) => { res.writeHead(status, headers); res.end(body); return true } }
    await store.remove('tiny')
    for (const [what, status, body, headers, message] of [
      ['a page of a web filter', 200, '<h1>Blocked</h1>', { 'content-type': 'text/html' }, /Check your internet connection/],
      ['another length', 200, 'x', { 'content-length': 1 }, /Check your internet connection/],
      ['one byte too many, not announced', 200, Buffer.alloc(300_001), { 'transfer-encoding': 'chunked' }, /Check your internet connection/],
      ['a busy server', 503, 'later', {}, /server is busy/]
    ]) {
      send(status, body, headers)
      requests.length = 0
      const { error, detail } = await store.download('tiny')
      assert.match(error, message, what)
      assert(detail.cause, 'the log gets the reason')
      assert.equal(now().received, 0, what)
      assert.equal(requests.length, 4, what)
    }
    trouble = (res, name) => { res.writeHead(206, { 'content-range': 'bytes 0-4/5' }); res.end('hello'); return name === 'a.bin' }
    fs.writeFileSync(path.join(store.folder(model), 'a.bin.part'), files['a.bin'].subarray(0, 1000))
    assert.match((await store.download('tiny')).error, /Check your internet connection/)
    assert.equal(now().received, 1000, 'what was right stays')
    fs.rmSync(path.join(store.folder(model), 'a.bin.part'))
    fs.mkdirSync(path.join(store.folder(model), 'a.bin.part'))
    trouble = () => false
    assert.match((await store.download('tiny')).error, /could not be saved/, 'the disk is to blame')
    fs.rmdirSync(path.join(store.folder(model), 'a.bin.part'))
    assert.deepEqual(await store.download('tiny'), { ok: true })

    const huge = create([{ ...model, id: 'huge', files: [{ ...model.files[0], size: 1e18 }] }])
    assert.match((await huge.download('huge')).error, /not enough space/)
    console.log('PASS models: broken connections, stop and go on, broken files, no space, delete')
  } finally {
    server.closeAllConnections()
    server.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

/** Answers like the process with the model. */
function fakeProcesses(speed = 5) {
  const started = []
  return {
    started,
    start() {
      const events = new EventEmitter()
      const child = { loaded: [], heard: [], killed: false, mood: 'well', exit: () => events.emit('exit') }
      started.push(child)
      return {
        send({ id, load, transcribe }) {
          if (load) child.loaded.push(load.id)
          else child.heard.push(transcribe.samples.length)
          if (child.mood === 'silent') return
          setTimeout(() => { if (!child.killed) events.emit('message', child.mood === 'well' ? { id, ok: true, text: load ? undefined : `${transcribe.samples.length} samples` } : { id, ok: false, error: 'bad model' }) }, speed)
        },
        onMessage: (cb) => events.on('message', cb),
        onExit: (cb) => events.on('exit', cb),
        kill() { child.killed = true; setTimeout(child.exit, 1); return true }
      }
    }
  }
}

async function testEngine() {
  const { started, start } = fakeProcesses()
  const engine = createEngine({ start, idleMs: 60 })
  const a = { id: 'a' }, b = { id: 'b' }
  void engine.prepare(a)
  assert.equal(await engine.transcribe(a, new Float32Array(16)), '16 samples')
  assert.deepEqual(await Promise.all([engine.transcribe(a, new Float32Array(1)), engine.transcribe(a, new Float32Array(2))]), ['1 samples', '2 samples'])
  assert.equal(started.length, 1)
  assert.deepEqual(started[0].loaded, ['a'], 'loaded once')
  assert.equal(await engine.transcribe(b, new Float32Array(3)), '3 samples')
  assert(started[0].killed && started.length === 2, 'never two models at once')
  await wait(150)
  assert(started[1].killed && !engine.running, 'the memory is free again')

  // The process dies while it reads. The next recording starts a new one.
  await engine.prepare(a)
  started[2].mood = 'silent'
  const lost = engine.transcribe(a, new Float32Array(4))
  await wait(10)
  started[2].exit()
  await assert.rejects(lost, /stopped.*memory/)
  assert.equal(await engine.transcribe(a, new Float32Array(5)), '5 samples')
  engine.stop()

  // A model that does not load is not kept
  const broken = fakeProcesses()
  const second = createEngine({ start: () => { const child = broken.start(); broken.started.at(-1).mood = 'broken'; return child } })
  await assert.rejects(second.transcribe(a, new Float32Array(1)), (error) => /could not read|does not start/.test(error.message) && error.cause === 'bad model', 'plain words for the person, the rest for the log')
  assert.equal(second.running, false)
  await second.stop()

  // Nobody is interrupted: not by the timer of the recording before, not when another model is deleted
  const slow = fakeProcesses(120)
  const third = createEngine({ start: slow.start, idleMs: 60 })
  const both = Promise.all([third.transcribe(a, new Float32Array(1)), third.transcribe(a, new Float32Array(2))])
  await wait(150)
  await third.stop('b')
  assert.deepEqual(await both, ['1 samples', '2 samples'])
  assert.equal(slow.started.length, 1)
  // When its own model is deleted, what is running and what is waiting ends, and nothing starts again
  const ended = Promise.allSettled([third.transcribe(a, new Float32Array(1)), third.transcribe(a, new Float32Array(2))])
  await wait(20)
  await third.stop('a')
  assert((await ended).every(({ status, reason }) => status === 'rejected' && /was closed/.test(reason.message)))
  await wait(20)
  assert(slow.started.every(({ killed }) => killed) && !third.running)
  console.log('PASS the model loads once, leaves when nobody talks, and comes back after a crash')
}

/** The engine itself in its own process, with a tiny model. The folder has letters that not every program can read. */
async function testRealEngine() {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'bloub-speech-')), 'Jörg Müßig Ω 日本')
  // Not cpSync: on Windows it writes these letters wrong
  fs.mkdirSync(dir)
  for (const name of fs.readdirSync(path.join(__dirname, 'tiny-speech-model'))) fs.copyFileSync(path.join(__dirname, 'tiny-speech-model', name), path.join(dir, name))
  const engine = createEngine()
  const model = { id: 'tiny', dir, kind: 'transducer', maxSeconds: 2, files: { encoder: 'encoder.int8.onnx', decoder: 'decoder.int8.onnx', joiner: 'joiner.int8.onnx', tokens: 'tokens.txt' } }
  try {
    assert.equal(await engine.transcribe(model, new Float32Array(RATE)), 'hallo welt')
    assert.match(await engine.transcribe(model, new Float32Array(5 * RATE)), /^hallo welt( hallo welt)+$/, 'in parts')
    fs.writeFileSync(path.join(dir, 'encoder.int8.onnx'), 'broken')
    await assert.rejects(engine.transcribe({ ...model, id: 'broken' }, new Float32Array(RATE)), /does not start/)
    assert.equal(engine.running, false)
    // Without its native part it says so, and why
    const cut = path.join(dir, 'app')
    fs.mkdirSync(path.join(cut, 'node_modules/sherpa-onnx-node'), { recursive: true })
    fs.writeFileSync(path.join(cut, 'node_modules/sherpa-onnx-node/index.js'), "throw new Error('Could not find sherpa-onnx-node')")
    for (const name of ['engine.cjs', 'worker.cjs', 'pauses.cjs']) fs.copyFileSync(path.join(__dirname, '../electron/speech', name), path.join(cut, name))
    await assert.rejects(require(path.join(cut, 'engine.cjs')).createEngine().transcribe(model, new Float32Array(1)), (error) => /engine does not work on this PC/.test(error.message) && /Cannot find module/.test(error.cause))
    console.log('PASS the real engine reads a tiny model')
  } finally {
    await engine.stop()
    fs.rmSync(path.dirname(dir), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
}

async function testService() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bloub-speech-'))
  const ipcMain = new EventEmitter()
  const { started, start } = fakeProcesses()
  const utilityProcess = { fork() { const child = start(); return { postMessage: child.send, on: (name, cb) => (name === 'message' ? child.onMessage(cb) : child.onExit(cb)), kill: child.kill } } }
  const asked = [], keys = new Set()
  let audio = {}, told = 0
  const speech = createSpeech({ dir, ipcMain, utilityProcess, fetch: async () => { throw new Error('offline') }, audio: () => audio, hasKey: (service) => keys.has(service), online: async (service) => { asked.push(service); return { ok: true, text: 'online' } }, changed: () => { told++ }, choose: (change) => { audio = { ...audio, ...change } } })
  // a window that reads the recording
  const sender = Object.assign(new EventEmitter(), { send: (_name, id, recording) => setTimeout(() => ipcMain.emit('audio:decoded', { sender }, id, recording.length ? new Float32Array(recording.length) : null), 2) })
  const recording = { audioBuffer: Buffer.alloc(80), mime: 'audio/webm' }
  try {
    // nothing chosen: the voice service with its key, or else this PC
    assert.equal(speech.status().service, 'local')
    assert.match(speech.status().problem, /Download it in Settings → Voice/)
    const service = (settings) => { audio = settings; return speech.status().service }
    keys.add('openai')
    assert.equal(service({}), 'openai', 'any key is better than none')
    keys.add('gemini')
    assert.equal(service({}), 'gemini', 'Gemini is the voice service')
    assert.equal(service({ liveProvider: 'openai' }), 'openai')
    // a choice for this PC never turns into the internet
    assert.equal(service({ speechModel: MODELS[0].id }), 'local')
    assert.equal(service({ transcriptionProvider: 'something new' }), 'local')
    assert.equal(service({ transcriptionProvider: 'whisper-local' }), 'server')
    keys.clear()
    keys.add('groq')
    assert.equal(service({}), 'groq')
    keys.clear()
    audio = { transcriptionProvider: 'server', whisperUrl: 'http://192.168.1.5/inference' }
    assert.match(speech.prepare().error, /must be on this PC.*Settings → Voice/)

    audio = { transcriptionProvider: 'groq' }
    assert.deepEqual(speech.prepare(), { ok: false, error: 'There is no Groq key yet. Add one in Settings → AI model.' })
    assert.equal((await speech.transcribe(sender, recording)).ok, false)
    keys.add('groq')
    assert.deepEqual(speech.prepare(), { ok: true, error: '' })
    assert.equal((await speech.transcribe(sender, recording)).text, 'online')
    audio = { transcriptionProvider: 'server' }
    assert.equal((await speech.transcribe(sender, recording)).text, 'online')
    assert.deepEqual(asked, ['groq', 'server'])

    // on this PC nothing leaves it, not even without a model
    audio = { transcriptionProvider: 'local', speechModel: '__proto__' }
    assert.equal((await speech.transcribe(sender, recording)).ok, false)
    assert.equal((await speech.download(MODELS[0].id)).ok, false)
    assert.equal(audio.speechModel, '__proto__', 'half a model is not used')
    assert(told > 0)
    const [model] = MODELS
    fs.mkdirSync(path.join(dir, model.id), { recursive: true })
    for (const file of model.files) { const fd = fs.openSync(path.join(dir, model.id, file.name), 'w'); fs.ftruncateSync(fd, file.size); fs.closeSync(fd) }
    audio = {}
    assert.equal((await speech.download(model.id)).ok, true)
    assert.deepEqual(audio, { speechModel: model.id, transcriptionProvider: 'local' }, 'who gets a model wants to use it')
    audio = { transcriptionProvider: 'groq' }
    await speech.download(model.id)
    assert.equal(audio.transcriptionProvider, 'groq', 'but not instead of another choice')
    audio = { transcriptionProvider: 'local', speechModel: model.id }
    assert.equal(speech.status().problem, '')
    assert.deepEqual(speech.prepare(), { ok: true, error: '' })
    assert.deepEqual(await speech.transcribe(sender, recording), { ok: true, text: '80 samples' })
    assert.match((await speech.transcribe(sender, { audioBuffer: Buffer.alloc(0) })).error, /could not read/)
    assert.equal(asked.length, 2)
    assert.equal(started.length, 1)
    audio = { transcriptionProvider: 'local', speechModel: MODELS[1].id }
    assert.deepEqual([speech.status().model, speech.status().problem], [model.id, ''], 'the one that is there steps in')
    assert.equal(await speech.remove(model.id), true)
    assert(started[0].killed)
    assert.notEqual(speech.status().problem, '')
    console.log('PASS the chosen service is asked, and only that one')
  } finally {
    speech.stop()
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

function testModels() {
  for (const model of MODELS) {
    assert.match(model.id, /^[a-z0-9-]+$/)
    assert(model.maxSeconds > 0 && model.name && model.about)
    for (const file of model.files) {
      assert.match(file.url, /^https:\/\/huggingface\.co\/[^/]+\/[^/]+\/resolve\/[0-9a-f]{40}\/[\w.-]+$/, 'a fixed version, so the file never changes')
      if (file.sha256) assert.match(file.sha256, /^[0-9a-f]{64}$/)
      else assert.match(file.gitId, /^[0-9a-f]{40}$/)
      assert(file.size > 0)
    }
    const names = model.files.map(({ name }) => name)
    assert(Object.values(model.parts).every((name) => names.includes(name)))
  }
  console.log(`PASS ${MODELS.length} models in the list`)
}

async function main() {
  testModels()
  testPauses()
  await testStore()
  await testEngine()
  await testRealEngine()
  await testService()
}
main().then(() => process.exit(0), (error) => { console.error(error); process.exit(1) })
