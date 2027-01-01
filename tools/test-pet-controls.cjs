// The bar under Bloub: it does what fits, stays where it is and never gets lost.
// Run: pnpm exec electron tools/test-pet-controls.cjs
// SHOTS=<folder> also saves a picture of every state.
const { app, BrowserWindow, ipcMain } = require('electron')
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
  isBusy: () => false, supportsVision: () => false
})
require('../electron/main.cjs')
let heard = 'spoken words', missing = ''
ipcMain.removeHandler('audio:transcribe')
ipcMain.removeHandler('speech:prepare')
ipcMain.handle('speech:prepare', async () => ({ ok: !missing, error: missing }))
ipcMain.handle('audio:transcribe', async () => { await delay(120); return { ok: !!heard, text: heard, error: 'Not heard' } })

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
  const click = async (selector, clicks = 1) => {
    const at = await page(`(() => { const r = document.querySelector('${selector}').getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) } })()`)
    for (let n = 1; n <= clicks; n++) for (const event of ['mouseDown', 'mouseUp']) pet.webContents.sendInputEvent({ type: event, ...at, button: 'left', clickCount: n })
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
  await delay(480) // a click right after the button changed its meaning does nothing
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
  const move = (x, y) => pet.webContents.sendInputEvent({ type: 'mouseMove', x, y })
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
  await delay(1000)
  await is('left alone', { grip: true })
  await page(`window.__moves = []; for (const name of ['pointermove', 'mouseleave']) document.documentElement.addEventListener(name, (e) => __moves.push([name, e.clientX, e.clientY, Math.round(performance.now())].join(' '))); window.bloubPet.onGlobalCursor((p) => __moves.push(['global', p.x, p.y, Math.round(performance.now())].join(' '))); 1`)
  await move(310, 420)
  await waitFor(async () => !(await state()).grip, 'opens when the mouse comes close').catch(async (error) => { console.error((await page('JSON.stringify([document.visibilityState, performance.now(), __moves.slice(0, 40)])'))); throw error })
  console.log('PASS shrinks only when nothing is in use')

  // Things that go wrong easily: clicks that come late or twice, and an answer closed too early.
  await delay(500)
  await click('#chat-input')
  await type('Twice')
  await click('#send', 2)
  await waitFor(() => turns.length === 4, 'sent once')
  assert.equal(aborted.length, 2, 'the second click does not stop what the first one sent')
  await is('sent by mouse', { action: 'stop', row: 'input-row', focus: 'chat-input' })
  turns[3].emit({ type: 'token', text: 'First half, ' })
  await waitFor(() => page(`document.querySelector('#reply-body').textContent.includes('First half')`), 'first half')
  await page('document.querySelector("#reply-close").click()')
  await waitFor(async () => !(await state()).answer, 'closed while it is being written')
  turns[3].emit({ type: 'token', text: 'second half.' })
  await delay(120)
  await is('still closed', { answer: false, action: 'stop' })
  turns[3].finish()
  await waitFor(async () => (await state()).action === 'voice', 'over')
  await click('#send')
  await is('a click that was meant for Stop', { row: 'input-row', answer: false })
  await delay(500)

  // Files dropped while he answers: a new turn, not more of the old one.
  pet.webContents.send('chat:event', { type: 'accepted', chipText: '', attachments: [], chatId: 'a' })
  pet.webContents.send('chat:event', { type: 'token', text: 'Once upon a time ', chatId: 'a' })
  pet.webContents.send('chat:event', { type: 'accepted', chipText: '', attachments: ['f1'], chatId: 'b' })
  pet.webContents.send('chat:event', { type: 'token', text: 'there was', chatId: 'a' })
  pet.webContents.send('chat:event', { type: 'done', truncated: true, chatId: 'a' })
  pet.webContents.send('chat:event', { type: 'token', text: 'This is a text file.', chatId: 'b' })
  await waitFor(() => page(`document.querySelector('#reply-body').textContent === 'This is a text file.'`), 'only the new answer')
  await is('answering about the file', { action: 'stop' })
  // An error right after a tool call must not be wiped by the fade.
  pet.webContents.send('chat:event', { type: 'clear', chatId: 'b' })
  pet.webContents.send('chat:event', { type: 'error', message: 'HTTP 400', chatId: 'b' })
  await delay(450)
  assert.ok(await page(`document.querySelector('#reply-body .error-title').textContent.length > 0`), 'the error can be read')
  await page('document.querySelector("#reply-close").click()')
  // A file nobody can read is worth a word, not something to send.
  pet.webContents.send('chat:event', { type: 'attachments', chips: [{ kind: 'unknown', name: 'thing.xyz', note: 'unsupported file type' }] })
  await waitFor(() => page(`document.querySelector('.note-line')?.textContent.includes('thing.xyz')`), 'says so')
  await is('nothing to send', { action: 'voice' })
  console.log('PASS late clicks, early goodbyes and interruptions do no harm')

  // The desktop beside the bar belongs to the desktop.
  const passes = async (x, y) => {
    let last
    const was = pet.setIgnoreMouseEvents
    pet.setIgnoreMouseEvents = (ignore) => { last = ignore }
    await move(5, 5); await delay(60); await move(x, y); await delay(60)
    pet.setIgnoreMouseEvents = was
    return last !== false
  }
  const edge = await page(`(() => { const b = document.querySelector('#pet-bar').getBoundingClientRect(); return { left: Math.round(b.left), y: Math.round(b.top + b.height / 2) } })()`)
  assert.equal(await passes(edge.left + 30, edge.y), false, 'the bar takes the mouse')
  assert.equal(await passes(edge.left - 25, edge.y), true, 'the space beside it does not')
  console.log('PASS clicks beside the bar reach the desktop')

  // Recording and live voice use the same bar. A draft survives both.
  await move(310, 420)
  await click('#chat-input')
  await type('my draft')
  pet.webContents.send('chat:ptt-start')
  await waitFor(() => page(`document.querySelector('#mic-row').dataset.state === 'live'`), 'recording')
  await is('recording', { row: 'mic-row', height: 42, top: start.top })
  await shot('7-recording')
  key('Escape')
  await waitFor(async () => (await state()).row === 'input-row', 'Esc discards the recording')
  pet.webContents.send('chat:ptt-end')
  await delay(400)
  assert.equal(turns.length, 4, 'nothing was sent')
  await is('after a recording', { focus: 'chat-input', action: 'send' })
  pet.webContents.send('chat:ptt-start')
  await waitFor(() => page(`document.querySelector('#mic-row').dataset.state === 'live'`), 'recording again')
  await delay(900)
  pet.webContents.send('chat:ptt-end')
  await waitFor(() => turns.length === 5, 'the spoken words are sent')
  assert.equal(turns[4].text, 'spoken words')
  assert.equal(await page(`document.querySelector('#chat-input').value`), 'my draft', 'the draft is still there')
  pet.webContents.send('chat:ptt-start')
  await waitFor(() => page(`document.querySelector('.note-line')?.textContent.includes('Wait for the reply')`), 'not while he answers')
  await is('Stop stays in reach', { row: 'input-row', action: 'stop' })
  pet.webContents.send('chat:ptt-end')
  turns[4].finish()
  await waitFor(async () => (await state()).action === 'send', 'done')
  // Without a key or a speech model he says so at once, not after a minute of talking
  missing = 'Bloub needs a speech model first.'
  pet.webContents.send('chat:ptt-start')
  await waitFor(() => page(`[...document.querySelectorAll('.note-line')].some((n) => n.textContent.includes('needs a speech model'))`), 'what is missing')
  await is('nothing is recorded', { row: 'input-row' })
  pet.webContents.send('chat:ptt-end')
  missing = ''
  await page(`(() => { const i = document.querySelector('#chat-input'); i.value = ''; i.dispatchEvent(new Event('input')) })()`)
  await page('document.querySelector("#reply-close").click()')
  await delay(500)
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
  await waitFor(async () => !(await state()).grip, 'opens again')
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
