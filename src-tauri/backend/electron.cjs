// The part of Electron that Bloub uses, done by the Tauri program. It lets electron/main.cjs
// run unchanged while its pieces move over one by one. What is not here yet: docs/TAURI.md.
const { EventEmitter } = require('node:events')
const { fork } = require('node:child_process')
const crypto = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { connectHost } = require('./host.cjs')
const { createDisplays } = require('./displays.cjs')
const { createPictures } = require('./pictures.cjs')
const { input } = require('./input.cjs')
const { takeOver } = require('./takeover.cjs')
const wire = require('./wire.js')

const ROOT = path.join(__dirname, '..', '..')
/** How often a page that lets the mouse through hears where it is. */
const POINTER_MS = 40
const SCREENS_MS = 2000
/** What Tauri tells WebView2 by itself, and that Bloub goes on when another window covers him. */
const BROWSER_ARGS = [
  '--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,CalculateNativeWinOcclusion', '--autoplay-policy=no-user-gesture-required',
  '--disable-background-timer-throttling', '--disable-renderer-backgrounding'
]

/** What runs in a page before its own scripts: the bridge, and the preload as a function. */
function pageScript(preload) {
  const read = (file) => fs.readFileSync(file, 'utf8')
  return `${read(path.join(__dirname, 'wire.js'))}\n${read(path.join(__dirname, 'page.js'))}\nbloubPage((require, process) => {${read(preload)}\n})`
}

/** What Electron's `safeStorage` writes: "v10", 12 random bytes, the text, 16 bytes to check it. */
function createSafeStorage({ dir, secret }) {
  let known = null
  const file = () => path.join(dir(), 'Local State')
  /** The key for everything, itself encrypted by Windows. Electron and Chrome keep theirs in the same place. */
  function key() {
    if (known) return known
    let state = {}
    try { state = JSON.parse(fs.readFileSync(file(), 'utf8')) } catch (error) { if (error.code !== 'ENOENT') throw error }
    const saved = state.os_crypt?.encrypted_key
    if (saved) return (known = secret(Buffer.from(saved, 'base64').subarray(5), false))
    const fresh = crypto.randomBytes(32)
    state.os_crypt = { ...state.os_crypt, encrypted_key: Buffer.concat([Buffer.from('DPAPI'), secret(fresh, true)]).toString('base64') }
    fs.mkdirSync(dir(), { recursive: true })
    fs.writeFileSync(file(), JSON.stringify(state))
    return (known = fresh)
  }
  return {
    isEncryptionAvailable: () => { try { return key().length === 32 } catch { return false } },
    encryptString(text) {
      const nonce = crypto.randomBytes(12)
      const cipher = crypto.createCipheriv('aes-256-gcm', key(), nonce)
      return Buffer.concat([Buffer.from('v10'), nonce, cipher.update(text, 'utf8'), cipher.final(), cipher.getAuthTag()])
    },
    decryptString(data) {
      if (data.subarray(0, 3).toString() !== 'v10') throw new Error('Not encrypted by Bloub')
      const decipher = crypto.createDecipheriv('aes-256-gcm', key(), data.subarray(3, 15))
      decipher.setAuthTag(data.subarray(-16))
      return Buffer.concat([decipher.update(data.subarray(15, -16)), decipher.final()]).toString('utf8')
    }
  }
}

