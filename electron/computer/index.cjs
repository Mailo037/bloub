// Puts the parts of PC control together for main.cjs.
const { createHost } = require('./host.cjs')
const { createScreen } = require('./screen.cjs')
const { createBar } = require('./bar.cjs')
const { createControl } = require('./control.cjs')

/** Only Windows for now. The helper speaks to Windows itself. */
const available = () => process.platform === 'win32'

/** `electron`: the parts of Electron it needs. For the rest see bar.cjs and control.cjs. */
function createPcControl({ electron, options, load, windows, petIgnores, onStop, openUrl, ownShortcuts, host = createHost() }) {
  const bar = createBar({ electron, options, load, windows, petIgnores, onStop })
  const control = createControl({ host, screen: createScreen(electron), ui: bar, openUrl, ownShortcuts })
  electron.powerMonitor?.on('lock-screen', () => { if (bar.busy) onStop() })
  return { turn: control.turn, bar, close: () => { bar.end(); host.close() } }
}

module.exports = { createPcControl, available }
