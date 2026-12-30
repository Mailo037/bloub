// The bar under Bloub: it does what fits, stays where it is and never gets lost.
// Run: pnpm exec electron tools/test-pet-controls.cjs
// SHOTS=<folder> also saves a picture of every state.
const { app, BrowserWindow } = require('electron')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const assert = require('node:assert/strict')

if (process.env.SHOTS) app.commandLine.appendSwitch('force-device-scale-factor', '2')
app.commandLine.appendSwitch('use-fake-device-for-media-stream')
app.commandLine.appendSwitch('use-fake-ui-for-media-stream')
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'bloub-controls-'))
app.setPath('userData', userData)
const history = require('../electron/chat/history.cjs')
const turns = []
const aborted = []
require('../electron/chat/agent.cjs').createChat = () => ({
  runTurn: (parts, emit, chatId) => new Promise((resolve) => {
    history.appendRecord(userData, { role: 'user', parts }, chatId)
    turns.push({ chatId, text: parts.map((p) => p.text).join(''), emit: (ev) => emit({ ...ev, chatId }), finish: () => { emit({ type: 'done', truncated: false, chatId }); resolve() } })
  }),
  runAutopilot: async () => {},
  abort: (chatId) => { aborted.push(chatId) },
  isBusy: () => false, hasPendingTail: () => false, supportsVision: () => false
})
require('../electron/main.cjs')

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
async function waitFor(fn, label) {
  for (let i = 0; i < 200; i++) {
    try { if (await fn()) return } catch { /* page may still be loading */ }
    await delay(25)
  }
  throw new Error(`Timed out: ${label}`)
}

