// The model selector of the chat window with real mouse and keyboard input.
// Run with: npx electron tools/test-model-selector.cjs
const { app, BrowserWindow } = require('electron')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const assert = require('node:assert/strict')
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'bloub-models-'))
app.setPath('userData', userData)
const OPENAI = { providerName: 'OpenAI', provider: 'openai', baseUrl: 'https://api.openai.com/v1', protocol: 'openai-completions' }
const LOCAL = { providerName: 'Custom · localhost:11434', provider: 'custom', baseUrl: 'http://localhost:11434/v1', protocol: 'openai-completions' }
const LEVELS = ['minimal', 'low', 'medium', 'high']
let rows = [
  { ...OPENAI, id: 'big', name: 'Big', levels: LEVELS },
  { ...OPENAI, id: 'mini', name: 'Mini', levels: LEVELS },
  { ...LOCAL, id: 'plain', name: 'Plain', levels: [] }
].map((row) => ({ ...row, key: row.id }))
require('../electron/chat/saved-models.cjs').choices = () => rows
require('../electron/chat/model-catalog.cjs').describeChoices = async (list) => list
const file = path.join(userData, 'bloub-pet.config.json')
fs.writeFileSync(file, JSON.stringify({ chat: { baseUrl: OPENAI.baseUrl, protocol: OPENAI.protocol, model: 'mini', reasoningLevel: 'medium' } }))
let aborted = 0
let turn
require('../electron/chat/agent.cjs').createChat = () => ({
  runTurn: (parts, emit) => new Promise((resolve) => { turn = { emit, resolve } }),
  abort: () => { aborted++ }, isBusy: () => false, supportsVision: () => true
})
require('../electron/main.cjs')

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
async function waitFor(fn, label) {
  for (let i = 0; i < 120; i++) { if (await fn()) return; await delay(50) }
  throw new Error(`Timed out waiting for ${label}`)
}
const windowAt = (page) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith(page))
const saved = () => JSON.parse(fs.readFileSync(file, 'utf8')).chat

