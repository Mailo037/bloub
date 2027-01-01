// The bar on the screen while Bloub uses the PC: shows the step, asks, stops, and puts
// Bloub's other windows back. The helper for Windows is not needed.
// Run: pnpm exec electron tools/test-computer-bar.cjs
// SHOTS=<folder> also saves a picture of every state.
const { app, BrowserWindow, ipcMain, screen, globalShortcut } = require('electron')
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const { createBar } = require('../electron/computer/bar.cjs')

if (process.env.SHOTS) app.commandLine.appendSwitch('force-device-scale-factor', '2')
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
async function waitFor(fn, label) {
  for (let i = 0; i < 200; i++) {
    if (await fn()) return
    await delay(20)
  }
  throw new Error(`Timed out: ${label}`)
}

async function run() {
  await app.whenReady()
  ipcMain.handle('config:get', () => ({ shape: 'cercle', color: process.env.INK || 'bleu', expression: 'neutre' }))
  const other = new BrowserWindow({ width: 300, height: 300, show: true, alwaysOnTop: true, minimizable: true })
  const pet = new BrowserWindow({ width: 200, height: 200, show: true, alwaysOnTop: true })
  for (const window of [other, pet]) void window.loadURL('data:text/html,') // the Tauri version has no window without a page
  // What the bar does to the other windows
  const calls = []
  for (const [name, window] of Object.entries({ other, pet })) {
    for (const method of ['setContentProtection', 'setAlwaysOnTop', 'setIgnoreMouseEvents', 'minimize', 'restore']) {
      const real = window[method].bind(window)
      window[method] = (...args) => { calls.push(`${name}.${method}(${typeof args[0] === 'boolean' ? args[0] : ''})`); return real(...args) }
    }
  }
  const did = () => calls.splice(0)

  // A test can not press keys for the whole PC, so it calls what the shortcut would call
  const keys = {}
  const shortcuts = {
    register: (key, run) => { keys[key] = run; return globalShortcut.register(key, run) },
    unregister: (key) => { delete keys[key]; globalShortcut.unregister(key) }
  }
  const shown = []
  let stops = 0
  let draft = false // something in Bloub waits for Enter
  const newBar = (loading = 0) => createBar({
    electron: { BrowserWindow, screen, ipcMain, globalShortcut: shortcuts },
    options: (extra) => ({ frame: false, transparent: true, hasShadow: false, backgroundColor: '#00000000', ...extra, webPreferences: { preload: path.join(__dirname, '..', 'electron', 'preload.cjs') } }),
    load: (window, file) => setTimeout(() => window.isDestroyed() || window.loadFile(path.join(__dirname, '..', 'dist-renderer', file)), loading),
    windows: () => ({ pet, others: [other] }),
    petIgnores: () => true,
    onStop: () => { stops++; bar.end() },
    showFile: (file) => shown.push(file),
    drafting: async () => draft
  })
  let bar = newBar()
  const page = (js) => bar.window.webContents.executeJavaScript(js)
  const text = (id) => page(`[...document.querySelectorAll('#${id} > span:not(.leaving)')].map((e) => e.textContent).join()`)
  const click = async (id, count = 1) => {
    const at = await page(`(() => { const r = document.querySelector('${id.startsWith('.') ? id : `#${id}`}').getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) } })()`)
    bar.window.webContents.sendInputEvent({ type: 'mouseMove', ...at })
    for (let clickCount = 1; clickCount <= count; clickCount++) {
      for (const type of ['mouseDown', 'mouseUp']) bar.window.webContents.sendInputEvent({ type, ...at, button: 'left', clickCount })
    }
  }
  const shot = async (name) => {
    if (!process.env.SHOTS) return
    await delay(700)
    await page(`document.documentElement.style.background = '${process.env.WALL || '#9fb4c7'}'; 1`)
    await delay(80)
    fs.writeFileSync(path.join(process.env.SHOTS, `${name}.png`), (await bar.window.webContents.capturePage()).toPNG())
  }
  const fits = async (label) => {
    const over = await page(`(() => { const out = (e) => { const r = e.getBoundingClientRect(); return r.bottom > innerHeight || (e.id === 'control' && r.right > innerWidth) }; return [...document.querySelectorAll('#control, #control *')].filter((e) => e.checkVisibility({ visibilityProperty: true }) && out(e)).map((e) => [e.id || e.className || e.tagName, Math.round(e.getBoundingClientRect().bottom), innerWidth, innerHeight].join(' ')) })()`)
    assert.deepEqual(over, [], `${label} fits into its window`)
  }

  // Allowed without a question: the first step is shown, also while the page still loads
  bar.begin()
  bar.status('work', 'opening Notepad')
  await waitFor(async () => bar.window?.isVisible() && (await text('control-note')) === 'opening Notepad', 'the first step')
  bar.end()
  await waitFor(() => !bar.window.isVisible(), 'gone')
  bar.window.destroy()

  // Over before the page was there
  bar = newBar()
  bar.begin()
  bar.end()
  await delay(900)
  assert.equal(bar.window.isVisible(), false, 'it does not come late')
  bar.window.destroy()

  // Its window closes before the page was there, so nobody saw the question
  bar = newBar(3000)
  const unseen = bar.ask({ title: 'Let Bloub use your PC?', yes: 'Allow', no: 'No', ms: 5000 })
  await waitFor(() => bar.window, 'its window')
  bar.window.destroy()
  assert.equal(await unseen, null)

  // The page comes very late. Until then Enter says yes to nothing.
  bar = newBar(4600)
  const seen = { rest: 60000, last: 1, x: 5, y: 5, window: 7 }
  const late = bar.ask({ title: 'Delete this?', yes: 'Allow', no: 'No', ms: 9000, window: 7, hands: async () => ({ ...seen }) })
  await delay(4500)
  assert.equal(keys.Enter, undefined)
  await waitFor(async () => (await text('control-title')) === 'Delete this?', 'the question, although late')
  await waitFor(() => keys.Enter, 'and then Enter')
  await click('control-no')
  assert.equal(await late, false)
  bar.window.destroy()

  // The first question
  bar = newBar()
  const first = bar.ask({ title: 'Let Bloub use your PC?', detail: 'opening Notepad to write your list', yes: 'Allow', no: 'No', ms: 5000 })
  await waitFor(() => bar.window?.isVisible(), 'the bar appears')
  await waitFor(async () => (await text('control-title')) === 'Let Bloub use your PC?', 'the question')
  assert.equal(await text('control-note'), 'opening Notepad to write your list')
  assert.equal(bar.window.isFocusable(), false, 'it never takes the focus')
  await shot('ask')
  await delay(600)
  await click('control-yes')
  assert.equal(await first, true)

  // At work
  did()
  bar.begin()
  assert.deepEqual(did().sort(), ['other.setAlwaysOnTop(false)', 'other.setContentProtection(true)', 'pet.setContentProtection(true)'])
  bar.status('work', 'writing the list')
  await waitFor(async () => (await text('control-note')) === 'writing the list', 'the step')
  assert.equal(await text('control-title'), 'Bloub is using your PC')
  await fits('the pill')
  await shot('work')
  await bar.passThrough(true)
  assert.ok(did().includes('pet.setIgnoreMouseEvents(true)'))
  await bar.passThrough(false)
  bar.status('wait')
  await waitFor(async () => (await text('control-title')) === 'You have the mouse', 'waiting')
  await shot('wait')
  bar.status('work')
  await waitFor(async () => (await text('control-note')) === 'writing the list', 'the step is there again')

  // A question in between, with long words from the model
  const long = 'This sends the mail to everyone in the list, with the numbers of this month and a very long explanation that goes on and on, much longer than anybody would want to read in such a small window. '.repeat(3)
  const tooSoon = page(`new Promise((resolve) => {
    const timer = setInterval(() => {
      if (!document.getElementById('control').classList.contains('asking')) return
      clearInterval(timer)
      document.getElementById('control-yes').click()
      resolve()
    }, 4)
  })`)
  const second = bar.ask({ title: 'Click “Send to all people in the list”?', detail: 'In Inbox - someone@example.com - Mail', said: long, yes: 'Allow', no: 'No', ms: 5000 })
  await waitFor(async () => (await text('control-title')).startsWith('Click'), 'second question')
  await tooSoon
  await delay(700)
  assert.ok((await text('control-title')).startsWith('Click'), 'a click right after the question appeared does not answer it')
  await fits('a long question')
  await shot('ask-long')
  await click('control-no')
  assert.equal(await second, false)
  await waitFor(async () => (await text('control-title')) === 'Bloub is using your PC', 'back at work')

  // The text that will be sent can be read, all of it
  const message = 'Hi everyone, here are the numbers of this month.\nSee you on Monday!'
  const send = bar.ask({ title: 'Send this?', detail: 'In (3) Inbox - someone@example.com - Mail - Browser', text: message, said: 'Sends the mail to the whole team', yes: 'Allow', no: 'No', ms: 5000 })
  await waitFor(async () => (await page(`document.getElementById('control-text').textContent`)) === message, 'the text')
  assert.equal(await page(`document.getElementById('control-long').checkVisibility()`), false)
  await shot('ask-text')
  bar.window.webContents.send('control:state', { view: 'ask', id: 98, items: [], title: 'Send this?', detail: 'In Mail', text: 'All of this goes out. '.repeat(60), said: long, yes: 'Allow', no: 'No' })
  const fade = (side) => page(`parseFloat(getComputedStyle(document.getElementById('control-text')).getPropertyValue('--fade-${side}'))`)
  await waitFor(async () => (await fade('bottom')) === 20, 'the lower edge fades, because there is more')
  assert.equal(await fade('top'), 0, 'the upper edge does not')
  await delay(500)
  await fits('the longest question')
  await shot('ask-text-long')
  assert.equal(await page(`(() => { const e = document.getElementById('control-text'); e.scrollTop = 9999; return e.scrollTop > 100 })()`), true, 'it scrolls')
  await waitFor(async () => (await fade('top')) === 20 && (await fade('bottom')) === 0, 'now the upper edge fades')
  await shot('ask-text-end')
  bar.window.webContents.send('control:state', { view: 'ask', id: 99, title: 'Send this?', detail: 'In Mail', text: 'Short', cut: true, items: [], said: '', risky: true, yes: 'Allow', no: 'No' })
  await waitFor(() => page(`document.getElementById('control-long').checkVisibility()`), 'the hint that this is not all of it')
  assert.equal(await page(`document.getElementById('control-yes').classList.contains('danger') && !!document.querySelector('#control-title > .risky:not(.leaving) > svg')`), true, 'red, with a sign, when something is gone afterwards')
  void send
  bar.end()
  assert.equal(await send, false)
  await waitFor(() => !bar.window.isVisible(), 'closed')
  bar.begin()

  // What it is about, with the way there
  const files = (...names) => names.map((name) => ({ name, path: `C:\\Users\\Me\\Documents\\${name}`, folder: !/\.\w+$/.test(name) }))
  const rows = () => page(`[...document.querySelectorAll('.control-file')].map((e) => e.tagName + ' ' + e.textContent + ' ' + e.title).join()`)
  const rest = { rest: 60000, last: 1, x: 5, y: 5, key: false, button: false, enter: false, window: 7, own: false }
  let hand = { ...rest }
  const remove = (more = {}) => {
    hand = { ...rest }
    return bar.ask({ title: 'Delete this?', detail: 'In Documents - File Explorer', items: files('Holiday pictures 2026'), said: 'Deletes the old folder', risky: true, yes: 'Allow', no: 'No', ms: 5000, window: 7, hands: async () => ({ ...hand }), ...more })
  }
  const hint = () => page(`getComputedStyle(document.getElementById('control-enter')).opacity`)
  const showsHint = (on) => waitFor(async () => (await hint()) === (on ? '1' : '0'), on ? 'Enter is offered' : 'Enter is not offered any more')

  const folder = remove()
  await waitFor(async () => (await rows()) === 'BUTTON Holiday pictures 2026 C:\\Users\\Me\\Documents\\Holiday pictures 2026', 'the folder')
  assert.equal(await hint(), '0', 'Enter does not count right away')
  assert.equal(keys.Enter, undefined)
  await showsHint(true)
  await fits('a question about a folder')
  await shot('ask-risky')
  globalShortcut.unregisterAll()
  bar.keepShortcuts()
  assert.ok(globalShortcut.isRegistered('Enter'))
  await click('.control-file', 2)
  await waitFor(() => shown.length > 0, 'the folder opens')
  await delay(200)
  assert.deepEqual(shown.splice(0), ['C:\\Users\\Me\\Documents\\Holiday pictures 2026'], 'once, also with a double click')
  await showsHint(false)
  assert.equal(globalShortcut.isRegistered('Enter'), false, 'Enter belongs to the folder then')
  await click('control-yes')
  assert.equal(await folder, true)

  // Enter allows it, once the key is up again
  const entered = remove({ items: [...files('report.docx', 'Numbers for the whole year with a name that is much too long for one line.xlsx', 'Old'), { name: 'Camera', path: '', folder: true }], more: 12, title: 'Delete these 16?', said: 'Clears out what you no longer need' })
  await showsHint(true)
  assert.match(await rows(), /^BUTTON report\.docx .*,DIV Camera $/)
  assert.equal(await page(`document.querySelector('.control-others').textContent`), 'and 12 more')
  await fits('a question about many files')
  await shot('ask-files')
  hand = { ...rest, last: 2, enter: true }
  keys.Enter()
  let open = true
  void entered.then(() => { open = false })
  await delay(500)
  assert.ok(open && globalShortcut.isRegistered('Enter'), 'a key that stays down does not go on to the window behind')
  hand = { ...rest, last: 3 }
  assert.equal(await entered, true)
  assert.equal(globalShortcut.isRegistered('Enter'), false)

  // It belongs to whatever else the person does
  for (const [what, change] of [['types', { key: true }], ['types fast', { last: 2 }], ['clicks', { button: true }], ['goes to another window', { window: 8 }], ['was in another window', { window: 8 }]]) {
    const question = remove()
    bar.window.webContents.sendInputEvent({ type: 'mouseMove', x: 5, y: 370 }) // beside the bar
    if (what === 'was in another window') hand = { ...rest, ...change }
    else {
      await showsHint(true)
      hand = { ...rest, ...change }
    }
    await showsHint(false)
    hand = { ...rest }
    await delay(700)
    assert.equal(keys.Enter, undefined, `Enter does not count once the person ${what}`)
    await click('control-no')
    assert.equal(await question, false)
  }
  // Moving the mouse to the bar and clicking there is nothing else
  const near = remove({ first: true })
  hand = { ...rest, own: true }
  await showsHint(true)
  hand = { ...hand, last: 2, x: 90 }
  await delay(200)
  await page('window.bloubPet.hoverControl(true)') // the real mouse of this PC is somewhere else
  await delay(200)
  hand = { ...hand, last: 3, button: true }
  await delay(300)
  assert.equal(await hint(), '1')
  await click('control-no')
  assert.equal(await near, false)
  assert.equal(shown.length, 0)
  // Whoever has just answered one question can answer the next one with Enter too. When that comes
  // too early nobody gets it, least of all the file in the window behind.
  const next = remove({ rest: 0 })
  hand = { ...rest, rest: 900 }
  await waitFor(() => keys.Enter, 'Enter is taken')
  hand = { ...hand, last: 2, enter: true }
  keys.Enter()
  await delay(150)
  hand = { ...hand, last: 3, enter: false }
  assert.ok(await page(`document.getElementById('control-enter').classList.contains('hidden')`), 'the question can be read first')
  await showsHint(true)
  assert.ok(bar.busy, 'the early one is no answer')
  hand = { ...hand, last: 4, enter: true }
  keys.Enter()
  hand = { ...hand, last: 5, enter: false }
  assert.equal(await next, true)
  // Somebody who was busy in another window gets more time
  const busy = remove({ rest: 3000 })
  hand = { ...rest, rest: 1500 }
  await delay(1000)
  assert.equal(keys.Enter, undefined)
  await showsHint(true)
  await click('control-no')
  assert.equal(await busy, false)

  // A half-written message, also when it was begun after the question came
  const drafted = remove({ drafts: true, rest: 1500 })
  hand = { ...rest, rest: 0 }
  await delay(500)
  draft = true
  await delay(1700)
  assert.equal(keys.Enter, undefined, 'Enter would send the message')
  await click('control-no')
  assert.equal(await drafted, false)
  draft = false
  // Or a helper that does not say any more what the hands do
  let answers = true
  const silent = remove({ hands: () => (answers ? Promise.resolve({ ...rest }) : new Promise(() => {})) })
  await showsHint(true)
  answers = false
  await showsHint(false)
  assert.equal(keys.Enter, undefined)
  await click('control-no')
  assert.equal(await silent, false)

  // Nobody answers
  assert.equal(await bar.ask({ title: 'Anyone there?', yes: 'Allow', no: 'No', ms: 120 }), null)

  // Out of the way, and back at the end
  did()
  await bar.stepAside()
  assert.ok(did().includes('other.minimize()'))
  await click('control-stop')
  await waitFor(() => stops === 1, 'Stop')
  const end = did()
  assert.ok(end.includes('other.setAlwaysOnTop(true)') && end.includes('other.setContentProtection(false)') && end.includes('pet.setContentProtection(false)'), end.join())
  assert.equal(bar.busy, false)
  await waitFor(() => !bar.window.isVisible(), 'the bar goes away')

  // Stop while a question is open
  const stop = new AbortController()
  const third = bar.ask({ title: 'Still there?', yes: 'Allow', no: 'No', signal: stop.signal, ms: 5000 })
  await waitFor(() => bar.busy, 'third question')
  stop.abort()
  assert.equal(await third, false)
  await waitFor(() => !bar.window.isVisible(), 'gone again')

  // Looking without using the PC hides Bloub only for the picture
  did()
  await bar.hidden(async () => assert.deepEqual(did(), ['pet.setContentProtection(true)', 'other.setContentProtection(true)']))
  assert.deepEqual(did(), ['pet.setContentProtection(false)', 'other.setContentProtection(false)'])

  // A crash of its page ends the work, and the next question gets a new one
  const page1 = bar.window.webContents.id
  bar.begin()
  await waitFor(() => bar.window?.isVisible(), 'at work once more')
  bar.window.webContents.forcefullyCrashRenderer()
  await waitFor(() => stops === 2 && !bar.window, 'stopped by the crash')
  assert.equal(bar.busy, false)
  const again = bar.ask({ title: 'Back?', yes: 'Allow', no: 'No', ms: 5000 })
  await waitFor(async () => bar.window && bar.window.webContents.id !== page1 && (await text('control-title')) === 'Back?', 'a new page')
  await delay(600)
  await click('control-yes')
  assert.equal(await again, true)
  console.log('The bar works.')
}

run().then(() => app.exit(0), (error) => { console.error(error); app.exit(1) })
