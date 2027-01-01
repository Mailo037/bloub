// The chat list with real mouse and keyboard input: opening and closing, the
// menu of a row, searching, names, and how long an answer took.
// Run with: npx electron tools/test-chat-list.cjs
const { app, BrowserWindow } = require('electron')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const assert = require('node:assert/strict')
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'bloub-chat-list-'))
app.setPath('userData', userData)
const history = require('../electron/chat/history.cjs')

const now = Date.now()
const text = (t) => ({ role: 'user', parts: [{ type: 'text', text: t }] })
const store = (n, title, records) => {
  const ts = now - n * 6e4
  fs.mkdirSync(path.join(userData, 'chats'), { recursive: true })
  fs.writeFileSync(path.join(userData, 'chats', `chat-${1000 + n}-abcdef.json`), JSON.stringify({
    id: `chat-${1000 + n}-abcdef`, title, autoTitled: true, archived: false, createdAt: ts, updatedAt: ts, records
  }))
}
store(0, 'Shapes', [
  { ...text('Which shapes are there?'), ts: now - 134e3 },
  { role: 'assistant', content: '', toolCalls: [{ id: 't', name: 'fs_read', argsJson: '{"path":"skins.ts"}' }], ts: now - 9e4 },
  { role: 'tool', toolCallId: 't', name: 'fs_read', content: 'x', ts: now - 8e4 },
  { role: 'assistant', content: 'Nineteen.', ts: now }
])
store(1, 'New Chat', [text('What is on at the cinema tonight, and are there tickets?')])
store(2, 'New Chat', [text('\n\n[attached file: numbers.csv]\nMonth;Sum'), text('(system note: tool budget exhausted)')])
for (let n = 3; n < 30; n++) store(n, `Trip number ${n}`, [text('Plan a trip'), { role: 'assistant', content: `First of all pack light. Then take the train to town ${n}. A saffron bun at the station is a must, and so is a walk by the lake.` }])

