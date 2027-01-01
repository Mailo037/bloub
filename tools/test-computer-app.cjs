// The whole app uses a real Windows: a message in the chat, the question, mouse and
// keyboard, Bloub's own windows out of the way and back. Only the AI is replaced, by a
// script that reads the screen like a model does.
// Run on Windows, after the build: pnpm exec electron tools/test-computer-app.cjs
// SHOTS=<folder> also saves what the AI sees and what the person sees.
const { app, BrowserWindow, desktopCapturer, globalShortcut, screen, shell } = require('electron')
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
  await files()

  /**
   * Deleting in the Explorer: which files it is about, the way to their folder, and Enter. Here the
   * mouse and the keyboard of the person are real too, they come from a second helper.
   */
  async function files() {
    const person = createHost({ ownPids: [] }) // for a person the bar is a window like any other
    const hand = async (op, args) => {
      for (let tries = 0; ; tries++) {
        await person.call('idle')
        try { return await person.call(op, args) } catch (error) { if (error.code !== 'person' || tries === 5) throw error }
      }
    }
    const clickOnBar = async (selector) => {
      const at = await bar().webContents.executeJavaScript(`(() => { const r = document.querySelector('${selector}').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })()`)
      const { x, y } = bar().getContentBounds()
      const place = screen.dipToScreenPoint({ x: Math.round(x + at.x), y: Math.round(y + at.y) })
      await hand('click', { x: place.x, y: place.y, button: 'left', ms: 300 })
    }
    const folder = path.join(fs.realpathSync.native(os.tmpdir()), `Bloub files ${Date.now()}`)
    const inside = (name) => path.join(folder, name)
    fs.mkdirSync(inside('Holiday pictures'), { recursive: true })
    for (const name of ['report.txt', 'second.txt', 'third.txt', 'fourth.txt']) fs.writeFileSync(inside(name), 'x')
    // In the Tauri version Bloub starts the Explorer itself, or it stays behind the others.
    if (shell.explore) shell.explore(`"${folder}"`)
    else spawn('explorer.exe', [folder], { stdio: 'ignore' })
    const folders = async () => (await witness.call('windows')).windows.filter((window) => window.className === 'CabinetWClass' && /^(?:Bloub files|Holiday pictures)/.test(window.title))
    await until('the Explorer', async () => (await folders()).length === 1)
    await delay(1500)
    const rows = () => bar().webContents.executeJavaScript(`[...document.querySelectorAll('.control-file')].map((e) => e.textContent + '|' + e.title).join()`)
    const offersEnter = () => bar().webContents.executeJavaScript(`!document.getElementById('control-enter').classList.contains('hidden')`)
    const select = (look, name, hold = []) => ['pc_click', { element: number(look, 'listitem', name), hold, note: `selecting ${name}` }]
    const remove = ['pc_key', { keys: 'delete', note: 'deleting it' }]
    const seen = (look) => { console.log(look.split('\n').slice(0, 30).join('\n')) }

    script = [
      () => [['pc_look', {}]],
      (look) => { seen(look); return [select(look, 'report'), select(look, 'second', ['ctrl']), remove] },
      (look, _picture, results) => { console.log(results); return [select(look, 'third'), remove] },
      (look, _picture, results) => { console.log(results); return [select(look, 'fourth'), remove] },
      (look, _picture, results) => { console.log(results); return [select(look, 'Holiday'), remove] },
      (look, _picture, results) => { console.log(results); return [['pc_click', { element: number(look, 'listitem', 'Holiday'), button: 'right', note: 'opening its menu' }]] },
      (look) => { seen(look); return [['pc_click', { element: number(look, '(?:menuitem|button)', 'Delete'), note: 'deleting the folder' }]] },
      (_look, _picture, results) => { console.log(results); return 'Done.' }
    ]
    const work = send('Tidy up')
    await answer('Let Bloub use your PC?', 'control-yes')
    // Two files. A click on the second one shows it in its folder, and both stay selected for Bloub.
    await until('the question', async () => (await barSays())?.startsWith('Delete these 2?'))
    assert.deepEqual((await rows()).split(',').sort(), ['report.txt', 'second.txt'].map((name) => `${name}|${inside(name)}`))
    await until('Enter', offersEnter, 6000)
    await shot('person-files')
    await clickOnBar('.control-file:is([title$="second.txt"])')
    await until('its folder', async () => (await folders()).length === 2)
    const marked = async () => (await witness.call('files', { window: (await witness.call('windows')).active?.id })).items?.[0]?.path === inside('second.txt')
    for (let i = 0; i < 20 && !(await marked()); i++) await delay(250)
    const { active } = await witness.call('windows')
    console.log('      in front now:', JSON.stringify(active), JSON.stringify(await witness.call('files', { window: active.id })))
    assert.equal(active.className, 'CabinetWClass', 'the folder is in front')
    assert.equal((await witness.call('files', { window: active.id })).items[0]?.path, inside('second.txt'), 'with the file marked')
    assert.equal(await offersEnter(), false, 'Enter belongs to the folder now')
    await shot('person-folder')
    await clickOnBar('#control-yes')
    await until('both to be gone', () => !fs.existsSync(inside('report.txt')) && !fs.existsSync(inside('second.txt')))
    console.log('ok   shows which files it deletes, and where they are')

    // Enter allows the next one
    await until('the next question', async () => (await barSays())?.startsWith('Delete this?') && (await rows()).startsWith('third.txt'))
    await until('Enter', offersEnter, 8000)
    await hand('keys', { keys: ['enter'] })
    await until('the file to be gone', () => !fs.existsSync(inside('third.txt')))
    assert.equal((await folders()).length, 2, 'Enter did not open anything')
    console.log('ok   Enter says yes')

    // Not when the person has used the keyboard for something else
    await until('the next question', async () => (await rows()).startsWith('fourth.txt'))
    await until('Enter', offersEnter, 8000)
    await hand('keys', { keys: ['ctrl'] })
    await until('Enter to be free', async () => !(await offersEnter()), 3000)
    assert.equal(globalShortcut.isRegistered('Enter'), false)
    await clickOnBar('#control-no')
    await until('the folder', async () => (await rows()) === `Holiday pictures|${inside('Holiday pictures')}`)
    assert.ok(fs.existsSync(inside('fourth.txt')))
    await delay(600) // a new question does not take clicks right away
    await clickOnBar('.control-file')
    const open = () => until('what is in the folder', async () => { const { active } = await witness.call('windows'); return active.title.startsWith('Holiday pictures') && active })
    const opened = await open()
    await witness.call('arrange', { window: opened.id, action: 'close' })
    await clickOnBar('#control-no')
    assert.ok(fs.existsSync(inside('Holiday pictures')))
    console.log('ok   Enter is free again when the person does something else, and No leaves it')

    // From the menu, which closes when the person goes to look. The yes still counts.
    await until('the question about the menu', async () => (await barSays())?.startsWith('Click "Delete') && (await rows()).startsWith('Holiday pictures'))
    await delay(600)
    await shot('person-menu')
    await clickOnBar('.control-file')
    await open()
    await delay(600)
    await clickOnBar('#control-yes')
    await until('the folder to be gone', () => !fs.existsSync(inside('Holiday pictures')))
    await work
    assert.equal(script.length, 0)
    assert.ok(fs.existsSync(inside('fourth.txt')))
    for (const window of await folders()) await witness.call('arrange', { window: window.id, action: 'close' })
    console.log('ok   a file can be looked at while its menu is open')
  }
}

process.on('unhandledRejection', (error) => { console.error(error); app.exit(1) })
setTimeout(() => { console.error('took too long'); app.exit(1) }, 240000)
main().then(() => app.exit(0), async (error) => { console.error(error); await shot('failed').catch(() => {}); app.exit(1) })
