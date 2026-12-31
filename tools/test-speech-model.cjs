// The whole way with a real model: gets it in Settings, speaks into the microphone, reads the
// text in the chat. Downloads several hundred MB, so it is not part of the usual tests.
// pnpm run build && pnpm exec electron tools/test-speech-model.cjs speech.wav "what is said in it"
// BLOUB_MODEL picks another model, BLOUB_DATA keeps the download for the next time.
const { app, BrowserWindow } = require('electron')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const assert = require('node:assert/strict')

const [wav, said] = process.argv.slice(-2)
assert(/\.wav$/i.test(wav) && fs.existsSync(wav) && said, 'Needs a WAV file and the words in it')
const wanted = process.env.BLOUB_MODEL || 'parakeet'
const userData = process.env.BLOUB_DATA || fs.mkdtempSync(path.join(os.tmpdir(), 'bloub-speech-model-'))
app.setPath('userData', userData)
if (!process.env.BLOUB_DATA) app.on('quit', () => { try { fs.rmSync(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }) } catch { /* Windows may still hold a file. */ } })
app.commandLine.appendSwitch('use-fake-device-for-media-stream')
app.commandLine.appendSwitch('use-fake-ui-for-media-stream')
app.commandLine.appendSwitch('use-file-for-fake-audio-capture', path.resolve(wav) + '%noloop')
require('../electron/main.cjs')

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
async function until(fn, label, seconds = 10) {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await delay(50)) if (await fn()) return
  throw new Error(`Timed out waiting for ${label}`)
}
const windowOf = (page) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith(`/${page}.html`))
const words = (text) => text.toLowerCase().replace(/[^\p{L}\p{N} ]/gu, ' ').split(/\s+/).filter(Boolean)
const memory = () => Math.round((app.getAppMetrics().find((p) => /speech/i.test(p.serviceName ?? '') || /speech/i.test(p.name ?? ''))?.memory.workingSetSize ?? 0) / 1000)

async function run() {
  await app.whenReady()
  await until(() => windowOf('index'), 'pet window')
  const pet = windowOf('index')
  await until(() => pet.webContents.executeJavaScript('!!document.querySelector("#pet-open-chat")'), 'pet toolbar')

  await pet.webContents.executeJavaScript('window.bloubPet.openSettingsTab("audio")')
  await until(() => windowOf('settings')?.isVisible(), 'settings')
  const settings = windowOf('settings').webContents
  const model = () => settings.executeJavaScript('window.bloubPet.getSpeechStatus()').then(({ models }) => models.find(({ id }) => id === wanted))
  await until(() => settings.executeJavaScript('document.querySelectorAll(".speech-model").length > 0'), 'models')
  const { name, installed } = await model()
  if (!installed) {
    const start = Date.now()
    await settings.executeJavaScript(`[...document.querySelectorAll('.speech-model')].find((row) => row.querySelector('.grant-name').textContent === ${JSON.stringify(name)}).querySelector('.k-action-btn').click()`)
    await until(async () => { const now = await model(); if (now.error) throw new Error(now.error); return now.installed }, 'download', 1800)
    console.log(`PASS ${name} is here after ${Math.round((Date.now() - start) / 1000)} s`)
  }

  await pet.webContents.executeJavaScript('document.querySelector("#pet-open-chat").click()')
  await until(() => windowOf('chat')?.isVisible(), 'chat window')
  const chat = windowOf('chat').webContents
  const look = (js) => chat.executeJavaScript(js)
  await until(() => look('document.querySelectorAll(".suggestion").length === 4'), 'chat')
  const state = () => look('document.querySelector(".dictation-panel").dataset.state ?? "idle"')
  const seconds = (fs.statSync(wav).size - 44) / 32000
  for (const round of ['first time', 'second time']) {
    await look('[...document.querySelectorAll(".composer-actions button")].find(b => /dictate/i.test(b.title + b.getAttribute("aria-label"))).click()')
    await until(async () => await state() === 'recording', 'recording')
    await delay(seconds * 1000 + 700)
    const start = Date.now()
    await look('document.querySelector(".dictation-stop").click()')
    await until(async () => ['idle', 'error'].includes(await state()), 'text', 180)
    assert.equal(await state(), 'idle', await look('document.querySelector(".dictation-status").textContent'))
    const text = await look('(() => { const i = document.querySelector("#standalone-input"), text = i.value; i.value = ""; i.dispatchEvent(new Event("input")); return text })()')
    const heard = words(text)
    const right = words(said).filter((word) => heard.includes(word)).length / words(said).length
    console.log(`${round}: ${seconds.toFixed(1)} s of speech, text after ${Date.now() - start} ms, ${Math.round(right * 100)} % of the words, ${memory()} MB\n  ${text}`)
    assert(right > 0.8)
  }
  console.log('PASS spoken words arrive as text')
}
run().then(() => app.exit(0), (error) => { console.error(error); app.exit(1) })
