// The whole app uses a real Windows: a message in the chat, the question, mouse and
// keyboard, Bloub's own windows out of the way and back. Only the AI is replaced, by a
// script that reads the screen like a model does.
// Run on Windows, after the build: pnpm exec electron tools/test-computer-app.cjs
// SHOTS=<folder> also saves what the AI sees and what the person sees.
const { app, BrowserWindow, desktopCapturer, globalShortcut, screen } = require('electron')
const { spawn } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const assert = require('node:assert/strict')
const { createHost } = require('../electron/computer/host.cjs')

if (process.platform !== 'win32') {
  console.log('skipped: this test needs Windows')
  process.exit(0)
}

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'bloub-app-'))
app.setPath('userData', userData)
fs.writeFileSync(path.join(userData, 'bloub-pet.config.json'), JSON.stringify({ color: 'bleu', eventsEnabled: false, chat: { toolsEnabled: true, model: 'gpt-4o', pcControl: 'ask', shellEnabled: true } })) // the practice window belongs to PowerShell
const provider = require('../electron/chat/provider.cjs')
let script = []
const looks = []
provider.streamChat = async (_cfg, request, signal, emit) => {
  const last = request.messages.filter((message) => typeof message.content === 'string' && message.content.includes('<screen>')).at(-1)?.content ?? ''
  const picture = request.messages.flatMap((message) => (Array.isArray(message.content) ? message.content : [])).find((part) => part.type === 'image')
  if (last) looks.push(last)
  if (picture && process.env.SHOTS) fs.writeFileSync(path.join(process.env.SHOTS, `ai-${String(looks.length).padStart(2, '0')}.jpg`), Buffer.from(picture.data, 'base64'))
  const next = script.shift()
  if (!next) return emit({ type: 'token', text: 'Nothing left to do.' })
  // The agent turns an error into a message in the chat, so it is said here.
  const step = await Promise.resolve().then(() => next(last, picture, request.messages.filter((message) => message.role === 'tool').slice(-2).map((message) => message.content.split('\n')[0]))).catch((error) => { console.error(error); throw error })
  if (typeof step === 'string') emit({ type: 'token', text: step })
  else step.forEach(([name, args], i) => emit({ type: 'tool_call', id: `c${looks.length}-${i}-${Date.now()}`, name, argsJson: JSON.stringify(args) }))
}
require('../electron/main.cjs')

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
async function until(what, check, ms = 20000) {
  const end = Date.now() + ms
  for (;;) {
    try { const value = await check(); if (value) return value } catch { /* not there yet */ }
    if (Date.now() > end) throw new Error(`waited for ${what}. Last look:\n${looks.at(-1) ?? 'none'}`)
    await delay(60)
  }
}
const windowOf = (page) => BrowserWindow.getAllWindows().find((window) => window.webContents.getURL().endsWith(`/${page}.html`))
/** What a person sees, the bar included. It hides from pictures only. */
async function shot(name) {
  if (!process.env.SHOTS) return
  const all = BrowserWindow.getAllWindows()
  for (const window of all) window.setContentProtection(false)
  await delay(700)
  const { size, scaleFactor } = screen.getPrimaryDisplay()
  const [source] = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: size.width * scaleFactor, height: size.height * scaleFactor } })
  fs.writeFileSync(path.join(process.env.SHOTS, `${name}.png`), source.thumbnail.toPNG())
  for (const window of all) if (!window.isDestroyed()) window.setContentProtection(true)
}
/** The number of an element, as the model reads it. */
const number = (look, type, name) => {
  const found = new RegExp(`\\[(\\d+)\\] ${type} "${name}`).exec(look)
  assert.ok(found, `${type} ${name} in\n${look}`)
  return Number(found[1])
}
const wordsOf = (look, name) => look.split('\n').find((line) => line.includes(`"${name}`)) ?? ''

