// What belongs together across the windows: a check-in opens the chat window and is
// complete there, a message replaces it, a second drawing can be seen, and the whole
// drive is no folder. Real main process, fake agent. pnpm exec electron tools/test-check-in.cjs
const { app, BrowserWindow } = require('electron')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const assert = require('node:assert/strict')
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'bloub-check-in-'))
app.setPath('userData', userData)
const configFile = path.join(userData, 'bloub-pet.config.json')
fs.writeFileSync(configFile, JSON.stringify({ chat: { autoPilot: 'visible', autoPilotInterval: 15, autoPilotChance: 100 } }))

// The next check-in comes when the test says so.
let checkIn
const later = global.setTimeout
global.setTimeout = (fn, ms, ...args) => {
  if (ms !== 15_000) return later(fn, ms, ...args)
  checkIn = fn
  return undefined
}

let agent
let say
const turns = []
require('../electron/chat/agent.cjs').createChat = (options) => {
  agent = options
  return {
    runTurn: (parts, emit, chatId) => new Promise((resolve) => {
      const send = (ev) => emit({ ...ev, chatId })
      turns.push({ chatId, token: (text) => send({ type: 'token', text }), finish: () => { send({ type: 'done', truncated: false }); resolve() } })
    }),
    runAutopilot: (emit) => new Promise((resolve) => { say = (ev) => { emit(ev); if (ev.type === 'done') resolve() } }),
    abort: () => {}, isBusy: () => false, supportsVision: () => true
  }
}
require('../electron/main.cjs')

const delay = (ms) => new Promise((resolve) => later(resolve, ms))
async function waitFor(fn, label) {
  for (let i = 0; i < 160; i++) {
    try { if (await fn()) return } catch { /* the page is still loading */ }
    await delay(50)
  }
  throw new Error(`Timed out: ${label}`)
}
const find = (page) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith(page))
const on = (win) => (code) => win.webContents.executeJavaScript(code)

async function run() {
  await app.whenReady()
  await waitFor(() => find('/index.html') && on(find('/index.html'))(`!!document.querySelector('#chat-input')`), 'pet')
  const pet = on(find('/index.html'))

  // Everything is said before the chat window has even loaded.
  await waitFor(() => checkIn, 'the timer')
  checkIn()
  await waitFor(() => say, 'a check-in')
  say({ type: 'token', text: 'Just so you know: ' })
  say({ type: 'token', text: 'it is late.' })
  await waitFor(() => find('/chat.html') && on(find('/chat.html'))(`!!document.querySelector('.assistant-content')`), 'the chat window')
  const chat = on(find('/chat.html'))
  const text = (selector) => chat(`[...document.querySelectorAll('${selector}')].map((e) => e.innerText.trim())`)
  await waitFor(async () => (await text('.assistant-content')).join('|') === 'Just so you know: it is late.', 'its words')
  assert.match(await chat(`document.querySelector('#messages-container').innerText`), /Bloub checked in on its own/)
  console.log('PASS a check-in is complete in a new chat window')

  // A message from the bar replaces it. Both answers keep their own words.
  await pet(`void window.bloubPet.sendChat({ text: 'hey', attachmentIds: [] })`)
  await waitFor(() => turns.length === 1, 'the message')
  turns[0].token('Hello!')
  await waitFor(async () => (await text('.assistant-content')).length === 2, 'a second answer')
  await waitFor(async () => (await text('.assistant-content'))[1] === 'Hello!', 'its text')
  assert.equal((await text('.assistant-content'))[0], 'Just so you know: it is late.')
  assert.equal((await text('.message-stopped')).length, 1)
  turns[0].finish()
  await delay(200)
  assert.equal((await text('.message-stopped')).length, 1)
  console.log('PASS a message takes over without mixing the answers')

  // Drawings: the first fades out and its window closes, the second has to be seen.
  const draw = () => agent.onDrawPath({ points: [{ x: 100, y: 100 }, { x: 160, y: 160 }], color: '#e8483f' })
  await draw()
  const canvas = () => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().startsWith('data:'))
  say({ type: 'done', truncated: false })
  await waitFor(() => !canvas(), 'the first drawing is gone')
  await draw()
  assert.notEqual(await on(canvas())(`document.getElementById('draw-canvas').style.opacity`), '0')
  assert.equal(canvas().isVisible(), true)
  console.log('PASS the second drawing can be seen')

  // Stopped in the middle: the line ends, and its window closes.
  await pet(`void window.bloubPet.sendChat({ text: 'draw', attachmentIds: [] })`)
  await waitFor(() => turns.length === 2, 'the message')
  const stop = new AbortController()
  const line = () => Array.from({ length: 32 }, (_, i) => ({ x: i % 2 ? 700 : 100, y: 100 }))
  const long = agent.onDrawPath({ points: line(), color: '#e8483f', signal: stop.signal })
  await delay(300)
  const stopped = Date.now()
  stop.abort()
  turns[1].finish()
  await long
  assert.ok(Date.now() - stopped < 1000, 'the line ends with the turn')
  await waitFor(() => !canvas(), 'the window of a stopped drawing is gone')
  assert.equal((await agent.onDrawPath({ points: line(), signal: stop.signal })).ok, false)
  await waitFor(() => !canvas(), 'and none stays when it was stopped before the first stroke')
  console.log('PASS a stopped drawing leaves no window behind')

  // The whole drive has its own switch, a folder does not.
  const root = process.platform === 'win32' ? 'C:\\' : '/'
  const attach = async (p) => (await pet(`window.bloubPet.attachPaths(${JSON.stringify([p])}, { inspect: false })`)).chips[0]
  const chip = await attach(root)
  assert.match(chip.note, /whole C: drive.*Permissions/)
  const folder = await attach(userData)
  assert.equal(folder.kind, 'grant')
  await waitFor(() => fs.readFileSync(configFile, 'utf8').includes(JSON.stringify(folder.path)), 'saved')
  assert.equal(JSON.parse(fs.readFileSync(configFile, 'utf8')).chat.grants.length, 1)
  console.log('PASS the whole drive is not added like a folder')
}
run().then(() => app.exit(0)).catch((error) => { console.error('FAIL', error?.stack || error); app.exit(1) })
