// Dictating in the chat window with the whole app around it: a real recording from a pretend
// microphone, read by a stand-in for the speech model.
// pnpm run build && pnpm exec electron tools/test-dictation.cjs
const { app, BrowserWindow } = require('electron')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const assert = require('node:assert/strict')
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'bloub-dictation-'))
app.setPath('userData', userData)
app.on('quit', () => { try { fs.rmSync(userData, { recursive: true, force: true }) } catch { /* Windows may still hold a file. */ } })
app.commandLine.appendSwitch('use-fake-device-for-media-stream')
app.commandLine.appendSwitch('use-fake-ui-for-media-stream')

const history = require('../electron/chat/history.cjs')
const turns = []
require('../electron/chat/agent.cjs').createChat = () => ({
  runTurn: async (parts, _emit, chatId) => { history.appendRecord(userData, { role: 'user', parts }, chatId); turns.push(parts) },
  abort() {}, isBusy: () => false, supportsVision: () => true
})
const model = { prepared: 0, recordings: [], answer: 'Water the plants' }
const engines = require('../electron/speech/engine.cjs')
const { createEngine } = engines
engines.createEngine = (options) => {
  const real = createEngine(options)
  return {
    prepare: async () => { model.prepared++ },
    transcribe: async (plan, samples) => {
      model.recordings.push(samples)
      if (model.answer === 'real engine') return real.transcribe({ ...plan, dir: path.join(__dirname, 'tiny-speech-model') }, samples)
      if (model.answer instanceof Error) throw model.answer
      return model.answer
    },
    stop: real.stop
  }
}
const { MODELS } = require('../electron/speech/models.cjs')
require('../electron/main.cjs')

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
async function until(fn, label) {
  for (let i = 0; i < 160; i++) { if (await fn()) return; await delay(50) }
  throw new Error(`Timed out waiting for ${label}`)
}
const windowOf = (page) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith(`/${page}.html`))

/** As if it had been downloaded. The size is all that is looked at afterwards. */
function pretendDownload() {
  const dir = path.join(userData, 'speech-models', MODELS[0].id)
  fs.mkdirSync(dir, { recursive: true })
  for (const file of MODELS[0].files) { file.size = 1; fs.writeFileSync(path.join(dir, file.name), 'x') }
}

async function run() {
  await app.whenReady()
  await until(() => windowOf('index'), 'pet window')
  const pet = windowOf('index')
  await until(() => pet.webContents.executeJavaScript('!!document.querySelector("#pet-open-chat")'), 'pet toolbar')
  await pet.webContents.executeJavaScript('document.querySelector("#pet-open-chat").click()')
  await until(() => windowOf('chat')?.isVisible(), 'chat window')
  const chat = windowOf('chat')
  const evaluate = (js) => chat.webContents.executeJavaScript(js)
  await until(() => evaluate('document.querySelectorAll(".suggestion").length === 4'), 'chat')
  const state = () => evaluate('document.querySelector(".dictation-panel").dataset.state ?? "idle"')
  const status = () => evaluate('document.querySelector(".dictation-status").textContent')
  const field = () => evaluate('document.querySelector("#standalone-input").value')
  const click = (selector) => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`)
  const mic = await evaluate(`(() => { const b = [...document.querySelectorAll('.composer-actions button')].find(b => /dictate/i.test(b.title + b.getAttribute('aria-label'))); b.dataset.test = 'mic'; return !!b })()`)
  assert(mic, 'microphone button')

  // No key and no model: Bloub says so before anybody has talked for a minute, and shows the way
  await click('[data-test=mic]')
  await until(async () => await state() === 'error', 'message')
  assert.match(await status(), /Download it in Settings → Voice/)
  assert.equal(await evaluate('document.querySelector(".dictation-settings").classList.contains("hidden")'), false)
  await click('.dictation-settings')
  assert.equal(await state(), 'idle')
  await until(() => windowOf('settings')?.isVisible(), 'settings')
  const settings = windowOf('settings')
  await until(() => settings.webContents.executeJavaScript('!document.getElementById("pane-audio").classList.contains("hidden") && document.querySelectorAll(".speech-model").length > 0'), 'voice page')
  assert.equal(await settings.webContents.executeJavaScript('document.querySelector("#speech-service-slot .k-select-value").textContent'), 'On this PC')
  console.log('PASS without a model the microphone explains what to do and opens the page')

  // With a model: it wakes up while the person talks, and gets the sound as it is needed
  pretendDownload()
  chat.focus()
  await click('[data-test=mic]')
  await until(async () => await state() === 'recording', 'recording')
  assert.equal(model.prepared, 1)
  await delay(1500)
  await click('.dictation-stop')
  await until(async () => await field() === 'Water the plants', 'text')
  assert.equal(await state(), 'idle')
  const [samples] = model.recordings
  assert(samples instanceof Float32Array)
  assert(samples.length > 16000 && samples.length < 16000 * 4, `${samples.length / 16000} seconds`)
  assert(samples.some((s) => Math.abs(s) > 0.01), 'there is sound in it')
  assert.equal(turns.length, 0)
  console.log(`PASS dictated ${(samples.length / 16000).toFixed(1)} s, the text is in the field`)

  // The arrow sends it at once
  model.answer = 'tomorrow'
  await click('[data-test=mic]')
  await until(async () => await state() === 'recording', 'recording')
  await delay(600)
  await click('.dictation-send')
  await until(() => turns.length === 1, 'message')
  assert.match(JSON.stringify(turns[0]), /Water the plants tomorrow/)

  // The recording is kept. It can be read again, from the settings window.
  model.answer = new Error('The speech model stopped.')
  await click('[data-test=mic]')
  await until(async () => await state() === 'recording', 'recording')
  await delay(600)
  await click('.dictation-stop')
  await until(async () => await state() === 'error', 'message')
  assert.equal(await status(), 'The speech model stopped.')
  assert.equal(await evaluate('document.querySelector(".dictation-settings").classList.contains("hidden")'), true)
  await click('.dictation-cancel')
  model.answer = 'Second try'
  const again = await settings.webContents.executeJavaScript('window.bloubPet.listDictations().then(([last]) => window.bloubPet.retryDictation(last.id))')
  assert.deepEqual(again, { ok: true, text: 'Second try' })
  const saved = await settings.webContents.executeJavaScript('window.bloubPet.listDictations()')
  assert.deepEqual(saved.map(({ text }) => text), ['Second try', 'tomorrow', 'Water the plants'])
  console.log('PASS send at once, errors, and reading an old recording again')

  // Once with the engine itself, in the process that the app starts for it
  model.answer = 'real engine'
  await click('[data-test=mic]')
  await until(async () => await state() === 'recording', 'recording')
  await delay(600)
  await click('.dictation-stop')
  await until(async () => /^hallo welt/.test(await field()), 'text of the engine')
  console.log('PASS the real engine works inside the app')
}
run().then(() => app.exit(0), (error) => { console.error(error); app.exit(1) })
