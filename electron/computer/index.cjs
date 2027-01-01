// Puts the parts of PC control together for main.cjs.
const { spawn } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const { createHost } = require('./host.cjs')
const { createScreen } = require('./screen.cjs')
const { createBar } = require('./bar.cjs')
const { createControl } = require('./control.cjs')

/** Only Windows for now. The helper speaks to Windows itself. */
const available = () => process.platform === 'win32'

/** Opens a folder, or the one a file is in, with the file marked. Never the file itself, it could be a program. */
async function showFile(shell, file) {
  const stat = await fs.promises.stat(file).catch(() => null)
  if (!stat) return
  if (stat.isDirectory()) return void shell.openPath(file)
  if (shell.explore) return void shell.explore(`/select,"${file}"`) // the Tauri version
  // Always in a new window. In the one Bloub works in this would change what is selected.
  spawn(path.join(process.env.SystemRoot || 'C:\\Windows', 'explorer.exe'), [`/select,"${file}"`], { windowsVerbatimArguments: true, stdio: 'ignore' })
    .on('error', () => shell.showItemInFolder(file)).unref()
}

/** `electron`: the parts of Electron it needs. For the rest see bar.cjs and control.cjs. */
function createPcControl({ electron, options, load, windows, petIgnores, onStop, openUrl, ownShortcuts, drafting, host = createHost() }) {
  const bar = createBar({ electron, options, load, windows, petIgnores, onStop, drafting, showFile: (file) => void showFile(electron.shell, file) })
  const control = createControl({ host, screen: createScreen(electron), ui: bar, openUrl, ownShortcuts })
  electron.powerMonitor?.on('lock-screen', () => { if (bar.busy) onStop() })
  return { turn: control.turn, bar, close: () => { bar.end(); host.close() } }
}

module.exports = { createPcControl, available }
