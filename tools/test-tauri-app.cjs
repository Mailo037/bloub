// The Tauri version on a real Windows: what only the host and WebView2 can do, with the real
// pages. Run after both builds: node tools/run-tauri.cjs test-tauri-app
// SHOTS=<folder> also saves pictures.
const { app, BrowserWindow, desktopCapturer, globalShortcut, nativeImage, powerMonitor, safeStorage, screen } = require('electron')
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const assert = require('node:assert/strict')

app.commandLine.appendSwitch('use-fake-device-for-media-stream')
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'bloub-tauri-app-'))
app.setPath('userData', userData)
const configFile = path.join(userData, 'bloub-pet.config.json')
fs.writeFileSync(configFile, JSON.stringify({ onboarded: true, color: 'bleu', eventsEnabled: false }))
require(path.join(process.env.BLOUB_ROOT, 'electron', 'main.cjs'))

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
async function until(what, check, ms = 15000) {
  const end = Date.now() + ms
  let last
  for (;;) {
    try { const value = await check(); if (value) return value } catch (error) { last = error }
    if (Date.now() > end) throw new Error(`Timed out: ${what}`, { cause: last })
    await delay(50)
  }
}
const windowOf = (page) => BrowserWindow.getAllWindows().find((window) => window.webContents.getURL().endsWith(`/${page}.html`))
const powershell = (code) => execFileSync('powershell.exe', ['-NoProfile', '-Command', code], { encoding: 'utf8' }).trim()
async function shot(name) {
  if (!process.env.SHOTS) return
  const [source] = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 4000, height: 4000 } })
  fs.writeFileSync(path.join(process.env.SHOTS, `${name}.png`), source.thumbnail.toPNG())
}