async function main() {
  await app.whenReady()
  const pet = await until('the pet', () => windowOf('index'))
  await until('the page', () => pet.webContents.executeJavaScript('!!window.__bloubDebug'))
  const form = spawn('powershell.exe', ['-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'computer-test-window.ps1'), 'Practice'], { stdio: 'ignore' })
  await pet.webContents.executeJavaScript('window.bloubPet.openChatWindow()')
  const chat = await until('the chat', () => { const window = windowOf('chat'); return window?.isVisible() && window })
  const send = (text) => chat.webContents.executeJavaScript(`window.bloubPet.sendChat({ text: ${JSON.stringify(text)}, attachmentIds: [], chatId: 'practice' })`)
  const bar = () => windowOf('control')
  const barSays = async () => bar()?.isVisible() && bar().webContents.executeJavaScript(`[...document.querySelectorAll('.control-line > span:not(.leaving)')].map((e) => e.textContent).join(' | ')`)
  const press = async (id) => {
    const at = await bar().webContents.executeJavaScript(`(() => { const r = document.getElementById('${id}').getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) } })()`)
    for (const type of ['mouseDown', 'mouseUp']) bar().webContents.sendInputEvent({ type, ...at, button: 'left', clickCount: 1 })
  }
  const answer = async (question, id) => {
    await until(`the question ${question}`, async () => (await barSays())?.startsWith(question))
    await delay(600)
    await press(id)
  }
  await delay(2500) // the practice window opens

  // The chat lies right over the practice window, as it does on a small screen.
  const middle = screen.getPrimaryDisplay().workArea
  chat.setBounds({ x: Math.round(middle.x + middle.width / 2 - 250), y: Math.round(middle.y + middle.height / 2 - 250), width: 500, height: 500 })
  const place = chat.getBounds()

  const witness = createHost() // looks from outside
  let onTop = null
  script = [
    () => [['pc_look', {}]],
    (look) => {
      assert.match(look, /"Practice"/)
      const id = /(w\d+) "Practice"/.exec(look)[1]
      return [['pc_window', { window: id, action: 'front', note: 'going to the practice window' }]]
    },
    (look, picture) => {
      assert.ok(picture, 'the model gets a picture')
      onTop = chat.isAlwaysOnTop()
      return [
        ['pc_type', { element: number(look, 'edit', 'Name'), text: 'Grüße von Bloub', clear: true, note: 'filling in the name' }],
        ['pc_type', { element: number(look, 'document', 'Notes'), text: 'milk\neggs', note: 'writing the list' }],
        ['pc_click', { element: number(look, 'checkbox', 'Remember me'), note: 'ticking the box' }],
        ['pc_click', { element: number(look, 'button', 'Save'), note: 'saving' }]
      ]
    },
    async (look) => {
      assert.match(wordsOf(look, 'Name'), /Grüße von Bloub/)
      assert.match(wordsOf(look, 'Notes'), /milk eggs/)
      assert.match(look, /"Saved 1"/)
      // Practice was in front already, so nothing else would have brought it over the chat.
      const { x, y, height } = chat.getBounds()
      const { own, window } = await witness.call('at', screen.dipToScreenPoint({ x: x + 40, y: y + height - 100 }))
      assert.deepEqual([own, window.title], [false, 'Practice'], 'the chat is behind the window Bloub works in')
      await shot('person-working')
      return 'It is all filled in and saved.'
    }
  ]
  const first = send('Fill in the form and save it')
  await until('the question', async () => (await barSays())?.startsWith('Let Bloub use your PC?'))
  await shot('person-question')
  await answer('Let Bloub use your PC?', 'control-yes')
  await until('control', () => globalShortcut.isRegistered('Escape'))
  console.log('ok   asks before it starts, and Esc stops it')
  await first
  assert.equal(script.length, 0, 'all steps were taken')
  assert.equal(onTop, false, 'the chat does not lie over other windows meanwhile')
  assert.deepEqual([chat.isAlwaysOnTop(), chat.isVisible(), chat.isMinimized()], [true, true, false], 'the chat is back')
  assert.deepEqual(chat.getBounds(), place, 'where it was')
  assert.equal(globalShortcut.isRegistered('Escape'), false, 'Esc belongs to the other programs again')
  await until('the bar to go', () => !bar().isVisible())
  console.log('ok   filled in the form under the chat window')

  // Stop in the middle of a long text
  script = [
    () => [['pc_look', {}]],
    (look) => [['pc_type', { element: number(look, 'document', 'Notes'), text: 'word '.repeat(1200), clear: true, note: 'writing a long text' }]],
    () => 'must never be said'
  ]
  const second = send('Write a very long text')
  await answer('Let Bloub use your PC?', 'control-yes')
  await until('the writing', async () => (await barSays())?.includes('riting a long text'))
  await delay(1200)
  const from = Date.now()
  await press('control-stop')
  await second
  assert.ok(Date.now() - from < 1500, `Stop took ${Date.now() - from} ms`)
  assert.equal(script.length, 1, 'nothing after Stop')
  console.log(`ok   Stop ends it (${Date.now() - from} ms)`)

  // No
  script = [() => [['pc_look', {}]], () => [['pc_open', { app: 'Notepad', note: 'opening Notepad' }]], () => 'Okay, I leave it.']
  const third = send('Open Notepad')
  await answer('Let Bloub use your PC?', 'control-no')
  await third
  assert.equal(script.length, 0)
  console.log('ok   No means no')

  // An app from the Start menu
  script = [
    () => [['pc_open', { app: 'Notepad', note: 'opening Notepad' }]],
    (look) => { assert.match(look, /Window in front: w\d+ "[^"]*Notepad/); return [['pc_type', { text: 'Hello from Bloub', note: 'writing' }]] },
    async (look) => { assert.match(look, /Hello from Bloub/); await shot('person-notepad'); return 'Done.' }
  ]
  const fourth = send('Open Notepad and say hello')
  await answer('Let Bloub use your PC?', 'control-yes')
  await fourth
  assert.equal(script.length, 0)
  console.log('ok   opens Notepad and writes')

  // Several steps in one go, and what happens in between: Notepad asks whether to save before
  // it gives a new page, and the text must not answer that. Then the Start menu.
  script = [
    () => [['pc_look', {}]],
    (look) => { assert.match(look, /Window in front: w\d+ "[^"]*Notepad/); return [['pc_key', { keys: 'ctrl+n', note: 'a new page' }], ['pc_type', { text: 'Second page', note: 'writing' }]] },
    (look, _picture, results) => {
      assert.match(results[1], /button "Save", not in a text field/)
      return [['pc_click', { element: number(look, 'button', "Don't Save"), note: 'a fresh page' }], ['pc_type', { text: 'Second page', note: 'writing' }]]
    },
    (look) => { assert.match(look, /"Second page"/); return [['pc_key', { keys: 'win', note: 'the Start menu' }], ['pc_type', { text: 'calc', note: 'searching' }]] },
    async (look, _picture, results) => { console.log(results.join('\n')); console.log(look.split('\n').slice(0, 12).join('\n')); await shot('person-start'); return [['pc_key', { keys: 'esc' }]] },
    () => 'Done.'
  ]
  const fifth = send('Write on a new page')
  await answer('Let Bloub use your PC?', 'control-yes')
  await answer('Click "Don\'t Save"?', 'control-yes')
  await fifth
  assert.equal(script.length, 0)
  console.log('ok   text goes to the window that is in front now')
  form.kill()
}

process.on('unhandledRejection', (error) => { console.error(error); app.exit(1) })
setTimeout(() => { console.error('took too long'); app.exit(1) }, 150000)
main().then(() => app.exit(0), async (error) => { console.error(error); await shot('failed').catch(() => {}); app.exit(1) })
