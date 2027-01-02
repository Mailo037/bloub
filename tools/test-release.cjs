// What people do with the downloads, on a real Windows: start the portable one and the one from the
// zip, and update an installed Bloub from the app itself. First from the last version with Electron,
// then from this one. Run after `pnpm run dist`. It installs Bloub and uses his real data folder,
// so it only runs on GitHub.
const { spawn, execFileSync } = require('node:child_process')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')

if (!process.env.CI) throw new Error('This would change the Bloub on your PC. It only runs on GitHub.')
const LAST_ELECTRON = 'https://github.com/Mailo037/bloub/releases/download/v1.3.1/Bloub.Pet.Setup.1.3.1.exe'
const KEY = 'a-key-that-has-to-survive'
const { version } = require('../package.json')
const release = path.join(__dirname, '..', 'release')
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'bloub-release-'))
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const powershell = (code) => execFileSync('powershell.exe', ['-NoProfile', '-Command', code], { encoding: 'utf8' }).trim()

async function until(what, check, seconds = 60) {
  let last
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await wait(400)) {
    try { const value = await check(); if (value) return value } catch (error) { last = error }
  }
  throw new Error(`Timed out: ${what}`, { cause: last })
}
const stop = () => { try { execFileSync('taskkill', ['/im', 'Bloub Pet.exe', '/t', '/f'], { stdio: 'ignore' }) } catch { /* none runs */ } }
const processes = () => powershell('Get-CimInstance Win32_Process | Where-Object { $_.Path } | ForEach-Object { $_.Path }').split(/\r?\n/)

/** Starts a Bloub of this version and returns what tools/probe-release.cjs saw in him. */
async function look(exe, env = {}) {
  const out = path.join(temp, `${Date.now()}.json`)
  spawn(exe, [], { stdio: 'ignore', env: { ...process.env, BLOUB_MAIN: path.join(__dirname, 'probe-release.cjs'), PROBE_OUT: out, ...env } })
  const found = await until(`${exe} to start`, () => JSON.parse(fs.readFileSync(out, 'utf8')), 120)
  assert.ok(!found.error, found.error)
  assert.equal(found.specs.appVersion, version)
  assert.match(found.specs.builtWith, /^Tauri /)
  assert.equal(found.check.mode, 'packaged', 'he looks for updates')
  return found
}

/** Presses Next until the installer is through. Its last page starts Bloub. */
async function clickThrough() {
  const script = path.join(temp, 'click.ps1')
  fs.writeFileSync(script, `
Add-Type @'
using System; using System.Text; using System.Runtime.InteropServices;
public static class Clicker {
  delegate bool Each(IntPtr window, IntPtr more);
  [DllImport("user32.dll")] static extern bool EnumWindows(Each each, IntPtr more);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint id);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll")] static extern bool IsWindowEnabled(IntPtr window);
  [DllImport("user32.dll")] static extern IntPtr GetDlgItem(IntPtr window, int id);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr window, StringBuilder text, int max);
  [DllImport("user32.dll")] static extern bool PostMessage(IntPtr window, uint message, IntPtr a, IntPtr b);
  public static void Next(int owner) {
    EnumWindows((window, more) => {
      uint id; GetWindowThreadProcessId(window, out id);
      var button = GetDlgItem(window, 1);
      if (id != owner || !IsWindowVisible(window) || button == IntPtr.Zero || !IsWindowVisible(button) || !IsWindowEnabled(button)) return true;
      var title = new StringBuilder(200); GetWindowText(window, title, 200);
      var label = new StringBuilder(200); GetWindowText(button, label, 200);
      Console.WriteLine("     " + title + ": " + label);
      PostMessage(window, 0x111, (IntPtr)1, button);
      return true;
    }, IntPtr.Zero);
  }
}
'@
$seen = $false
for ($i = 0; $i -lt 180; $i++) {
  $setup = Get-Process | Where-Object { $_.Name -like 'Bloub.Pet.Setup*' }
  if ($setup) { $seen = $true; $setup | ForEach-Object { [Clicker]::Next($_.Id) } } elseif ($seen) { exit 0 }
  Start-Sleep -Milliseconds 700
}
exit 1`)
  await new Promise((resolve, reject) => spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script], { stdio: 'inherit' })
    .on('exit', (code) => code === 0 ? resolve() : reject(new Error('The installer did not finish'))))
}

/** One call into a page of the Electron version, over its debugging port. */
async function inPage(port, code) {
  const pages = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
  const socket = new WebSocket(pages.find(({ url }) => url.endsWith('/index.html')).webSocketDebuggerUrl)
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject })
  const answer = new Promise((resolve) => { socket.onmessage = ({ data }) => resolve(JSON.parse(data).result) })
  socket.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: code, awaitPromise: true, returnByValue: true } }))
  const { result, exceptionDetails } = await answer
  socket.close()
  if (exceptionDetails) throw new Error(JSON.stringify(exceptionDetails))
  return result.value
}