async function run() {
  await app.whenReady()
  let pet, chat
  await waitFor(() => (pet = windowAt('/index.html')), 'pet window')
  await waitFor(() => pet.webContents.executeJavaScript('!!document.querySelector("#pet-open-chat")'), 'pet toolbar')
  await pet.webContents.executeJavaScript('window.bloubPet.openChatWindow()')
  await waitFor(() => (chat = windowAt('/chat.html')) && chat.isVisible(), 'chat window')
  chat.setSize(560, 700)
  const page = (js) => chat.webContents.executeJavaScript(js)
  const trigger = () => page('[".effort-trigger-label", ".effort-trigger-level"].map((s) => document.querySelector(s).textContent).join("|")')
  await waitFor(async () => (await trigger()) === 'Mini|Medium', 'the name and the level on the button')

  const middle = (selector) => page(`(() => { const b = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) } })()`)
  const click = async (selector) => {
    const at = { ...await middle(selector), button: 'left', clickCount: 1 }
    for (const type of ['mouseMove', 'mouseDown', 'mouseUp']) chat.webContents.sendInputEvent({ type, ...at })
    await delay(60)
  }
  const key = async (keyCode, modifiers = []) => {
    for (const type of ['keyDown', 'keyUp']) chat.webContents.sendInputEvent({ type, keyCode, modifiers })
    await delay(60)
  }
  const isOpen = () => page('!document.querySelector(".model-popover").classList.contains("hidden")')
  const focus = () => page('document.activeElement.id || document.activeElement.textContent')

  await click('.effort-trigger')
  await delay(350)
  assert.equal(await isOpen(), true)
  // The models are folded away. The row that unfolds them does not move away from the mouse.
  const unfolded = () => page('!document.querySelector(".model-choices").classList.contains("hidden")')
  const height = () => page('document.querySelector(".model-popover").offsetHeight')
  const small = await height()
  assert.deepEqual([await unfolded(), await page('document.querySelector(".model-current").textContent'), await focus()], [false, 'ModelMini', 'ModelMini'])
  const before = await middle('.model-current')
  await page(`window.seen = { heights: new Set(), rows: new Set() }; (function look() { seen.heights.add(document.querySelector('.model-popover').offsetHeight); seen.rows.add(Math.round(document.querySelector('.model-current').getBoundingClientRect().top)); requestAnimationFrame(look) })()`)
  await click('.model-current')
  await delay(350)
  assert.deepEqual([await unfolded(), await middle('.model-current')], [true, before])
  await click('.model-current')
  assert.equal(await unfolded(), true, 'the list stays until the card has closed over it')
  await delay(350)
  assert.deepEqual([await unfolded(), await height(), await isOpen()], [false, small, true])
  assert.deepEqual(await page('[seen.heights.size > 6, seen.rows.size]'), [true, 1], 'the card glides, the row stands still')
  // Twice in a row, faster than the card can follow.
  await page('for (let i = 0; i < 2; i++) document.querySelector(".model-current").click()')
  await delay(400)
  assert.deepEqual([await unfolded(), await height()], [false, small])
  await click('.model-current')
  await delay(350)
  assert.deepEqual(await page('[...document.querySelectorAll(".model-group")].map((e) => e.textContent)'), ['localhost:11434', 'OpenAI'])
  assert.equal(await page('document.querySelector(".model-option.selected").textContent'), 'Mini')
  assert.equal(await focus(), 'Mini')
  const [card, field, width] = await page('[document.querySelector(".model-popover").getBoundingClientRect(), document.querySelector(".composer-pill").getBoundingClientRect(), innerWidth].map((b) => b.toJSON?.() ?? b)')
  assert.ok(card.bottom < field.top && card.top > 40 && card.right <= width, 'inside the window and above the message field')
  await click('.model-option[title="OpenAI · big"]')
  await waitFor(async () => (await trigger()) === 'Big|Medium', 'the new model, with the same level')
  assert.deepEqual([await isOpen(), await focus(), saved().model, saved().reasoningLevel], [false, 'standalone-input', 'big', 'medium'])
  console.log('PASS the models unfold, one click picks one')

  // The slider keeps the focus and its element, so that several key presses in a row work.
  await click('.effort-trigger')
  await page('window.slider = document.querySelector(".effort-track input"); slider.focus()')
  await key('Right')
  await waitFor(async () => (await trigger()) === 'Big|High', 'more thinking')
  await key('Left'); await key('Left'); await key('Left')
  await waitFor(async () => (await trigger()) === 'Big|Minimal', 'the least thinking')
  assert.deepEqual([await page('document.activeElement === slider && slider.isConnected'), await isOpen(), saved().reasoningLevel], [true, true, 'minimal'])
  assert.equal(await page('document.querySelector(".model-thinking-level").textContent'), 'Minimal')
  // Away and back to the same stop sends no `change`. The next pick has to show up all the same.
  const [from, to] = await page(`(() => { const b = slider.getBoundingClientRect(); const y = Math.round(b.top + b.height / 2); return [{ x: Math.round(b.left + 14), y }, { x: Math.round(b.left + b.width / 2), y }] })()`)
  const drag = async (type, at) => { chat.webContents.sendInputEvent({ type, ...at, button: 'left', clickCount: 1, modifiers: type === 'mouseMove' ? ['leftButtonDown'] : [] }); await delay(60) }
  await drag('mouseDown', from); await drag('mouseMove', to)
  assert.notEqual(await page('document.querySelector(".model-thinking-level").textContent'), 'Minimal')
  await drag('mouseMove', from); await drag('mouseUp', from)
  await click('.model-current'); await delay(300)
  await click('.model-option[title="OpenAI · mini"]')
  await waitFor(async () => (await trigger()) === 'Mini|Minimal', 'the pick after the drag')
  await click('.effort-trigger')
  await click('.model-current'); await delay(300)
  await click('.model-option[title="OpenAI · big"]')
  await waitFor(async () => (await trigger()) === 'Big|Minimal', 'the first model again')

  // Nothing chosen yet: the service decides, and the first stop can be chosen too.
  await pet.webContents.executeJavaScript(`window.bloubPet.updateConfig({ chat: { reasoningLevel: '' } })`)
  await waitFor(async () => (await trigger()) === 'Big|', 'no level')
  await click('.effort-trigger')
  assert.equal(await page('document.querySelector(".model-thinking-level").textContent'), 'Automatic')
  await drag('mouseDown', from); await drag('mouseUp', from)
  await waitFor(async () => (await trigger()) === 'Big|Minimal', 'the first stop')
  console.log('PASS thinking is set in the same card')

  // Only with a keyboard. Esc belongs to the card first, then to the running answer.
  await key('Escape')
  assert.deepEqual([await isOpen(), await focus()], [false, 'standalone-input'])
  await page(`(() => { const i = document.querySelector('#standalone-input'); i.value = 'Hello'; i.dispatchEvent(new Event('input')); document.querySelector('#standalone-send-btn').click() })()`)
  await waitFor(() => turn, 'an answer')
  await key('M', ['control', 'shift'])
  assert.deepEqual([await isOpen(), await focus()], [true, 'ModelBig'])
  await key('Escape')
  assert.deepEqual([await isOpen(), aborted], [false, 0], 'the answer goes on')
  turn.emit({ type: 'done', truncated: false }); turn.resolve()
  await key('M', ['control', 'shift'])
  await key('Up')
  assert.equal(await focus(), 'Big', 'an arrow unfolds the list')
  await key('Up')
  assert.equal(await focus(), 'Plain')
  await key('Return'); chat.webContents.sendInputEvent({ type: 'char', keyCode: '\r' })
  await waitFor(async () => (await trigger()) === 'Plain|', 'a model without levels')
  await click('.effort-trigger')
  assert.deepEqual(await page('[".model-thinking", ".model-current", ".model-choices"].map((s) => document.querySelector(s).classList.contains("hidden"))'), [true, true, false], 'only the list')
  await click('.message-row, .chat-title, #current-chat-title')
  assert.equal(await isOpen(), false, 'a click beside closes it')
  console.log('PASS keyboard')

  // A wider button takes room from the draft, which then gets its own row.
  await page(`(() => { const i = document.querySelector('#standalone-input'); i.value = 'x'.repeat(26); i.dispatchEvent(new Event('input')) })()`)
  chat.setSize(460, 700)
  await delay(200)
  rows[0].name = 'A model with quite a long name'
  await click('.effort-trigger')
  await click('.model-option[title="OpenAI · big"]')
  await delay(450)
  assert.ok(await page('(() => { const i = document.querySelector("#standalone-input"); return i.scrollHeight <= i.clientHeight + 1 })()'), 'the whole draft can be seen')
  await page(`(() => { const i = document.querySelector('#standalone-input'); i.value = ''; i.dispatchEvent(new Event('input')) })()`)

  // opencode only sends its list once the card is open.
  const few = rows
  await click('.effort-trigger')
  await click('.model-current')
  await delay(350)
  rows = [...Array.from({ length: 30 }, (_, i) => ({ ...LOCAL, id: `n${i}`, key: `n${i}`, name: `New ${i}`, levels: [] })), ...rows]
  await pet.webContents.executeJavaScript(`window.bloubPet.updateConfig({ ballSize: 102 })`)
  await waitFor(() => page('document.querySelectorAll(".model-option").length > 30'), 'the new list')
  await delay(350)
  assert.equal(await page('document.activeElement.className'), 'k-select-search')
  assert.ok(await page('(() => { const [a, b] = [".model-option.selected", ".model-list"].map((s) => document.querySelector(s).getBoundingClientRect()); return a.top >= b.top && a.bottom <= b.bottom })()'), 'the chosen model is in view')
  // Whoever has moved in the list, or gone to the slider, keeps the place when another list comes.
  const another = async (n) => {
    rows = [...rows, { ...LOCAL, id: `late${n}`, key: `late${n}`, name: `Late ${n}`, levels: [] }]
    await pet.webContents.executeJavaScript(`window.bloubPet.updateConfig({ ballSize: ${110 + n} })`)
    await waitFor(() => page(`!!document.querySelector('.model-option[title$="late${n}"]')`), 'one more model')
    await delay(350)
  }
  await key('Down'); await key('Down')
  const place = () => page('[document.activeElement.title, document.querySelector(".model-list").scrollTop]')
  const kept = await place()
  await another(1)
  assert.deepEqual(await place(), kept, 'the place in the list')
  await page('document.querySelector(".model-list").scrollTop = 120')
  await another(2)
  assert.equal((await place())[1], 120, 'scrolled by hand')
  await page('document.querySelector(".effort-track input").focus()')
  await another(3)
  assert.equal(await page('document.activeElement.type'), 'range')
  await key('Escape')
  rows = few

  // Many models get a search, and the card stays in a small window.
  rows = [...rows, ...Array.from({ length: 30 }, (_, i) => ({ ...LOCAL, id: `m${i}`, key: `m${i}`, name: `Model ${i}`, levels: [] }))]
  chat.setSize(380, 460)
  await pet.webContents.executeJavaScript(`window.bloubPet.updateConfig({ ballSize: 101 })`)
  await delay(300)
  await click('.effort-trigger')
  await click('.model-current')
  await delay(350)
  assert.equal(await page('document.activeElement.className'), 'k-select-search')
  const box = await page('document.querySelector(".model-popover").getBoundingClientRect().toJSON()')
  assert.ok(box.top >= 40 && box.left >= 0 && box.right <= 380, JSON.stringify(box))
  assert.ok(await page('document.querySelector("#standalone-input").clientWidth > 110'), 'room to write')
  for (const c of 'del 27') chat.webContents.sendInputEvent({ type: 'char', keyCode: c })
  await waitFor(() => page('document.querySelectorAll(".model-option").length === 1'), 'one hit')
  await key('Return')
  await waitFor(async () => (await trigger()) === 'Model 27|', 'Enter takes the first hit')

  // What could not be saved is said, and the old choice stays.
  await click('.effort-trigger')
  rows = rows.filter((row) => row.id !== 'big')
  await click('.k-select-search')
  await page(`document.querySelector('.model-option[title="OpenAI · big"]').click()`)
  await waitFor(() => page('!document.querySelector(".model-note.problem").classList.contains("hidden")'), 'the problem')
  assert.deepEqual([await isOpen(), await trigger()], [true, 'Model 27|'])
  await key('Escape')

  rows = []
  await pet.webContents.executeJavaScript(`window.bloubPet.updateConfig({ ballSize: 102 })`)
  await waitFor(async () => (await trigger()) === 'Model|', 'no model')
  await click('.effort-trigger')
  await click('.model-list .k-btn')
  await waitFor(() => BrowserWindow.getAllWindows().some((w) => w.webContents.getURL().includes('/settings.html')), 'the settings')
  console.log('PASS search, small window, problems and no model at all')
}
run().then(() => app.exit(0)).catch((e) => { console.error(e); app.exit(1) })