function createElectron({ connect = connectHost, env = process.env, real = false } = {}) {
  const windows = new Map()
  const shortcuts = new Map() // id -> what to do
  const named = new Map() // accelerator -> id
  let menuClicks = new Map()
  let tray = null
  let displays = null

  const host = connect({ onEvent: heard, onGone: () => process.exit(0) })

  if (real) letProgramsToFront(host)

  /* ---------------------------------------------------------------- app */

  const versions = JSON.parse(env.BLOUB_HOST_VERSIONS || '{}')
  const dirs = {
    home: os.homedir(),
    temp: os.tmpdir(),
    appData: env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'),
    documents: path.join(os.homedir(), 'Documents'),
    downloads: path.join(os.homedir(), 'Downloads'),
    desktop: path.join(os.homedir(), 'Desktop'),
    exe: process.execPath
  }
  // Its own folder for now: two versions that write into the same one would undo each other's work.
  dirs.userData = env.BLOUB_USER_DATA || path.join(dirs.appData, 'bloub-pet-tauri')
  const before = env.BLOUB_OLD_DATA || (!env.BLOUB_USER_DATA && !env.BLOUB_MAIN && path.join(dirs.appData, 'bloub-pet'))
  if (before) takeOver(before, dirs.userData)

  const browserArgs = [...BROWSER_ARGS]
  let again = false
  const app = Object.assign(new EventEmitter(), {
    isPackaged: false,
    setName() {},
    setAppUserModelId() {},
    requestSingleInstanceLock: () => true, // the host has done it
    // The host knows its own path. The one the main process gives is that of Node.
    setLoginItemSettings: ({ openAtLogin }) => host.tell({ op: 'autostart', on: !!openAtLogin }),
    // The windows follow the real scale of the screen, so a page must not have another one.
    commandLine: { appendSwitch: (name, value) => name !== 'force-device-scale-factor' && void browserArgs.push(`--${name}${value === undefined ? '' : `=${value}`}`) },
    getVersion: () => require(path.join(ROOT, 'package.json')).version,
    getAppPath: () => ROOT,
    getPath(name) {
      if (!dirs[name]) throw new Error(`Unknown folder: ${name}`)
      return dirs[name]
    },
    setPath(name, folder) { dirs[name] = folder; fs.mkdirSync(folder, { recursive: true }) },
    isReady: () => true,
    whenReady: () => Promise.resolve(),
    relaunch() { again = true },
    exit: (code = 0) => host.tell({ op: 'exit', code, again }),
    quit() {
      const event = preventable()
      app.emit('before-quit', event)
      if (event.defaultPrevented) return
      app.emit('will-quit', preventable())
      app.exit(0)
    }
  })
  fs.mkdirSync(dirs.userData, { recursive: true })
  versions.tauri && Object.defineProperties(process.versions, {
    electron: { value: `none (Tauri ${versions.tauri})`, enumerable: true },
    chrome: { value: versions.webview, enumerable: true }
  })

  /* ------------------------------------------------------------- screens */

  const screen = Object.assign(new EventEmitter(), {
    getAllDisplays: () => current().all,
    getPrimaryDisplay: () => current().primary,
    getDisplayNearestPoint: (point) => current().nearest(point),
    getDisplayMatching: (rect) => current().matching(rect),
    getCursorScreenPoint() {
      const [x, y] = host.ask({ op: 'cursor' })
      return current().pointToDip({ x, y })
    },
    dipToScreenRect: (_window, rect) => current().toPixels(rect),
    screenToDipRect: (_window, rect) => current().toDip(rect),
    dipToScreenPoint: (point) => current().pointToPixels(point),
    screenToDipPoint: (point) => current().pointToDip(point)
  })
  let screens = ''
  const ids = new Map()
  /** Electron gives every screen a number that stays. Windows calls them by name. */
  function idOf(name, i) {
    const key = name || `screen ${i}`
    if (!ids.has(key)) ids.set(key, ids.size + 1)
    return ids.get(key)
  }
  const numbered = (monitors) => monitors.map((monitor, i) => ({ ...monitor, id: idOf(monitor.name, i) }))
  function readScreens() {
    const monitors = host.ask({ op: 'monitors' })
    const now = JSON.stringify(monitors)
    if (now === screens || !monitors.length) return false
    screens = now
    displays = createDisplays(numbered(monitors))
    return true
  }
  const current = () => { if (!displays) readScreens(); return displays }
  setInterval(() => { if (displays && readScreens()) screen.emit('display-metrics-changed', {}, displays.primary, ['bounds']) }, SCREENS_MS).unref()

  const { nativeImage, desktopCapturer, fromPng } = createPictures({ ask: host.ask, request: host.request, idOf })

  /* ------------------------------------------------------------- windows */

  const ipcMain = new EventEmitter()
  ipcMain.setMaxListeners(0)
  const handlers = new Map()
  ipcMain._invokeHandlers = handlers // where Electron keeps them, the tests know
  ipcMain.handle = (channel, handler) => {
    if (handlers.has(channel)) throw new Error(`Attempted to register a second handler for '${channel}'`)
    handlers.set(channel, handler)
  }
  ipcMain.removeHandler = (channel) => handlers.delete(channel)

  let count = 0
  class WebContents extends EventEmitter {
    #open = null
    #held = null // the mouse button that is down
    #jobs = new Set() // a page that closes never answers
    constructor(window) {
      super()
      this.id = window.id
      this.window = window
      this.url = ''
      this.loading = false
    }
    isDestroyed() { return this.window.isDestroyed() }
    isLoading() { return this.loading }
    getURL() { return this.url }
    setWindowOpenHandler(handler) { this.#open = handler }
    send(channel, ...args) { this.receive({ channel, args }) }
    receive(message) { this.window.tell('receive', { text: wire.pack(message) }) }
    /** DevTools work in every page, also in one that crashed or has no bridge. */
    devtools(method, params = {}) {
      if (this.isDestroyed()) return Promise.reject(new Error('The window is closed'))
      return new Promise((resolve, reject) => {
        this.#jobs.add(reject)
        host.request({ op: 'window.devtools', win: this.window.label, method, params }).then(resolve, reject).finally(() => this.#jobs.delete(reject))
      })
    }
    async executeJavaScript(expression, userGesture = false) {
      if (this.loading || !this.url) await new Promise((resolve) => { for (const name of ['did-finish-load', 'destroyed']) this.once(name, resolve) })
      const { result, exceptionDetails: wrong } = await this.devtools('Runtime.evaluate', { expression, userGesture, awaitPromise: true, returnByValue: true })
      if (wrong) throw new Error((wrong.exception?.description ?? String(wrong.exception?.value ?? wrong.text)).split('\n    at ')[0])
      return result.value
    }
    sendInputEvent(event) {
      // A dragged window moves along, so its own x says nothing. Electron takes the place on the screen then.
      if (event.globalX !== undefined) {
        const [x, y] = this.window.getPosition()
        event = { ...event, x: event.globalX - x, y: event.globalY - y }
      }
      if (event.type === 'mouseDown') this.#held = event.button ?? 'left'
      if (event.type === 'mouseUp') this.#held = null
      const call = input(event, this.#held)
      if (call) this.devtools(...call).catch((error) => console.error('[tauri] input', error))
    }
    async capturePage(rect) {
      return fromPng((await this.devtools('Page.captureScreenshot', { format: 'png', ...(rect && { clip: { ...rect, scale: 1 } }) })).data)
    }
    forcefullyCrashRenderer() { this.devtools('Page.crash').catch(() => {}) } // nobody is left to answer
    focus() { this.window.focus() }
    invalidate() {}
    debugger = { attach() {}, detach() {}, sendCommand: (method, params) => this.devtools(method, params) }
    reload() { this.window.tell('reload') }
    reloadIgnoringCache() { this.reload() }
    heard(text) {
      const message = wire.unpack(text)
      const event = { sender: this, preventDefault() {} }
      if (message.send !== undefined) ipcMain.emit(message.send, event, ...message.args)
      else if (message.invoke !== undefined) void this.#invoke(message, event)
      else if (message.key) this.emit('before-input-event', preventable(), message.key)
      else if (message.log) this.emit('console-message', {}, message.log, message.text, message.line, message.source)
    }
    async #invoke({ invoke: channel, id, args }, event) {
      try {
        const handler = handlers.get(channel)
        if (!handler) throw new Error('No handler registered')
        this.receive({ reply: id, value: await handler(event, ...args) })
      } catch (error) {
        this.receive({ reply: id, error: `Error invoking remote method '${channel}': ${error}` })
      }
    }
    navigate(url) {
      const event = preventable()
      this.emit('will-navigate', event, url)
    }
    open(url) { this.#open?.({ url }) }
    #giveUp(why) { for (const reject of this.#jobs) reject(new Error(why)) }
    gone() {
      this.#giveUp('The page crashed')
      const details = { reason: 'crashed', exitCode: 1 }
      this.loading = false
      this.emit('render-process-gone', {}, details)
      app.emit('render-process-gone', {}, this, details)
    }
    closed() {
      this.#giveUp('The window was closed')
      this.emit('destroyed')
    }
  }

  class BrowserWindow extends EventEmitter {
    #options
    #waiting = [] // what was asked before the window had a page
    #made = false
    #gone = false
    #shown = false
    #minimized = false
    #pointer = null
    constructor(options = {}) {
      super()
      this.id = ++count
      this.label = `w${this.id}`
      this.plain = false
      this.#options = { width: 800, height: 600, ...options }
      this.webContents = new WebContents(this)
      windows.set(this.label, this)
      app.emit('web-contents-created', {}, this.webContents)
    }
    static getAllWindows() { return [...windows.values()] }
    static fromWebContents(contents) { return contents?.window ?? null }

    tell(what, more) {
      if (this.#gone) return
      const message = { op: `window.${what}`, win: this.label, ...more }
      if (this.#made) host.tell(message)
      else this.#waiting.push(message)
    }
    #load(url) {
      this.webContents.url = /^[a-z]+:/i.test(url) ? url : `http://tauri.localhost/${url}`
      this.webContents.loading = true
      this.plain = url.startsWith('data:')
      const loaded = new Promise((resolve) => this.webContents.once('did-finish-load', resolve))
      if (this.#made) {
        this.tell('navigate', { url: this.webContents.url })
        return loaded
      }
      const { x, y, width, height, minWidth, minHeight, icon: _icon, webPreferences = {}, ...options } = this.#options
      const area = current().primary.workArea
      const at = { x: x ?? area.x + (area.width - width) / 2, y: y ?? area.y + (area.height - height) / 2, width, height }
      const scale = current().matching(at).scaleFactor
      const script = this.plain ? undefined : pageScript(webPreferences.preload ?? path.join(ROOT, 'electron', 'preload.cjs'))
      const browser = { script, data: path.join(dirs.userData, 'WebView2'), args: browserArgs.join(' ') }
      host.ask({ op: 'window.create', win: this.label, url, options, ...browser, ...current().toPixels(at), ...(minWidth && { minWidth: minWidth * scale, minHeight: minHeight * scale }) })
      this.#made = true
      if (options.show !== false && !this.#shown) this.show()
      for (const message of this.#waiting.splice(0)) host.tell(message)
      return loaded
    }
    async loadFile(file) { await this.#load(path.basename(file)) }
    async loadURL(url) { await this.#load(url) }

    /* state */
    #state() {
      if (this.#gone) throw new TypeError('Object has been destroyed')
      if (this.#made) return host.ask({ op: 'window.state', win: this.label })
      const { x = 0, y = 0, width, height, alwaysOnTop } = this.#options
      return { ...current().toPixels({ x, y, width, height }), visible: false, minimized: false, maximized: false, focused: false, top: !!alwaysOnTop }
    }
    getBounds() { return current().toDip(this.#state()) }
    getContentBounds() { return this.getBounds() }
    getPosition() { const { x, y } = this.getBounds(); return [x, y] }
    getSize() { const { width, height } = this.getBounds(); return [width, height] }
    isDestroyed() { return this.#gone }
    isVisible() { return this.#state().visible }
    isMinimized() { return this.#state().minimized }
    isMaximized() { return this.#state().maximized }
    isFocused() { return this.#state().focused }
    isAlwaysOnTop() { return this.#state().top }
    isFocusable() { return this.#options.focusable !== false }
    isMinimizable() { return this.#options.minimizable !== false }

    /* place */
    setPosition(x, y) {
      const { width, height } = this.#options
      const at = current().toPixels({ x, y, width, height })
      this.tell('place', { x: at.x, y: at.y })
    }
    setBounds(bounds) {
      const next = { ...(['x', 'y', 'width', 'height'].every((key) => key in bounds) ? {} : this.getBounds()), ...bounds }
      Object.assign(this.#options, { width: next.width, height: next.height })
      this.tell('place', current().toPixels(next))
    }
    setSize(width, height) { this.setBounds({ width, height }) }
    setContentSize(width, height) { this.setSize(width, height) }

    /* looks and order */
    show() { this.#show(true) }
    showInactive() { this.#show(false) }
    #show(focus) {
      const was = this.#shown
      this.#shown = true
      this.tell('show')
      if (focus && this.#options.focusable !== false) this.tell('focus')
      if (!was) this.emit('show')
    }
    hide() {
      const was = this.#shown
      this.#shown = false
      this.tell('hide', { sleep: this.#options.webPreferences?.backgroundThrottling !== false })
      if (was) this.emit('hide')
    }
    focus() { this.tell('focus') }
    minimize() { this.tell('minimize') }
    maximize() { this.tell('maximize') }
    unmaximize() { this.tell('maximize', { on: false }) }
    restore() { this.tell('restore') }
    moveTop() { this.tell('front') }
    setAlwaysOnTop(on) { this.tell('top', { on: !!on }) }
    setSkipTaskbar(skip) { this.tell('taskbar', { on: !skip }) }
    setContentProtection(on) { this.tell('protect', { on: !!on }) }
    setTitle(text) { this.tell('title', { text: String(text) }) }
    setIgnoreMouseEvents(on, { forward = false } = {}) {
      this.tell('through', { on: !!on })
      clearInterval(this.#pointer)
      this.#pointer = on && forward && !this.plain ? setInterval(() => this.#point(), POINTER_MS) : null
      this.#pointer?.unref()
    }
    /** Like Electron's `forward`: the page hears where the mouse is, although it goes through. */
    #inside = false
    #last = ''
    #point() {
      if (!this.#made || this.#gone || !this.#shown || this.webContents.loading) return
      const at = screen.getCursorScreenPoint()
      if (`${at.x}:${at.y}` === this.#last) return
      this.#last = `${at.x}:${at.y}`
      const { x, y, width, height } = this.getBounds()
      const inside = at.x >= x && at.y >= y && at.x < x + width && at.y < y + height
      if (inside || this.#inside) this.webContents.receive({ pointer: { x: at.x - x, y: at.y - y } })
      this.#inside = inside
    }
    setMenu() {}
    removeMenu() {}
    setMenuBarVisibility() {}
    setHasShadow() {}
    setVisibleOnAllWorkspaces() {}

    /* end */
    close() {
      const event = preventable()
      this.emit('close', event)
      if (!event.defaultPrevented) this.destroy()
    }
    destroy() {
      if (this.#gone) return
      if (this.#made) host.tell({ op: 'window.destroy', win: this.label })
      this.#closed()
    }
    #closed() {
      if (this.#gone) return
      this.#gone = true
      clearInterval(this.#pointer)
      windows.delete(this.label)
      this.webContents.closed()
      this.emit('closed')
      if (!windows.size) app.emit('window-all-closed', preventable())
    }
    happened({ what, minimized, url }) {
      if (what === 'loading') {
        const again = this.webContents.loading === false
        this.webContents.loading = true
        if (again) this.webContents.emit('did-start-loading')
      } else if (what === 'loaded') {
        this.webContents.loading = false
        if (url && !this.plain) this.webContents.url = url.replace(/^(https?:\/\/[^/]+\/)$/, '$1index.html') // Tauri leaves the name out
        this.webContents.emit('did-finish-load')
        this.emit('ready-to-show')
      } else if (what === 'gone') this.webContents.gone()
      else if (what === 'unresponsive') {
        this.emit('unresponsive')
        this.webContents.executeJavaScript('1').then(() => this.emit('responsive'), () => {})
      } else if (what === 'close') this.close()
      else if (what === 'closed') this.#closed()
      else if (what === 'resize') {
        if (minimized !== this.#minimized) this.emit((this.#minimized = minimized) ? 'minimize' : 'restore')
        this.emit('resize')
      } else this.emit(what)
    }
  }

  /* -------------------------------------------------------- everything else */

  const accelerator = (text) => text.split('+').map((part) => ({ return: 'Enter', meta: 'Super', plus: '=' }[part.toLowerCase()] ?? part)).join('+')
  const globalShortcut = {
    register(name, callback) {
      if (named.has(name)) return false
      try {
        const id = host.ask({ op: 'shortcut.add', text: accelerator(name) })
        shortcuts.set(id, callback)
        named.set(name, id)
        return true
      } catch { return false }
    },
    unregister(name) {
      if (!named.has(name)) return
      host.tell({ op: 'shortcut.remove', text: accelerator(name) })
      shortcuts.delete(named.get(name))
      named.delete(name)
    },
    unregisterAll() { for (const name of [...named.keys()]) globalShortcut.unregister(name) },
    isRegistered: (name) => named.has(name)
  }

  const Menu = { setApplicationMenu() {}, buildFromTemplate: (items) => ({ items }) }
  class Tray extends EventEmitter {
    #tip = 'Bloub'
    constructor() { super(); tray = this }
    isDestroyed() { return false }
    setToolTip(text) { this.#tip = text }
    setContextMenu({ items }) {
      menuClicks = new Map(items.map((item, i) => [`m${i}`, item.click]))
      host.tell({ op: 'tray', tooltip: this.#tip, items: items.map(({ click: _click, ...item }, i) => ({ ...item, id: `m${i}` })) })
    }
  }

  const dialog = {
    async showOpenDialog(_parent, { title, properties = [], filters }) {
      const filePaths = await host.request({ op: properties.includes('openDirectory') ? 'dialog.folders' : 'dialog.files', title, filters })
      return { canceled: !filePaths.length, filePaths }
    },
    async showSaveDialog(_parent, { title, defaultPath, filters }) {
      const [filePath = ''] = await host.request({ op: 'dialog.save', title, name: defaultPath && path.basename(defaultPath), filters })
      return { canceled: !filePath, filePath }
    },
    async showMessageBox(_parent, { title, message, detail }) {
      await host.request({ op: 'dialog.message', title, text: [message, detail].filter(Boolean).join('\n\n') })
      return { response: 0 }
    }
  }

  const open = async (target, args) => { try { await host.request({ op: 'open', text: target, args }); return '' } catch (error) { return error.message } }
  const shell = {
    openPath: open,
    /** With `/select` the file is marked. Started by the host, so that it comes to the front. */
    explore: (args) => open(path.join(env.SystemRoot || 'C:\\Windows', 'explorer.exe'), args),
    openExternal: async (url) => { const error = await open(url); if (error) throw new Error(error) },
    showItemInFolder: (file) => void shell.explore(`/select,"${path.normalize(file)}"`)
  }

  const utilityProcess = {
    fork(file, args) {
      const child = fork(file, args, { stdio: ['ignore', 2, 2, 'ipc'], serialization: 'advanced', windowsHide: true })
      const both = new EventEmitter()
      for (const name of ['message', 'exit', 'spawn']) child.on(name, (...all) => both.emit(name, ...all))
      child.on('error', (error) => { console.error('[tauri] helper process', error); both.emit('exit', 1) })
      both.postMessage = (message) => child.send(message)
      both.kill = () => child.kill()
      return both
    }
  }

  let locked = false
  const powerMonitor = Object.assign(new EventEmitter(), { getSystemIdleState: () => (locked ? 'locked' : 'active') })

  function heard(message) {
    const window = windows.get(message.win)
    if (message.ev === 'page') window?.webContents.heard(message.text)
    else if (message.ev === 'window') window?.happened(message)
    else if (message.ev === 'navigate') window?.webContents.navigate(message.url)
    else if (message.ev === 'open') window?.webContents.open(message.url)
    else if (message.ev === 'shortcut') shortcuts.get(message.id)?.()
    else if (message.ev === 'menu') menuClicks.get(message.id)?.()
    else if (message.ev === 'tray') tray?.emit('click')
    else if (message.ev === 'lock') powerMonitor.emit((locked = message.on) ? 'lock-screen' : 'unlock-screen')
    else if (message.ev === 'second-instance') app.emit('second-instance')
  }

  return {
    app, BrowserWindow, ipcMain, screen, globalShortcut, Menu, Tray, dialog, shell, utilityProcess, nativeImage, desktopCapturer, powerMonitor,
    clipboard: { writeText: (text) => host.tell({ op: 'clipboard', text: String(text) }) },
    net: { fetch: (...args) => fetch(...args) },
    // Who may use the microphone is settled in the host, see webview.rs.
    session: { defaultSession: { setPermissionRequestHandler() {} } },
    systemPreferences: { getAnimationSettings: () => ({ prefersReducedMotion: !host.ask({ op: 'animations' }) }) },
    safeStorage: createSafeStorage({
      dir: () => dirs.userData,
      secret: (data, protect) => Buffer.from(host.ask({ op: 'secret', text: data.toString('base64'), protect }), 'base64')
    })
  }
}

/**
 * Windows only lets the program in front bring another one to the front. With Electron that is the
 * main process. Here it is the host, so it passes that on before we start something.
 */
function letProgramsToFront(host) {
  const processes = require('node:child_process')
  const { spawn } = processes
  processes.spawn = (...args) => { host.tell({ op: 'front' }); return spawn(...args) }
}

/** An event whose usual end can be stopped. */
function preventable() {
  const event = { defaultPrevented: false, preventDefault() { event.defaultPrevented = true } }
  return event
}

module.exports = { createElectron, createSafeStorage }