const turns = []
let busy = ''
require('../electron/chat/agent.cjs').createChat = () => ({
  runTurn: (parts, emit, chatId) => new Promise((resolve) => {
    history.appendRecord(userData, { role: 'user', parts }, chatId)
    busy = chatId
    turns.push({ emit: (ev) => emit({ ...ev, chatId }), resolve })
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
  let pet, chat
  await waitFor(() => (pet = windowAt('/index.html')), 'pet window')
  await waitFor(() => pet.webContents.executeJavaScript('!!document.querySelector("#pet-open-chat")'), 'pet toolbar')

  // The app begins with an empty chat, so go back to the stored one.
  history.setActiveChat(userData, 'chat-1000-abcdef')
  // A question from the bar. The chat window opens while Bloub is already working on it.
  void pet.webContents.executeJavaScript(`void window.bloubPet.sendChat({ text: 'A long question', attachmentIds: [] })`)
  await waitFor(() => turns.length === 1, 'the turn from the bar')
  turns[0].emit({ type: 'tools' }); turns[0].emit({ type: 'note', text: 'Looked around' })
  await delay(2200)
  await pet.webContents.executeJavaScript('window.bloubPet.openChatWindow()')
  await waitFor(() => (chat = windowAt('/chat.html')) && chat.isVisible(), 'chat window')
  chat.setSize(560, 760)
  const page = (js) => chat.webContents.executeJavaScript(js)
  await waitFor(() => page('document.querySelectorAll(".message-row.user").length === 2'), 'the question')
  assert.equal(await page('document.querySelector(".message-missing")'), null, 'not "No answer was received" while Bloub works on it')
  assert.equal(await page('document.querySelector(".working-indicator, .working")?.textContent.length > 0 || !!document.querySelector(".activity.running")'), true)
  turns[0].emit({ type: 'note', text: 'Looked again' }); turns[0].emit({ type: 'token', text: 'and the end.' })
  history.appendRecord(userData, { role: 'assistant', content: 'The beginning, and the end.' }, 'chat-1000-abcdef')
  busy = ''; turns[0].emit({ type: 'done', truncated: false }); turns[0].resolve()
  await waitFor(() => page('!document.querySelector(".activity.running")'), 'the answer')
  assert.match(await page('[...document.querySelectorAll(".assistant-content")].at(-1).textContent'), /^The beginning, and the end/, 'the whole answer')
  const times = await page('[...document.querySelectorAll(".activity-summary")].map((e) => e.textContent)')
  assert.equal(times[0], 'Worked for 2 min')
  assert.match(times[1], /^Worked for ([2-9]|1\d) sec$/, 'counts from the question, not from the opening of the window')
  console.log('PASS an answer says how long it took')

  const middle = (selector, n = 0) => page(`(() => { const b = document.querySelectorAll(${JSON.stringify(selector)})[${n}].getBoundingClientRect(); return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) } })()`)
  const mouse = (type, at) => chat.webContents.sendInputEvent({ type, ...at, button: 'left', clickCount: 1 })
  const click = async (at) => { mouse('mouseMove', at); await delay(300); mouse('mouseDown', at); mouse('mouseUp', at); await delay(60) }
  const type = async (words) => { for (const c of words) chat.webContents.sendInputEvent({ type: 'char', keyCode: c }); await delay(60) }
  const written = (words) => waitFor(() => page(`document.querySelector('#standalone-input').value === ${JSON.stringify(words)}`), `“${words}” in the message field`)
  const isOpen = () => page('!document.querySelector("#history-drawer").classList.contains("hidden")')
  const open = async () => { await click(await middle('#toggle-history-btn')); await waitFor(() => page('document.querySelectorAll(".history-item").length === 30'), 'all chats'); await delay(500) }

  await open()
  assert.equal(await page('document.activeElement.id'), 'history-search-input')
  await click(await middle('#toggle-history-btn'))
  assert.equal(await isOpen(), false)
  await type('a'); await written('a')
  await open()
  await click(await middle('#standalone-input'))
  assert.equal(await isOpen(), false)
  await type('b'); await written('ab')
  await page(`document.querySelector('#standalone-input').value = ''`)
  console.log('PASS the list opens and closes with the mouse, and one can go on writing')

  await open()
  const names = await page('[...document.querySelectorAll(".history-item-title")].slice(0, 4).map((e) => e.textContent)')
  assert.deepEqual(names, ['Shapes', 'What is on at the cinema tonight, and are there tickets?', 'New chat', 'Trip number 3'])
  await click(await middle('.history-item .more', 3))
  assert.equal(await isOpen(), true, 'the list stays')
  await waitFor(() => page('!!document.querySelector(".menu:not(.leaving) .rename")'), 'the menu of the row')
  chat.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' })
  await waitFor(() => page('!document.querySelector(".menu")'), 'closed menu')
  assert.equal(await isOpen(), true)
  console.log('PASS names, and "..." opens the menu of its row')

  // Searching: the card glides to its new height, and the list can be scrolled afterwards.
  const search = (words) => page(`(() => { const i = document.querySelector('#history-search-input'); i.value = ${JSON.stringify(words)}; i.dispatchEvent(new Event('input')) })()`)
  const rows = () => page('[...document.querySelectorAll(".history-item")].map((e) => [e.querySelector(".history-item-title").textContent, e.querySelector(".history-item-meta")?.textContent ?? null])')
  await page(`window.heights = new Set(); (function look() { heights.add(document.querySelector('#history-drawer').offsetHeight); requestAnimationFrame(look) })()`)
  await search('cinema'); await delay(500)
  assert.deepEqual(await rows(), [['What is on at the cinema tonight, and are there tickets?', null]], 'the name shows the word already')
  await search('tickets'); await delay(500)
  assert.match((await rows())[0][1], /tickets\?$/, 'the name is too long to show it')
  assert.ok(await page('heights.size > 4'), 'the height glides')
  await search('saffron'); await delay(500)
  assert.match((await rows())[0][1], /^…\S.{0,12}saffron bun/)
  for (const pause of [230, 245, 255, 265]) {
    for (const words of ['xyzzy', '', 't', 'tr']) { await search(words); await delay(pause) }
    await delay(500)
    assert.equal(await page('getComputedStyle(document.querySelector(".history-list")).overflowY'), 'auto', `can be scrolled after typing with ${pause} ms`)
  }
  await search('cinema'); await delay(400)
  await page(`document.querySelector('#history-search-input').focus()`)
  chat.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Return' })
  chat.webContents.sendInputEvent({ type: 'char', keyCode: '\r' })
  await waitFor(async () => !(await isOpen()), 'opened by Enter')
  await waitFor(() => page('document.querySelector(".chat-title-text").textContent.startsWith("What is on at the cinema")'), 'the same name in the title bar')
  await search('')
  console.log('PASS search')

  // The card ends above the message field, however much is written there.
  await page(`(() => { const i = document.querySelector('#standalone-input'); i.value = 'line\\n'.repeat(8); i.dispatchEvent(new Event('input', { bubbles: true })) })()`)
  await delay(400)
  await open()
  const [card, field] = await page(`[document.querySelector('#history-drawer').getBoundingClientRect().bottom, document.querySelector('.composer-pill').getBoundingClientRect().top]`)
  assert.ok(card < field && card > field - 30, `card ends at ${card}, field starts at ${field}`)
  console.log('PASS the list stays above a long draft')
}
run().then(() => app.exit(0)).catch((e) => { console.error(e); app.exit(1) })