async function main() {
  const fresh = (name) => ({ BLOUB_USER_DATA: path.join(temp, `data-${name}`) })
  const first = async (name, exe) => {
    const { pages } = await look(exe, fresh(name))
    if (pages.includes('index.html') && pages.includes('onboarding.html')) return console.log(`PASS ${name} starts with the introduction`)
    console.log(`FAIL ${name} only shows ${pages}`)
    process.exitCode = 1
  }
  await first('portable', path.join(release, `Bloub Pet ${version}.exe`))
  const unzipped = path.join(temp, 'zip')
  fs.mkdirSync(unzipped)
  execFileSync(path.join(process.env.SystemRoot, 'System32', 'tar.exe'), ['-xf', path.join(release, `Bloub Pet-${version}-win.zip`), '-C', unzipped])
  await first('zip', path.join(unzipped, 'Bloub Pet.exe'))
  const helper = `require(${JSON.stringify(path.join(unzipped, 'app', 'electron', 'computer', 'host.cjs'))}).createHost().call('windows')
    .then(({ windows }) => { console.log(windows.length); process.exit(0) }, (error) => { console.error(error); process.exit(1) })`
  const windows = execFileSync(path.join(unzipped, 'node.exe'), ['-e', helper], { encoding: 'utf8', timeout: 60000 }).trim()
  console.log(`PASS the helper for mouse and keyboard sees ${windows} windows`)
  await wait(1500)
  stop()

  // The address ends like the one on GitHub, because Bloub names the file after it
  const setup = path.join(release, `Bloub Pet Setup ${version}.exe`)
  const server = http.createServer((_request, response) => {
    response.writeHead(200, { 'content-length': fs.statSync(setup).size })
    fs.createReadStream(setup).pipe(response)
  }).listen(0, '127.0.0.1')
  await new Promise((resolve) => server.once('listening', resolve))
  const url = `http://127.0.0.1:${server.address().port}/Bloub.Pet.Setup.${version}.exe`

  const old = path.join(temp, 'old-setup.exe')
  fs.writeFileSync(old, Buffer.from(await (await fetch(LAST_ELECTRON)).arrayBuffer()))
  execFileSync(old, ['/S'])
  const entry = () => powershell(`(Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run').'com.bloub.pet'`)
  const folder = await until('the old installation', () => [process.env.LOCALAPPDATA + '\\Programs', process.env.ProgramFiles]
    .flatMap((where) => ['bloub-pet', 'Bloub Pet'].map((name) => path.join(where, name))).find((where) => fs.existsSync(path.join(where, 'Bloub Pet.exe'))))
  const exe = path.join(folder, 'Bloub Pet.exe')
  assert.ok(fs.existsSync(path.join(folder, 'resources', 'app.asar')), 'the old one is Electron')
  // Chats without a message are never saved
  const history = require('../electron/chat/history.cjs')
  const data = path.join(process.env.APPDATA, 'bloub-pet')
  history.appendRecord(data, { role: 'user', content: 'Do you still know me?', ts: Date.now() }, history.createChat(data, 'A chat from before').id)
  spawn(exe, ['--remote-debugging-port=9333'], { stdio: 'ignore' })
  await until('the old Bloub', () => inPage(9333, '!!window.__bloubDebug'))
  await inPage(9333, `(async () => {
    await bloubPet.updateConfig({ onboarded: true, color: 'bleu', autostart: true })
    await bloubPet.setAudioApiKey('${KEY}')
  })()`)
  assert.match(JSON.stringify(await inPage(9333, 'bloubPet.listChats()')), /A chat from before/)
  assert.ok(entry().includes(exe), `starts with Windows: ${entry()}`)
  console.log(`PASS 1.3.1 runs in ${folder}`)

  const updated = async (from) => {
    await clickThrough()
    await until('Bloub after the update', () => { const all = processes(); return all.includes(exe) && all.includes(path.join(folder, 'node.exe')) })
    await wait(3000)
    assert.ok(processes().includes(exe), 'he stays')
    assert.ok(!fs.existsSync(path.join(folder, 'resources')), 'nothing of Electron is left')
    assert.equal(entry(), `"${exe}" --autostart`)
    stop()
    await wait(1500)
    console.log(`PASS the update from ${from}, and Bloub comes back`)
  }
  await inPage(9333, `void bloubPet.installUpdate({ downloadUrl: '${url}' })`)
  await updated('1.3.1')

  const same = ({ pages, key, config, chats }) => {
    assert.ok(!pages.includes('onboarding.html'), 'no introduction again')
    assert.equal(key, KEY)
    assert.equal(config.color, 'bleu')
    assert.equal(config.autostart, true)
    assert.ok(JSON.stringify(chats).includes('A chat from before'), JSON.stringify(chats))
  }
  same(await look(exe, { PROBE_UPDATE: url }))
  console.log('PASS settings, key and chats are still there')
  await updated(version)
  same(await look(exe))
  console.log('PASS and again after the second update')
}
main().then(() => { stop(); process.exit() }, (error) => { console.error(error); stop(); process.exit(1) })
