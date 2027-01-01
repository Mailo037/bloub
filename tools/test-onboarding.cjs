// The introduction: when it comes up, every step, connecting an AI, the tasks and the jumps.
// pnpm run build && pnpm exec electron tools/test-onboarding.cjs
// Isolated profiles, no real key, no network.
const { app, BrowserWindow, ipcMain, safeStorage, systemPreferences } = require('electron')
const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const profiles = []
const newProfile = () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'bloub-onboarding-'))
  profiles.push(folder)
  return folder
}
const configFile = (profile) => path.join(profile, 'bloub-pet.config.json')
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
async function until(check, label) {
  for (let i = 0; i < 160; i++) {
    const result = await check()
    if (result) return result
    await wait(50)
  }
  throw new Error(`Timed out: ${label}`)
}

/* ------------------------------------------------------------ the places */

const { cardBounds, onCard, besideCard, jump, BODY, MIDDLE } = require('../electron/onboarding.cjs')

function testPlaces() {
  const areas = [[1920, 1040], [1366, 720], [1093, 566], [2560, 1400]].map(([width, height]) => ({ x: 0, y: 0, width, height }))
  areas.push({ x: -1920, y: 200, width: 1920, height: 1040 })
  for (const area of areas) for (const ball of [100, 200, 420]) {
    const card = cardBounds(area, ball)
    const [, y] = onCard(card, ball)
    const head = y + MIDDLE - BODY * Math.min(ball, 200)
    // Electron ignores a size that is not a whole number
    assert(Object.values(card).every(Number.isInteger), JSON.stringify(card))
    assert(head >= area.y, `his head is on the screen: ${head}`)
    assert(card.y + card.height <= area.y + area.height && card.height > 300, `the card is on the screen: ${JSON.stringify(card)}`)
    // At home behind the card he would not be seen
    const middle = [card.x + card.width / 2 - MIDDLE, card.y + card.height / 2 - MIDDLE]
    if (area.width >= 1366) {
      const x = besideCard(card, middle, area)[0] + MIDDLE
      assert(x - 160 >= card.x + card.width || x + 160 <= card.x, `beside the card: ${x}`)
    }
  }
  assert.deepEqual(besideCard({ x: 700, y: 300, width: 480, height: 520 }, [1470, 324], areas[0]), [1470, 324])

  const from = [650, -27], to = [1470, 324]
  const way = Array.from({ length: 61 }, (_, i) => jump(from, to, 140, i / 60))
  assert.deepEqual([way[0], way.at(-1)], [from, to])
  assert(Math.min(...way.map(([, y]) => y)) < from[1] - 10, 'up first')
  // Electron stops with an error at -0
  const slow = Array.from({ length: 5000 }, (_, i) => jump(from, to, 140, i / 5000))
  assert(!slow.flat().some((v) => Object.is(v, -0)), 'no -0 on the way')
  const steps = way.slice(1).map(([x, y], i) => Math.hypot(x - way[i][0], y - way[i][1]))
  assert(Math.max(...steps) < 40, 'no jumps on the way')
  console.log('PASS card and Bloub fit on every screen, the way is a curve')
}

/* ------------------------------------------- the app, started like people do */

/** Starts Bloub with this profile and returns the names of its windows. */
async function windowsOf(profile) {
  const bloub = spawn(process.execPath, ['--no-sandbox', `--user-data-dir=${profile}`, '--remote-debugging-port=0', path.join(__dirname, '..')],
    { stdio: 'ignore', env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined } })
  try {
    const port = await until(() => {
      try { return fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0] } catch { return '' }
    }, 'Bloub starts')
    const pages = async () => {
      const list = await fetch(`http://127.0.0.1:${port}/json/list`).then((res) => res.json(), () => [])
      return list.map(({ url }) => url.split('/').pop())
    }
    await until(async () => (await pages()).includes('index.html'), 'the pet window')
    await wait(500)
    return await pages()
  } finally {
    bloub.kill()
    await new Promise((resolve) => (bloub.exitCode !== null || bloub.signalCode ? resolve() : bloub.once('exit', resolve)))
  }
}

