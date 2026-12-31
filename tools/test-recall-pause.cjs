// Activity: nothing is recorded while it is off or paused, no matter where it comes
// from. Real recorder, fake PowerShell. Run with: node tools/test-recall-pause.cjs
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { PassThrough } = require('node:stream')

const running = {}
require('node:child_process').spawn = (_exe, args) => {
  const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), kill() {} })
  running[args.at(-1).includes('GetText') ? 'clipboard' : 'focus'] = child
  return child
}
const recall = require('../electron/recall/orchestrator.cjs')
const store = require('../electron/recall/store.cjs')

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'bloub-recall-'))
const spool = path.join(userData, 'recall-spool', 'pwsh.jsonl')
fs.mkdirSync(path.dirname(spool), { recursive: true })

const say = async (from, event) => { running[from].stdout.write(JSON.stringify({ ts: Date.now(), ...event }) + '\n'); await wait(10) }
const focus = (title) => say('focus', { app: 'App', title })
const copy = (text) => say('clipboard', { text })
const type = (cmd) => fs.appendFileSync(spool, JSON.stringify({ v: 1, host: 'pwsh', ts: Date.now(), cmd, cwd: '/' }) + '\n')
let known = 0
/** What was recorded since the last question, sorted. */
const recorded = () => {
  const all = fs.readFileSync(store.eventsFile(userData), 'utf8').trim().split('\n').map((line) => JSON.parse(line))
  return all.slice(known, known = all.length).map((ev) => ev.text || ev.title).sort()
}

async function main() {
  const config = { recall: { ...recall.recallDefaults(), enabled: true, clipboard: true } }
  type('while Bloub was closed')
  recall.startRecall({ userData, getCfg: () => config })
  await focus('Notes')
  await copy('one')
  await wait(2100)
  assert.deepEqual(recorded(), ['Notes', 'one', 'while Bloub was closed'])
  console.log('PASS windows, copied text and commands are recorded')

  // Paused by hand. What was typed just before still counts, what comes during the pause does not.
  type('before')
  recall.setManualPaused(true)
  await focus('Diary')
  await copy('two')
  type('during')
  recall.setManualPaused(false)
  type('after')
  await wait(2100)
  assert.deepEqual(recorded(), ['after', 'before'])
  console.log('PASS a pause stops all of them')

  // A window that looks private starts a pause by itself, the next one ends it.
  await focus('Sign in to your bank')
  assert.equal(recall.isAutoPaused(), true)
  await copy('secret')
  type('login --token')
  await focus('Music')
  assert.equal(recall.isAutoPaused(), false)
  await copy('three')
  await wait(2100)
  assert.deepEqual(recorded(), ['Music', 'three'])
  console.log('PASS private windows are left out')

  // Terminals keep writing while it is off. That must not turn up later.
  config.recall.enabled = false
  recall.refreshProducers()
  type('while it was off')
  config.recall.enabled = true
  recall.refreshProducers()
  await wait(2100)
  assert.equal(recorded().length, 0)
  recall.stopRecall()
  config.recall.enabled = false
  type('closed and off')
  recall.startRecall({ userData, getCfg: () => config })
  assert.equal(fs.readFileSync(spool, 'utf8'), '')
  recall.stopRecall()
  console.log('PASS nothing from the time it was off')
}
main().then(() => process.exit(0)).catch((error) => { console.error('FAIL', error); process.exit(1) })
