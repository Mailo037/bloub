// The Node half of the Tauri version, without Tauri: screens, the messages between page and
// backend, and the stand-in for Electron with a host that only writes down what it is told.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const vm = require('node:vm')
const { createDisplays } = require('../src-tauri/backend/displays.cjs')
const { createElectron, createSafeStorage } = require('../src-tauri/backend/electron.cjs')
const { createPictures } = require('../src-tauri/backend/pictures.cjs')
const wire = require('../src-tauri/backend/wire.js')

const monitor = (id, scale, x, y, width, height, primary = false) => ({ id, name: `s${id}`, scale, primary, px: { x, y, width, height }, work: { x, y, width, height: height - 48 * scale } })
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'bloub-tauri-'))
const pause = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms))

function screens() {
  const one = createDisplays([monitor(1, 1.5, 0, 0, 2880, 1800, true)])
  assert.deepEqual(one.primary.bounds, { x: 0, y: 0, width: 1920, height: 1200 })
  assert.deepEqual(one.primary.workArea, { x: 0, y: 0, width: 1920, height: 1152 })
  assert.deepEqual(one.toPixels({ x: 100, y: 40, width: 620, height: 620 }), { x: 150, y: 60, width: 930, height: 930 })

  for (const [left, right] of [[1, 1.5], [1.5, 1], [2, 1.25], [1, 1]]) {
    const two = createDisplays([monitor(1, 1.25, 0, 0, 2560, 1440, true), monitor(2, left, -1920, 0, 1920, 1080), monitor(3, right, 2560, 200, 3840, 2160)])
    const [main, before, after] = two.all.map((display) => display.bounds)
    assert.ok(before.x + before.width <= main.x && main.x + main.width <= after.x, 'screens never overlap')
    for (const px of [{ x: 300, y: 300 }, { x: -1900, y: 20 }, { x: 6300, y: 2300 }, { x: 2561, y: 201 }]) {
      const back = two.pointToPixels(two.pointToDip(px))
      assert.ok(Math.abs(back.x - px.x) <= 2 && Math.abs(back.y - px.y) <= 2, `there and back: ${JSON.stringify([px, back])}`)
    }
    assert.equal(two.nearest({ x: after.x + 5, y: after.y + 5 }).id, 3)
    assert.equal(two.matching({ x: before.x + 10, y: 10, width: 100, height: 100 }).id, 2)
  }
}

function messages() {
  const there = (value) => wire.unpack(wire.pack(value))
  const samples = new Float32Array([0, 0.5, -1])
  const back = there({ samples, blob: new Uint8Array([1, 2, 255]).buffer, file: Buffer.from('hi'), list: [1, null], text: '</script>\u2028"' })
  assert.ok(back.samples instanceof Float32Array)
  assert.deepEqual([...back.samples], [...samples])
  assert.deepEqual([...new Uint8Array(back.blob)], [1, 2, 255])
  assert.equal(Buffer.from(back.file).toString(), 'hi')
  assert.deepEqual([back.list, back.text], [[1, null], '</script>\u2028"'])
}

function secrets() {
  const turn = (data) => Buffer.from(data.map((byte) => byte ^ 90)) // stands for Windows
  const open = () => createSafeStorage({ dir: () => folder, secret: turn })
  const first = open()
  assert.ok(first.isEncryptionAvailable())
  const saved = first.encryptString('sk-tëst')
  assert.ok(!saved.includes('sk-'))
  assert.equal(open().decryptString(saved), 'sk-tëst', 'another start reads it')
  saved[20] ^= 1
  assert.throws(() => open().decryptString(saved), 'a changed one is refused')
}