async function testStart() {
  const known = newProfile()
  fs.writeFileSync(configFile(known), JSON.stringify({ color: 'bleu' }))
  const [first, later] = await Promise.all([windowsOf(newProfile()), windowsOf(known)])
  assert(first.includes('onboarding.html'), `the first start shows it: ${first}`)
  assert(!later.includes('onboarding.html'), `an update does not: ${later}`)
  console.log('PASS comes up on the first start only')
}

/* ---------------------------------------------------------- all the steps */

async function testSteps() {
  const profile = app.getPath('userData')
  const page = (name) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith(name))
  const pet = await until(() => page('/index.html'), 'the pet window')
  let card = await until(() => page('/onboarding.html'), 'the card')
  const errors = []
  for (const win of [pet, card]) win.webContents.on('console-message', (_event, level, message) => { if (level === 3) errors.push(message) })
  const run = (code) => card.webContents.executeJavaScript(code)
  const click = (selector) => run(`document.querySelector(${JSON.stringify(selector)}).click()`)
  const text = (selector) => run(`document.querySelector(${JSON.stringify(selector)}).textContent`)
  const step = () => run(`document.querySelector('.step:not(.hidden)')?.dataset.step`)
  const saved = async () => { await wait(400); return JSON.parse(fs.readFileSync(configFile(profile), 'utf8')) }
  const place = () => pet.webContents.executeJavaScript(`document.body.classList.contains('on-card')`)
  const onTheCard = () => { const [x, y] = pet.getPosition(); const [cx, cy] = onCard(card.getBounds(), 200); return Math.hypot(x - cx, y - cy) < 3 }
  const key = async (keyCode) => { for (const type of ['keyDown', 'char', 'keyUp']) card.webContents.sendInputEvent({ type, keyCode }); await wait(30) }

  await until(step, 'the first step')
  assert.equal(await step(), 'hello')
  assert(onTheCard() && await place(), 'he stands on the card')
  assert.equal(await run(`document.getElementById('back').inert`), true)
  await key('Escape')
  assert.equal(await step(), 'hello', 'Esc never closes it')
  await run(`for (let i = 0; i < 9; i++) document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', repeat: true, bubbles: true }))`)
  assert.equal(await step(), 'hello', 'a key held down does not run through it')

  // People click him. The card's edge must not become his place on the desktop.
  ipcMain.emit('pet:dragEnd', {})
  assert(onTheCard() && !Number.isFinite((await saved()).x), 'a click saves nothing')
  // Another size, and he still touches the card
  const size = (ballSize) => pet.webContents.executeJavaScript(`window.bloubPet.updateConfig({ ballSize: ${ballSize} })`)
  await size(150)
  const [, higher] = onCard(card.getBounds(), 150)
  await until(() => Math.abs(pet.getPosition()[1] - higher) < 3, 'he stays on the edge when he is smaller')
  await size(200)
  await until(onTheCard, 'and when he grows')

  // The card is movable and he goes along
  const { x, y } = card.getBounds()
  card.setPosition(x - 80, y + 20)
  await until(onTheCard, 'he moves with the card')

  // Look
  await click('#next')
  assert.equal(await step(), 'look')
  await click('#colors [data-id="bleu"]')
  assert.equal(await run(`document.querySelector('#shapes [data-id="etoile"]').title`), 'star')
  await click('#shapes [data-id="triangle"]')
  await until(() => run(`document.querySelector('#shapes .selected').dataset.id === 'triangle'`), 'the shape is chosen')
  await click('#surprise')
  await until(() => run(`document.querySelector('#shapes .selected').dataset.id !== 'triangle'`), 'a surprise changes the look')
  const look = await saved()
  assert(look.shape !== 'triangle' && look.color !== 'bleu', 'the look is saved')
  assert.equal(look.onboarded, false, 'whoever stops here sees it again')
  console.log('PASS hello and look')

  // AI: a key has to work before it is kept
  const provider = require('../electron/chat/provider.cjs')
  const asked = []
  provider.streamChat = async (_cfg, _request, _signal, onEvent) => { onEvent({ type: 'token', text: 'Hi!' }); onEvent({ type: 'done' }) }
  provider.pingProvider = async (cfg) => { asked.push([cfg.baseUrl, cfg.apiKey]); return cfg.apiKey.startsWith('good') ? { ok: true } : { ok: false, error: '401 Unauthorized' } }
  safeStorage.isEncryptionAvailable = () => true
  safeStorage.getSelectedStorageBackend = () => 'test'
  safeStorage.encryptString = (value) => Buffer.from(`test:${value}`)
  safeStorage.decryptString = (value) => String(value).slice(5)
  const paste = (id, value) => run(`(() => {
    const field = document.querySelector('.service[data-id="${id}"] input')
    const clipboardData = new DataTransfer()
    clipboardData.setData('text', ${JSON.stringify(value)})
    field.focus()
    if (field.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }))) document.execCommand('insertText', false, ${JSON.stringify(value)})
  })()`)
  const result = (id) => run(`document.querySelector('.service[data-id="${id}"] .test-feedback').textContent`)
  await key('Return')
  assert.equal(await step(), 'ai', 'Enter goes on')
  assert.equal(await text('#next'), 'Later')
  await click('[data-id="gemini"] .service-head')
  await paste('gemini', 'bad key')
  await until(async () => /rejected/.test(await result('gemini')), 'the bad key is refused')
  assert.equal(await text('#next'), 'Later', 'nobody is stuck here')
  assert.equal((await saved()).audio.apiKeyEnc, '', 'a key that does not work is not saved')
  await paste('gemini', 'good gemini')
  await until(async () => (await result('gemini')) === 'It works.', 'the good key works')
  let config = await saved()
  assert.match(config.chat.baseUrl, /generativelanguage\.googleapis\.com/)
  assert.equal(config.audio.apiKeyEnc, Buffer.from('test:good gemini').toString('base64'))
  assert(asked.every(([url]) => /^https:\/\/generativelanguage\.googleapis\.com\//.test(url)), 'the key only goes to its service')
  assert.equal(await text('#next'), 'Next')
  assert.equal(await run(`document.querySelectorAll('.service.done').length`), 1)
  assert.equal(await run(`document.querySelector('.service[data-id="gemini"] input').value`), '', 'the key does not stay on the page')
  await click('[data-id="openai"] .service-head')
  await paste('openai', 'bad key')
  await until(async () => /rejected/.test(await result('openai')), 'the second service refuses')
  config = await saved()
  assert.match(config.chat.baseUrl, /generativelanguage/, 'what worked before keeps working')
  assert.equal(await run(`document.querySelector('.service.done strong').textContent`), 'Google Gemini')
  // The model someone uses with a service is still there when they come back to it
  await ipcMain._invokeHandlers.get('config:set')({ sender: card.webContents }, { chat: { model: 'gemini-mine' } })
  await paste('openai', 'good openai')
  await until(async () => (await result('openai')) === 'It works.', 'then it works')
  assert.equal(await result('gemini'), '', 'nothing stays below the other one')
  await click('[data-id="gemini"] .service-head')
  assert.equal(await text('#next'), 'Connect')
  await click('#next')
  await until(async () => (await result('gemini')) === 'It works.', 'and back with the saved key')
  assert.equal((await saved()).chat.model, 'gemini-mine')
  // The app that needs no key: first it is missing, then it is there
  const opencode = require('../electron/chat/opencode/index.cjs')
  const status = { installed: false, path: '', version: '', models: [], levels: [], automatic: '', error: '' }
  opencode.status = async () => status
  await click('[data-id="opencode"] .service-head')
  await until(async () => /not on this PC/.test(await result('opencode')), 'opencode is missing')
  assert.equal(await run(`document.getElementById('opencode-install').classList.contains('hidden')`), false, 'and one can get it')
  assert.equal((await saved()).chat.backend, 'api')
  Object.assign(status, { installed: true, automatic: 'opencode/muse', models: [{ id: 'opencode/muse', name: 'Muse Ember', providerName: 'opencode', free: true }] })
  // Someone chose a model earlier, but opencode does not offer it any more.
  await run(`window.bloubPet.updateConfig({ chat: { opencodeModel: 'openai/gpt-mine' } })`)
  await click('[data-id="opencode"] .test-feedback button')
  await until(async () => (await result('opencode')) === 'Found it. I use Muse Ember.', 'then it is there')
  assert.equal((await saved()).chat.opencodeModel, '')
  config = await saved()
  assert.deepEqual([config.chat.backend, config.chat.model], ['opencode', 'gemini-mine'], 'the service from before stays set up')
  await click('[data-id="gemini"] .service-head')
  await click('#next')
  await until(async () => (await result('gemini')) === 'It works.', 'and back to the key')
  assert.equal((await saved()).chat.backend, 'api')
  // While it is offered, it is the one that answers.
  status.models.push({ id: 'openai/gpt-mine', name: 'GPT Mine', providerName: 'OpenAI', free: false })
  await run(`window.bloubPet.updateConfig({ chat: { opencodeModel: 'openai/gpt-mine' } })`)
  await click('[data-id="opencode"] .service-head')
  await until(async () => (await result('opencode')) === 'Found it. I use GPT Mine.', 'the chosen model')
  assert.equal((await saved()).chat.opencodeModel, 'openai/gpt-mine')
  await click('[data-id="gemini"] .service-head')
  await click('#next')
  await until(async () => (await result('gemini')) === 'It works.', 'and back to the key again')
  // The page asks what is connected, and the answer only comes after something else was connected.
  const keyStatus = ipcMain._invokeHandlers.get('chat:get-api-key-status')
  let asks = 0
  let release
  const held = new Promise((resolve) => { release = resolve })
  ipcMain._invokeHandlers.set('chat:get-api-key-status', async (...args) => { asks++; await held; return keyStatus(...args) })
  await run(`window.bloubPet.updateConfig({ chat: {} })`)
  await until(() => asks, 'it asks what is connected')
  await click('[data-id="opencode"] .service-head')
  await until(async () => (await result('opencode')) === 'Found it. I use GPT Mine.', 'opencode is connected meanwhile')
  release()
  await wait(300)
  ipcMain._invokeHandlers.set('chat:get-api-key-status', keyStatus)
  assert.equal(await result('opencode'), 'Found it. I use GPT Mine.', 'an older answer does not take it away')
  assert.equal(await run(`document.querySelector('.service.done').dataset.id`), 'opencode')
  await click('[data-id="gemini"] .service-head')
  await click('#next')
  await until(async () => (await result('gemini')) === 'It works.', 'and back to the key after that')
  // While a key is tried the other steps work
  let answer
  provider.pingProvider = () => new Promise((resolve) => { answer = resolve })
  await paste('gemini', 'good slow')
  await until(() => answer, 'the key is tried')
  assert.equal(await run(`document.getElementById('next').disabled`), true)
  await click('#back')
  assert.equal(await run(`document.getElementById('next').disabled`), false)
  await click('#next')
  answer({ ok: true })
  await until(() => run(`!document.getElementById('next').disabled`), 'and then it goes on')
  console.log('PASS a key is tried first and only kept when it works')

  // Permissions
  await click('#next')
  assert.equal(await step(), 'allow')
  await click('#tools-switch [role="switch"]')
  await click('#memory-switch [role="switch"]')
  config = await saved()
  assert.deepEqual([config.chat.toolsEnabled, config.chat.memoryEnabled], [false, false])
  assert.match(config.chat.baseUrl, /generativelanguage/, 'and nothing else changes')
  console.log('PASS permissions')

  // Back and forth: he jumps off and up again
  await click('#next')
  assert.equal(await step(), 'try')
  await until(async () => !(await place()) && !onTheCard(), 'he jumps to the desktop')
  const home = pet.getPosition()
  await until(() => pet.webContents.executeJavaScript(`!document.getElementById('chat-dock').classList.contains('pet-compact') && document.getElementById('chat-dock').checkVisibility()`), 'the bar is there')
  await key('Escape')
  assert.equal(await step(), 'allow')
  await until(async () => onTheCard() && await place(), 'he jumps back up')
  // Caught in the air and let go again, he still gets there
  await click('#next')
  await until(() => !onTheCard(), 'he jumps off again')
  ipcMain.emit('pet:moveBy', {}, 5, 0)
  await wait(60)
  ipcMain.emit('pet:dragEnd', {})
  await until(() => pet.getPosition().join() === home.join(), 'and down to the same place')
  await until(async () => !(await place()), 'where he has his bar')
  assert(!Number.isFinite((await saved()).x), 'nobody has put him anywhere yet')

  // Tasks: the real Bloub reports them
  const done = () => run(`[...document.querySelectorAll('.task.done strong')].map(e => e.textContent).join()`)
  const inPet = (code) => pet.webContents.executeJavaScript(code)
  await inPet(`document.getElementById('bot').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 310, clientY: 310 }))`)
  await until(async () => (await done()) === 'Open my menu', 'the menu counts')
  const mouse = (type, x) => pet.webContents.sendInputEvent({ type, x: 310, y: 310, globalX: home[0] + x, globalY: home[1] + 310, button: 'left', buttons: ['left'], clickCount: 1 })
  mouse('mouseMove', 310)
  mouse('mouseDown', 310)
  for (let x = 310; x > 240; x -= 5) { mouse('mouseMove', x); await wait(16) }
  mouse('mouseUp', 240)
  await until(async () => (await done()) === 'Move me,Open my menu', 'moving counts')
  await ipcMain._invokeHandlers.get('chat:send')({ sender: pet.webContents }, { text: 'Hello' }).catch(() => {})
  await until(async () => (await done()) === 'Write to me,Move me,Open my menu', 'a message counts')
  assert.equal(await text('#try-lead'), "That's all you need to know.")
  console.log('PASS try it out')

  await click('#next')
  await until(() => card.isDestroyed(), 'the card closes')
  assert.equal((await saved()).onboarded, true)

  // Again from the settings: it knows what is set up. Skip closes it.
  await until(() => inPet(`!document.getElementById('reply').classList.contains('hidden')`), 'the answer from before')
  pet.hide()
  await inPet('window.bloubPet.openOnboarding()')
  card = await until(() => page('/onboarding.html'), 'the card again')
  await until(async () => (await step()) === 'hello', 'the first step again')
  await until(async () => onTheCard() && await place(), 'he comes back')
  assert(pet.isVisible(), 'also when he was hidden')
  await until(() => inPet(`!document.getElementById('chat-dock').checkVisibility()`), 'an old answer does not cover the card')
  // A crash of the page does not leave an empty box
  const back = new Promise((resolve) => card.webContents.once('render-process-gone', () => card.webContents.once('did-finish-load', resolve)))
  card.webContents.forcefullyCrashRenderer()
  await back
  await until(async () => (await step()) === 'hello', 'the page comes back')
  await until(() => run(`!!document.querySelector('.service.done.on')`), 'and knows everything')
  assert.equal(await run(`document.querySelector('.service.done.on strong').textContent`), 'Google Gemini')
  // Pulled a little he jumps back, pulled away he stays
  const drag = async (dx) => {
    ipcMain.emit('pet:moveBy', {}, dx, 0)
    await wait(60)
    ipcMain.emit('pet:dragEnd', {})
  }
  await drag(15)
  await until(onTheCard, 'he jumps back')
  await drag(300)
  await wait(700)
  assert(!onTheCard() && !(await place()), 'he stays where he was put')
  const put = pet.getPosition()
  await click('#skip')
  await until(() => card.isDestroyed(), 'Skip closes it')
  await wait(300)
  assert.deepEqual(pet.getPosition(), put)
  assert.equal((await saved()).x, put[0], 'and that place is saved')
  assert.deepEqual(errors, [])
  console.log('PASS again from the settings, pulling him off the card, Skip')
}

const profile = newProfile()
app.setPath('userData', profile)
// He also jumps on a PC where animations are switched off, like most test machines
systemPreferences.getAnimationSettings = () => ({ prefersReducedMotion: false })
fs.writeFileSync(configFile(profile), JSON.stringify({ onboarded: false }))
require('../electron/main.cjs')
app.on('quit', () => { for (const folder of profiles) { try { fs.rmSync(folder, { recursive: true, force: true }) } catch { /* Windows may still hold Chromium cache files. */ } } })

app.whenReady().then(async () => {
  setTimeout(() => { console.error('Timed out'); app.exit(1) }, 60_000)
  testPlaces()
  // The Tauri version starts only once at a time.
  await Promise.all([!process.env.BLOUB_HOST_PID && testStart(), testSteps()])
}).then(() => app.exit(0), (error) => { console.error(error); app.exit(1) })