const tests = {
  async 'the pet'() {
    const pet = await until('the pet', () => windowOf('index'))
    await until('its page', () => pet.webContents.executeJavaScript('!!window.__bloubDebug'))
    assert.ok(pet.isVisible() && pet.isAlwaysOnTop())
    const { width, height } = pet.getBounds()
    assert.deepEqual([width, height], [620, 620])
    const [w, h] = await pet.webContents.executeJavaScript('[innerWidth, innerHeight]')
    assert.deepEqual([w, h], [620, 620], 'the page is as large as its window')
    await delay(800)
    await shot('pet')
  },

  async 'the chat and the settings'() {
    const pet = windowOf('index')
    await pet.webContents.executeJavaScript('bloubPet.openChatWindow()')
    await until('the chat', () => windowOf('chat')?.isVisible())
    await until('the message field', () => windowOf('chat').webContents.executeJavaScript('!!document.querySelector("#standalone-input")'))
    await delay(900)
    await shot('chat')
    await pet.webContents.executeJavaScript('bloubPet.toggleSettings()')
    await until('the settings', () => windowOf('settings')?.isVisible())
    await delay(900)
    await shot('settings')
    const config = await windowOf('settings').webContents.executeJavaScript('bloubPet.getConfig()')
    assert.equal(config.color, 'bleu')
    const settings = windowOf('settings')
    assert.equal(await settings.webContents.executeJavaScript('document.visibilityState'), 'visible')
    await settings.webContents.executeJavaScript('bloubPet.closeSettings()')
    await until('the settings to close', () => settings.isDestroyed() || !settings.isVisible())
    if (!settings.isDestroyed()) await until('its page to sleep', async () => (await settings.webContents.executeJavaScript('document.visibilityState')) === 'hidden')
  },

  async 'dropped files'() {
    const chat = windowOf('chat')
    const file = path.join(userData, 'grüße.txt')
    fs.writeFileSync(file, 'hello')
    await chat.webContents.executeJavaScript(`addEventListener('drop', (event) => { globalThis.fell = [...event.dataTransfer.files].map((file) => bloubPet.pathForFile(file)) })`)
    const data = { items: [], files: [file], dragOperationsMask: 1 }
    for (const type of ['dragEnter', 'dragOver', 'drop']) await chat.webContents.devtools('Input.dispatchDragEvent', { type, x: 200, y: 200, data })
    assert.deepEqual(await until('the drop', () => chat.webContents.executeJavaScript('globalThis.fell')), [file])
    await until('the file in the chat', () => chat.webContents.executeJavaScript(`document.body.innerText.includes('grüße.txt')`))
    await shot('dropped')
  },

  async 'the microphone'() {
    const code = (what) => `navigator.mediaDevices.getUserMedia({ ${what}: true }).then((stream) => stream.getTracks().length, (error) => error.name)`
    assert.equal(await windowOf('chat').webContents.executeJavaScript(code('audio')), 1)
    assert.equal(await windowOf('chat').webContents.executeJavaScript(code('video')), 'NotAllowedError', 'nothing but the microphone')
  },

  async 'pictures of the screen'() {
    const { bounds, scaleFactor, id } = screen.getPrimaryDisplay()
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 800, height: 800 } })
    const { thumbnail } = sources.find((source) => source.display_id === String(id))
    const size = thumbnail.getSize()
    assert.equal(Math.max(size.width, size.height), 800)
    assert.ok(Math.abs(thumbnail.getAspectRatio() - bounds.width / bounds.height) < 0.01)
    const pixels = thumbnail.toBitmap()
    assert.equal(pixels.length, size.width * size.height * 4)
    assert.ok(new Set(pixels).size > 20, 'there is something on it')
    const jpeg = thumbnail.resize({ width: 400 }).toJPEG(82)
    assert.deepEqual([...jpeg.subarray(0, 3)], [0xff, 0xd8, 0xff])
    assert.equal(nativeImage.createFromBitmap(Buffer.from([255, 0, 0, 255]), { width: 1, height: 1 }).toPNG().subarray(1, 4).toString(), 'PNG')

    // What is protected stays out: a red window in front of everything.
    const red = new BrowserWindow({ x: 50, y: 50, width: 300, height: 300, alwaysOnTop: true, backgroundColor: '#ff0000' })
    red.loadURL('data:text/html,<body style="background:red">')
    const middle = async () => {
      const [{ thumbnail: now }] = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 9999, height: 9999 } })
      const at = (Math.round(200 * scaleFactor) * now.getSize().width + Math.round(200 * scaleFactor)) * 4
      return [...now.toBitmap().subarray(at, at + 4)].join()
    }
    await until('the red window', async () => (await middle()) === '0,0,255,255')
    red.setContentProtection(true)
    await until('the red window to stay out', async () => (await middle()) !== '0,0,255,255')
    red.destroy()
  },

  async 'secrets'() {
    assert.ok(safeStorage.isEncryptionAvailable())
    assert.equal(safeStorage.decryptString(safeStorage.encryptString('sk-tëst')), 'sk-tëst')
  },

  async 'shortcuts'() {
    let pressed = 0
    assert.ok(globalShortcut.register('Ctrl+Alt+F9', () => pressed++))
    powershell(`Add-Type -A System.Windows.Forms; [System.Windows.Forms.SendKeys]::SendWait('^%{F9}')`)
    await until('the shortcut', () => pressed === 1)
    globalShortcut.unregister('Ctrl+Alt+F9')
  },

  async 'a locked PC'() {
    const states = []
    for (const name of ['lock-screen', 'unlock-screen']) powerMonitor.on(name, () => states.push(powerMonitor.getSystemIdleState(60)))
    // Windows can not be locked in a test, so this says what Windows would say.
    powershell(`$t = Add-Type -PassThru -Name W -Namespace B -MemberDefinition '[DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr FindWindowEx(IntPtr p, IntPtr a, string c, string t); [DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr h, uint m, IntPtr w, IntPtr l);'
      $h = $t::FindWindowEx([IntPtr](-3), 0, 'BloubLock', [NullString]::Value)
      7, 8 | % { [void]$t::SendMessage($h, 0x2B1, $_, 0) }`)
    await until('both messages', () => states.length === 2)
    assert.deepEqual(states, ['locked', 'active'])
  },

  async 'start with Windows'() {
    const value = () => powershell(`(Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run').'com.bloub.pet'`)
    const before = value()
    if (before) return console.log('     skipped: it is set on this PC')
    const set = (on) => windowOf('chat').webContents.executeJavaScript(`bloubPet.updateConfig({ autostart: ${on} })`)
    await set(true)
    await until('the entry', () => /^".+\.exe" --autostart$/.test(value()))
    await set(false)
    await until('no entry', () => !value())
  },

  async 'a page that crashed'() {
    const pet = windowOf('index')
    let gone = null
    pet.webContents.once('render-process-gone', (_event, details) => { gone = details.reason })
    pet.webContents.forcefullyCrashRenderer()
    await until('the news', () => gone === 'crashed')
    await until('the pet to be back', () => windowOf('index')?.webContents.executeJavaScript('!!window.__bloubDebug'), 20000)
    assert.ok(windowOf('index').isVisible())
  }
}

async function main() {
  await app.whenReady()
  let failed = 0
  for (const [name, test] of Object.entries(tests)) {
    try { await test(); console.log(`PASS ${name}`) } catch (error) { failed++; console.error(`FAIL ${name}`, error); await shot(`failed-${failed}`).catch(() => {}) }
  }
  app.exit(failed ? 1 : 0)
}
main()