/** A page with the real bridge and the real preload, and a backend with a host made of paper. */
async function bridge() {
  let heard
  const told = []
  const answers = {
    monitors: () => [monitor(0, 1.25, 0, 0, 2560, 1440, true)].map(({ id: _id, ...rest }) => rest),
    cursor: () => [1000, 500],
    'shortcut.add': ({ text }) => { if (text === 'Ctrl+Taken') throw new Error('taken'); return 7 },
    'window.state': () => ({ x: 125, y: 125, width: 775, height: 775, visible: true, minimized: false, maximized: false, focused: false, top: true }),
    'window.create': () => null
  }
  const electron = createElectron({
    env: { BLOUB_USER_DATA: folder, BLOUB_HOST_VERSIONS: '{}' },
    connect: ({ onEvent }) => {
      heard = onEvent
      const hear = (message) => {
        told.push(message)
        if (message.op === 'window.receive') page.__bloub.receive(message.text)
        return answers[message.op]?.(message)
      }
      // DevTools, as far as they run code
      const evaluate = async ({ expression }) => {
        try { return { result: { value: await vm.runInContext(expression, page) } } } catch (error) { return { exceptionDetails: { exception: { description: `${error}\n    at somewhere` } } } }
      }
      return { tell: hear, ask: hear, request: async (message) => (message.op === 'window.devtools' ? evaluate(hear(message) ?? message.params) : hear(message) ?? []) }
    }
  })
  const { BrowserWindow, ipcMain, globalShortcut, screen, app } = electron
  const errors = []
  const sent = []
  const listeners = {}
  class Happening { constructor(type, more) { Object.assign(this, { type }, more) } }
  const page = vm.createContext({
    Uint8Array, ArrayBuffer, Float32Array, Int16Array, Int32Array, Float64Array, atob, btoa, queueMicrotask,
    console: { error: (error) => errors.push(error) }, setTimeout, DragEvent: Happening, chrome: { webview: { postMessageWithAdditionalObjects: (message, files) => sent.push([message, files]) } }, location: { pathname: '/index.html', href: 'http://tauri.localhost/' }, addEventListener: (type, listener) => { listeners[type] = listener },
    __TAURI_INTERNALS__: { invoke: async (_name, { text }) => { setImmediate(() => heard({ ev: 'page', win: 'w1', text })) } }
  })
  const run = (code) => vm.runInContext(code, page)

  const win = new BrowserWindow({ x: 100, y: 100, width: 620, height: 620, alwaysOnTop: true })
  win.setTitle('early')
  assert.ok(!told.some(({ op }) => op === 'window.title'), 'nothing is said about a window that is not there')
  win.loadFile(path.join('dist-renderer', 'index.html'))
  const made = told.find(({ op }) => op === 'window.create')
  vm.runInContext(made.script, page)
  heard({ ev: 'window', win: 'w1', what: 'loaded', url: 'http://tauri.localhost/index.html' })
  assert.deepEqual([made.url, made.x, made.width], ['index.html', 125, 775])
  assert.ok(told.findIndex(({ op }) => op === 'window.title') > told.indexOf(made))
  assert.deepEqual(win.getBounds(), { x: 100, y: 100, width: 620, height: 620 })
  assert.deepEqual(screen.getCursorScreenPoint(), { x: 800, y: 400 })

  ipcMain.handle('config:get', () => ({ ballSize: 200 }))
  ipcMain.handle('config:set', () => { throw new Error('no') })
  assert.equal(await run('bloubPet.getConfig().then((config) => config.ballSize)'), 200)
  await assert.rejects(run('bloubPet.updateConfig({})'), /config:set': Error: no/)
  await assert.rejects(run('bloubPet.listChats()'), /No handler/)

  let moved
  ipcMain.on('pet:moveBy', (event, ...by) => { moved = [event.sender === win.webContents, ...by] })
  run('bloubPet.moveBy(3, -2)')
  await pause()
  assert.deepEqual(moved, [true, 3, -2])

  run('bloubPet.onPetShown((shown) => { globalThis.shown = shown })')
  win.webContents.send('pet:shown', false)
  assert.equal(run('shown'), false)
  assert.equal(await win.webContents.executeJavaScript('1 + 1'), 2)
  await assert.rejects(win.webContents.executeJavaScript('nothing.here'), /nothing is not defined/)

  // A dropped file: the page waits until the host has said where it lies.
  const file = { name: 'a.txt', type: 'text/plain' }
  let dropped = null
  const stopped = []
  listeners.drop({
    type: 'drop', isTrusted: true, clientX: 5, clientY: 6, dataTransfer: { files: [file], types: ['Files'] },
    preventDefault: () => stopped.push('default'), stopImmediatePropagation: () => stopped.push('others'), target: { dispatchEvent: (event) => { dropped = event } }
  })
  assert.deepEqual([dropped, stopped, sent[0][1][0]], [null, ['default', 'others'], file])
  page.__bloub.files(sent[0][0].files, ['C:\\a.txt'])
  assert.deepEqual([dropped.type, dropped.clientX, dropped.dataTransfer.files[0]], ['drop', 5, file])
  page.file = file
  assert.equal(run('bloubPet.pathForFile(file)'), 'C:\\a.txt')

  let started = 0
  assert.equal(globalShortcut.register('Ctrl+Taken', () => {}), false)
  assert.equal(globalShortcut.register('Super+Alt+X', () => started++), true)
  heard({ ev: 'shortcut', id: 7 })
  globalShortcut.unregisterAll()
  heard({ ev: 'shortcut', id: 7 })
  assert.equal(started, 1)

  const noticed = []
  electron.powerMonitor.on('lock-screen', () => noticed.push(electron.powerMonitor.getSystemIdleState(60)))
  electron.powerMonitor.on('unlock-screen', () => noticed.push(electron.powerMonitor.getSystemIdleState(60)))
  win.webContents.on('render-process-gone', (_event, { reason }) => noticed.push(reason))
  for (const message of [{ ev: 'lock', on: true }, { ev: 'lock', on: false }, { ev: 'window', win: 'w1', what: 'gone' }]) heard(message)
  assert.deepEqual(noticed, ['locked', 'active', 'crashed'])

  // Close can be refused, like the pet does with Alt+F4.
  const stay = (event) => event.preventDefault()
  win.on('close', stay)
  heard({ ev: 'window', win: 'w1', what: 'close' })
  assert.equal(win.isDestroyed(), false)
  win.off('close', stay)
  let empty = 0
  app.on('window-all-closed', () => empty++)
  heard({ ev: 'window', win: 'w1', what: 'close' })
  assert.deepEqual([win.isDestroyed(), empty, told.at(-1).op], [true, 1, 'window.destroy'])
  assert.throws(() => win.getBounds(), /destroyed/)
  assert.deepEqual(errors, [])
}

/** Cutting a part out of a picture happens here, the rest in the host. */
async function pictures() {
  const data = Buffer.from([...Array(6).keys()].flatMap((i) => [i, i, i, 255])) // three wide, two high
  const { nativeImage, desktopCapturer } = createPictures({
    idOf: () => 4,
    ask: ({ op, data: sent, quality }) => Buffer.from(`${op} ${Buffer.from(sent, 'base64').length} ${quality}`).toString('base64'),
    request: async (message) => { assert.deepEqual(message, { op: 'picture.screens', width: 30, height: 20 }); return [{ name: 's', width: 3, height: 2, data: data.toString('base64') }] }
  })
  const [source] = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 30, height: 20 } })
  assert.deepEqual([source.display_id, source.thumbnail.getSize(), source.thumbnail.getAspectRatio(), source.thumbnail.isEmpty()], ['4', { width: 3, height: 2 }, 1.5, false])
  const part = source.thumbnail.crop({ x: 1, y: 0, width: 2, height: 2 })
  assert.deepEqual([...part.toBitmap()].filter((_, i) => i % 4 === 0), [1, 2, 4, 5])
  assert.equal(part.toJPEG(82).toString(), 'picture.encode 16 82')
  assert.equal(nativeImage.createFromPath(__filename).isEmpty(), false)
  assert.equal(nativeImage.createEmpty().isEmpty(), true)
}

