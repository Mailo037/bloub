// What the Tauri program starts. It puts our stand-in where `require('electron')` looks,
// then runs the same main process as the Electron version.
const Module = require('node:module')
const { Console } = require('node:console')
const path = require('node:path')

// stdout belongs to the host. Everything said by anyone else goes to stderr.
globalThis.console = new Console(process.stderr)
process.stdout.write = process.stderr.write.bind(process.stderr)

// Electron keeps running after an error nobody caught, and so do we.
process.on('uncaughtException', (error) => console.error('[main] uncaught', error))

const { createElectron } = require('./electron.cjs')
const electron = createElectron({ real: true })
const load = Module._load
Module._load = function (request, ...rest) {
  return request === 'electron' ? electron : load.call(this, request, ...rest)
}

// A test starts itself instead, and then the main process. As the main module, the way Electron does
// it: a main process that somebody else requires takes this for a test and leaves out the introduction.
Module._load(path.resolve(process.env.BLOUB_MAIN || path.join(__dirname, '..', '..', 'electron', 'main.cjs')), null, true)
