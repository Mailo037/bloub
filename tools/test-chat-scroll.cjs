// The chat follows its end while an answer is written, until someone goes up:
// with a growing draft, another window size, steps that fold away, and the wheel.
// Run with: npx electron tools/test-chat-scroll.cjs
const { app, BrowserWindow } = require('electron')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const assert = require('node:assert/strict')
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'bloub-chat-scroll-'))
app.setPath('userData', userData)
const history = require('../electron/chat/history.cjs')

let turn = null
let busy = ''
require('../electron/chat/agent.cjs').createChat = () => ({
  runTurn: (parts, emit, chatId) => new Promise((resolve) => {
    history.appendRecord(userData, { role: 'user', parts }, chatId)
    busy = chatId
    turn = { emit: (ev) => emit({ ...ev, chatId }), end: () => { busy = ''; emit({ type: 'done', truncated: false, chatId }); resolve() } }
  }),
  abort: () => {}, isBusy: (id) => (id ? busy === id : !!busy), supportsVision: () => true
})
require('../electron/main.cjs')

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
async function waitFor(fn, label) {
  for (let i = 0; i < 120; i++) { if (await fn()) return; await delay(50) }
  throw new Error(`Timed out waiting for ${label}`)
}
const windowAt = (page) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith(page))

async function run() {
  await app.whenReady()
  await waitFor(() => windowAt('/index.html'), 'the pet')
  const pet = windowAt('/index.html')
  await waitFor(() => pet.webContents.executeJavaScript('!!window.bloubPet'), 'the pet page')
  await pet.webContents.executeJavaScript('window.bloubPet.openChatWindow()')
  await waitFor(() => windowAt('/chat.html')?.isVisible(), 'the chat window')
  const chat = windowAt('/chat.html')
  const evaluate = (js) => chat.webContents.executeJavaScript(js, true)
  await waitFor(() => evaluate('!!document.querySelector("#standalone-input")'), 'the message field')
  await delay(400)

  const size = async (width, height) => { chat.setContentSize(width, height); await delay(350) }
  const place = () => evaluate(`(() => { const m = document.querySelector('#messages-container'); return { top: Math.round(m.scrollTop), left: Math.round(m.scrollHeight - m.scrollTop - m.clientHeight), jump: !document.querySelector('#jump-latest').classList.contains('hidden') } })()`)
  const atEnd = async (what) => { const p = await place(); assert.ok(p.left <= 1 && !p.jump, `${what}: ${JSON.stringify(p)}`) }
  const write = async (rows) => { for (let i = 0; i < rows; i++) { turn.emit({ type: 'token', text: `Row ${i} of the answer.\n\n` }); await delay(20) } await delay(150) }
  const draft = (text) => evaluate(`(() => { const i = document.querySelector('#standalone-input'); i.value = ${JSON.stringify(text)}; i.dispatchEvent(new Event('input')) })()`)
  const ask = async (text) => {
    turn = null
    await draft(text)
    await evaluate(`document.querySelector('#standalone-send-btn').click()`)
    await waitFor(() => turn, 'the turn')
  }
  // The first wheel event of a page may only wake it up.
  const wheel = async (deltaY) => {
    const { x, y } = await evaluate(`(() => { const r = document.querySelector('#messages-container').getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) } })()`)
    chat.webContents.sendInputEvent({ type: 'mouseMove', x, y })
    chat.webContents.sendInputEvent({ type: 'mouseWheel', x, y, deltaX: 0, deltaY, canScroll: true })
    await delay(450)
  }

  await size(460, 680)
  await ask('Tell me something long')
  await write(25)
  assert.ok((await place()).top > 100, 'the answer is longer than the window')
  await atEnd('a new answer')

  // Every letter measures the field, which gives the messages more room for a moment.
  for (const words of ['one row', 'a first row\nand a second one', 'a first row\na second one\nand a third one']) {
    for (const letter of ' now') {
      await draft(words + letter)
      turn.emit({ type: 'token', text: 'word ' })
      await delay(30)
    }
    await write(8)
    await atEnd(`a draft of ${words.split('\n').length} rows`)
  }
  await draft('')
  await delay(200)
  console.log('PASS the chat follows an answer while someone writes a draft')

  await wheel(240)
  const up = await place()
  assert.ok(up.left > 100 && up.jump, `the wheel goes up: ${JSON.stringify(up)}`)
  await write(8)
  assert.equal((await place()).top, up.top, 'who went up stays there')
  await wheel(-9000)
  await write(8)
  await atEnd('back at the end')
  console.log('PASS the wheel leaves the end and comes back to it')

  // In a wide window the column keeps its width, only the room beside it changes.
  await size(800, 600)
  await atEnd('a wide window')
  await size(940, 600)
  await evaluate(`document.querySelector('#messages-container').scrollTop -= 300`)
  await delay(200)
  const high = await place()
  assert.ok(high.jump, 'the button to the end is there in a wider window')
  await write(5)
  assert.equal((await place()).top, high.top, 'a wider window still notices who goes up')
  await evaluate(`document.querySelector('#jump-latest').click()`)
  await waitFor(async () => (await place()).left <= 1, 'the way to the end')
  await write(5)
  await atEnd('after the button')
  turn.end()
  await delay(400)
  console.log('PASS a wider window notices who goes up')

  // The steps fold away when the answer is done, so the text gets shorter.
  await size(460, 680)
  await ask('Look around')
  for (const name of ['fs_list', 'fs_read', 'fs_read', 'fs_list']) { turn.emit({ type: 'note', text: `Used ${name}` }); await delay(60) }
  await write(12)
  turn.end()
  await delay(700)
  await atEnd('a finished answer')
  await size(460, 480)
  await atEnd('a smaller window after an answer with steps')
  console.log('PASS the end stays in sight in a smaller window')

  // The menu of a row belongs to the list. Left alone it could rename a row nobody sees.
  await size(460, 680)
  await evaluate(`document.querySelector('#toggle-history-btn').click()`)
  await waitFor(() => evaluate('!!document.querySelector(".history-item")'), 'the chat list')
  await evaluate(`document.querySelector('.history-item').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 90, clientY: 160 }))`)
  await waitFor(() => evaluate('!!document.querySelector(".menu:not(.leaving) .rename")'), 'the menu')
  await evaluate(`document.querySelector('#new-chat-btn').click()`)
  await waitFor(() => evaluate('document.querySelector("#history-drawer").classList.contains("hidden") && !document.querySelector(".menu:not(.leaving)")'), 'list and menu are gone')
  console.log('PASS the menu closes with the chat list')
}
run().then(() => app.exit(0)).catch((e) => { console.error(e); app.exit(1) })