/** Everything the main process takes from Electron has to be there. */
function complete() {
  const electron = createElectron({ env: { BLOUB_USER_DATA: folder }, connect: () => ({ tell() {}, ask: () => [], request: async () => [] }) })
  const main = fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.cjs'), 'utf8')
  for (const name of /^const \{([^}]+)\} = require\('electron'\)/.exec(main)[1].split(',')) assert.ok(electron[name.trim()], `${name.trim()} is missing`)
  for (const [, name, method] of main.matchAll(/\b(app|screen|globalShortcut|shell|powerMonitor|nativeImage|ipcMain|desktopCapturer)\.([a-zA-Z]+)/g)) assert.ok(electron[name][method] !== undefined, `${name}.${method} is missing`)
  for (const [, method] of main.matchAll(/\b(?:win|settingsWin|chatWin|drawWin|petWindow)\.([a-zA-Z]+)\(/g)) assert.equal(typeof electron.BrowserWindow.prototype[method], 'function', `BrowserWindow.${method} is missing`)
}

(async () => {
  for (const test of [screens, messages, secrets, pictures, bridge, complete]) { await test(); console.log(`PASS ${test.name}`) }
  fs.rmSync(folder, { recursive: true, force: true })
  process.exit(0)
})().catch((error) => { console.error(error); process.exit(1) })
