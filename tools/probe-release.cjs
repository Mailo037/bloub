// Runs inside a finished Bloub for tools/test-release.cjs: starts him and writes down what he knows.
const { app, BrowserWindow, safeStorage } = require('electron')
const fs = require('node:fs')
const Module = require('node:module')
const path = require('node:path')

const { PROBE_OUT: out, PROBE_UPDATE: update, BLOUB_ROOT: root } = process.env
for (const name of ['BLOUB_MAIN', 'PROBE_OUT', 'PROBE_UPDATE']) delete process.env[name]
// As the program does it, and not as a test, see src-tauri/backend/start.cjs
Module._load(path.join(root, 'electron', 'main.cjs'), null, true)

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
async function look() {
  let pet
  for (let i = 0; i < 120 && !pet; i++) {
    await wait(250)
    pet = BrowserWindow.getAllWindows().find((window) => window.webContents.getURL().endsWith('/index.html'))
    if (pet && !(await pet.webContents.executeJavaScript('!!window.__bloubDebug').catch(() => false))) pet = null
  }
  const ask = (code) => pet.webContents.executeJavaScript(code)
  const open = () => BrowserWindow.getAllWindows().map((window) => window.webContents.getURL().split('/').pop())
  await wait(2500)
  // The introduction of a first start takes its time on a slow PC
  for (let i = 0; i < 80 && !open().includes('onboarding.html') && !(await ask('bloubPet.getConfig()')).onboarded; i++) await wait(250)
  const pages = open()
  // Not there before the first setting is saved
  const file = path.join(app.getPath('userData'), 'bloub-pet.config.json')
  const key = fs.existsSync(file) && JSON.parse(fs.readFileSync(file, 'utf8')).audio?.apiKeyEnc
  const found = {
    pages, key: key && safeStorage.decryptString(Buffer.from(key, 'base64')),
    config: await ask('bloubPet.getConfig()'), chats: await ask('bloubPet.listChats()'),
    specs: await ask('bloubPet.getAppSpecs()'), check: await ask('bloubPet.checkForUpdates()')
  }
  fs.writeFileSync(out, JSON.stringify(found))
  if (update) await ask(`void bloubPet.installUpdate(${JSON.stringify({ downloadUrl: update })})`)
  else app.exit(0)
}
look().catch((error) => { fs.writeFileSync(out, JSON.stringify({ error: String(error.stack) })); app.exit(1) })
