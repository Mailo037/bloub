// Runs inside a finished Bloub for tools/test-release.cjs: starts him and writes down what he knows.
const { app, BrowserWindow, safeStorage } = require('electron')
const fs = require('node:fs')
const path = require('node:path')

const { PROBE_OUT: out, PROBE_UPDATE: update, BLOUB_ROOT: root } = process.env
for (const name of ['BLOUB_MAIN', 'PROBE_OUT', 'PROBE_UPDATE']) delete process.env[name]
require(path.join(root, 'electron', 'main.cjs'))

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
async function look() {
  let pages = []
  let pet
  for (let i = 0; i < 120 && !pet; i++) {
    await wait(250)
    pet = BrowserWindow.getAllWindows().find((window) => window.webContents.getURL().endsWith('/index.html'))
    if (pet && !(await pet.webContents.executeJavaScript('!!window.__bloubDebug').catch(() => false))) pet = null
  }
  await wait(2500)
  pages = BrowserWindow.getAllWindows().map((window) => window.webContents.getURL().split('/').pop())
  const ask = (code) => pet.webContents.executeJavaScript(code)
  const saved = JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), 'bloub-pet.config.json'), 'utf8'))
  const key = saved.audio?.apiKeyEnc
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