async function run() {
  await app.whenReady()
  let pet
  await waitFor(() => (pet = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith('/index.html'))), 'pet window')
  const page = (js) => pet.webContents.executeJavaScript(js)
  await waitFor(() => page('!!window.__bloubDebug && !!document.querySelector("#send")'), 'controls')
  await page('window.bloubPet.updateConfig({ eventsEnabled: false, globalCursorTracking: false }).then(() => 1)')
  await page(`document.body.style.background = '${process.env.WALL || '#dfe5ea'}'; 1`)
  await delay(process.env.SHOTS ? 2600 : 600)
  pet.focus()
  pet.webContents.focus()

  const key = (keyCode, modifiers = []) => { for (const type of ['keyDown', 'keyUp']) pet.webContents.sendInputEvent({ type, keyCode, modifiers }) }
  const type = async (text) => { for (const c of text) pet.webContents.sendInputEvent({ type: 'char', keyCode: c }); await waitFor(() => page(`document.querySelector('#chat-input').value.endsWith(${JSON.stringify(text)})`), `typed ${text}`) }
  const click = async (selector) => {
    const at = await page(`(() => { const r = document.querySelector('${selector}').getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) } })()`)
    for (const event of ['mouseDown', 'mouseUp']) pet.webContents.sendInputEvent({ type: event, ...at, button: 'left', clickCount: 1 })
    await delay(60)
  }
  const state = () => page(`(() => {
    const seen = (s) => { const e = document.querySelector(s); return !!e && e.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && e.offsetHeight > 0 }
    const bar = document.querySelector('#pet-bar').getBoundingClientRect(), shown = [...document.querySelectorAll('.bar-row')].filter(e => !e.classList.contains('hidden')).map(e => e.id)
    return { action: document.querySelector('#send').dataset.action, row: shown.join(), bar: seen('#pet-bar'), answer: !document.querySelector('#reply').classList.contains('hidden'), grip: document.querySelector('#chat-dock').classList.contains('pet-compact'), top: Math.round(bar.top), height: Math.round(bar.height), focus: document.activeElement.id }
  })()`)
  const shot = async (name) => {
    if (!process.env.SHOTS) return
    await delay(450)
    fs.writeFileSync(path.join(process.env.SHOTS, `${name}.png`), (await pet.webContents.capturePage({ x: 100, y: 180, width: 420, height: 400 })).toPNG())
  }
  const is = async (label, expected) => {
    const now = await state()
    for (const [name, value] of Object.entries(expected)) assert.deepEqual(now[name], value, `${label}: ${name} in ${JSON.stringify(now)}`)
    return now
  }

  // Ready: one bar, a field, talk and the chat window. No dead end, nothing to open first.
  const start = await is('ready', { action: 'voice', row: 'input-row', bar: true, height: 42, answer: false })
  await shot('1-ready')
  await click('#chat-input')
  await is('a click starts typing', { focus: 'chat-input', action: 'voice' })
  await type('Hi')
  await is('text turns talk into send', { action: 'send', height: 42 })
  await shot('2-typing')
  console.log('PASS the right button follows the text')

  // While Bloub answers, the same button stops. The bar stays where it was.
  key('Return')
  await waitFor(() => turns.length === 1, 'first turn')
  assert.equal(turns[0].text, 'Hi')
  await is('answering', { action: 'stop', answer: true, bar: true, top: start.top, focus: 'chat-input' })
  await shot('3-thinking')
  await type('Next')
  key('Return')
  await delay(120)
  assert.equal(turns.length, 1, 'Enter waits until the answer is there')
  turns[0].emit({ type: 'token', text: 'Hello! What can I do for you today?' })
  await shot('4-answering')
  turns[0].finish()
  await waitFor(async () => (await state()).action === 'send', 'the draft can be sent')
  await is('answered', { answer: true, bar: true, top: start.top })
  await shot('5-answered')
  key('Return')
  await waitFor(() => turns.length === 2, 'follow-up')
  assert.equal(turns[1].text, 'Next')
  console.log('PASS a follow-up needs no extra click')

  // Stop, by button and by Esc
  turns[1].emit({ type: 'token', text: 'This is going to be a very long' })
  await waitFor(() => page(`document.querySelector('#reply-body').textContent.includes('very long')`), 'partial answer')
  await click('#send')
  assert.deepEqual(aborted, [turns[1].chatId], 'stop ends exactly this turn')
  turns[1].finish()
  await waitFor(async () => (await state()).action === 'voice', 'stopped')
  await is('stopped', { answer: true, bar: true })
  assert.match(await page(`document.querySelector('#reply-body').textContent`), /very long/, 'what was there stays')
  await click('#chat-input')
  await type('Again')
  key('Return')
  await waitFor(() => turns.length === 3, 'third turn')
  key('Escape')
  await waitFor(() => aborted.length === 2, 'Esc stops')
  await waitFor(async () => (await state()).action === 'voice', 'an unconfirmed stop ends by itself')
  await waitFor(async () => !(await state()).answer, 'an empty answer goes away')
  turns[2].emit({ type: 'token', text: 'too late' })
  turns[2].finish()
  await delay(150)
  await is('late words', { answer: false, action: 'voice', bar: true })
  console.log('PASS stop works from the button and with Esc')

  // Closing the answer keeps the controls. Esc shrinks, the grip brings them back.
  pet.webContents.send('chat:event', { type: 'accepted', chipText: '', attachments: [] })
  pet.webContents.send('chat:event', { type: 'token', text: 'One more.' })
  pet.webContents.send('chat:event', { type: 'done', truncated: false })
  await waitFor(async () => { const s = await state(); return s.answer && s.action === 'voice' }, 'an answer that came by itself')
  await page('document.querySelector("#reply-close").click()')
  await waitFor(async () => !(await state()).answer, 'answer closed')
  await is('closed', { bar: true, grip: false, top: start.top })
  key('Escape')
  await waitFor(async () => (await state()).grip, 'Esc shrinks')
  await shot('6-grip')
  await click('.pet-dock-mini')
  await waitFor(async () => { const s = await state(); return !s.grip && s.bar && s.focus === 'chat-input' }, 'the grip opens and is ready to type')
  console.log('PASS the controls never get lost')

  // Mouse away: a fresh answer stays for reading, an unfinished draft too.
  const move = (x, y) => page(`window.dispatchEvent(new PointerEvent('pointermove', { clientX: ${x}, clientY: ${y} }))`)
  await type('draft')
  await move(5, 5)
  await delay(1900)
  await is('draft', { grip: false })
  await page(`(() => { const i = document.querySelector('#chat-input'); i.value = ''; i.dispatchEvent(new Event('input')); i.blur() })()`)
  pet.webContents.send('chat:event', { type: 'accepted', chipText: '', attachments: [] })
  pet.webContents.send('chat:event', { type: 'token', text: 'Read me.' })
  pet.webContents.send('chat:event', { type: 'done', truncated: false })
  await move(6, 5)
  await delay(1900)
  await is('fresh answer', { answer: true, grip: false })
  await page('document.querySelector("#reply-close").click()')
  await waitFor(async () => (await state()).grip, 'shrinks when nothing is in use')
  await move(310, 420)
  await waitFor(async () => !(await state()).grip, 'opens when the mouse comes close')
  console.log('PASS shrinks only when nothing is in use')

  // Recording and live voice use the same bar.
  pet.webContents.send('chat:ptt-start')
  await waitFor(() => page(`document.querySelector('#mic-row').dataset.state === 'live'`), 'recording')
  await is('recording', { row: 'mic-row', height: 42, top: start.top })
  await shot('7-recording')
  pet.webContents.send('chat:ptt-end')
  await waitFor(async () => (await state()).row === 'input-row', 'back to the field after a message')
  await click('#send')
  await waitFor(async () => (await state()).row === 'voice-row', 'live voice')
  await is('live voice', { bar: true, top: start.top })
  await waitFor(() => page(`document.querySelector('#voice-row').dataset.state === 'error'`), 'no key: says so')
  await shot('8-voice-error')
  key('Escape')
  await waitFor(async () => (await state()).row === 'input-row', 'Esc closes the message')
  await page(`(() => { const r = document.querySelector('#voice-row'); r.dataset.state = 'listening'; r.querySelector('.bar-status').textContent = 'Listening'; r.classList.remove('hidden'); r.querySelector('.voice-mute').classList.remove('hidden'); document.querySelector('#input-row').classList.add('hidden') })()`)
  await shot('9-voice')
  await page(`document.querySelector('#voice-row').classList.add('hidden'); document.querySelector('#input-row').classList.remove('hidden')`)
  console.log('PASS recording and live voice stay in the bar')

  // No outline after clicks, Esc or a focus set by a script. Tab still shows one.
  const outline = () => page(`getComputedStyle(document.activeElement).outlineStyle`)
  key('Escape')
  await waitFor(async () => (await state()).grip, 'Esc shrinks again')
  await move(311, 420)
  await page('document.querySelector("#pet-open-chat").focus()')
  await is('focus from a script', { focus: 'pet-open-chat' })
  assert.equal(await outline(), 'none')
  await page('document.querySelector("#chat-input").focus()')
  key('Tab')
  await waitFor(async () => (await state()).focus !== 'chat-input', 'Tab moves on')
  assert.equal(await outline(), 'solid')
  await click('#chat-input')
  await page('document.querySelector("#pet-open-chat").focus()')
  assert.equal(await outline(), 'none')
  console.log('PASS a focus ring only shows for Tab')

  // Long text grows the bar downwards, buttons stay at the last line.
  await page(`(() => { const i = document.querySelector('#chat-input'); i.focus(); i.value = 'A long message that needs more than one line. '.repeat(3); i.dispatchEvent(new Event('input')) })()`)
  await delay(320)
  await page(`document.querySelector('#chat-input').dispatchEvent(new Event('input'))`)
  const tall = await is('long text', { action: 'send', top: start.top })
  assert.ok(tall.height > 60 && tall.height <= 100, `the bar grows to ${tall.height}`)
  assert.ok(await page(`(() => { const b = document.querySelector('#pet-bar').getBoundingClientRect(), s = document.querySelector('#send').getBoundingClientRect(); return Math.abs(b.bottom - s.bottom - 5) < 1 })()`), 'send stays at the last line')
  await shot('10-long')
  console.log('PASS long text grows the bar')
}
run().then(() => app.exit(0)).catch((error) => { console.error(error); app.exit(1) })
