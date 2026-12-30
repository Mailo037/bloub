// Activity Recall: indexing, retention and the shell spool.
// Plain Node, no app needed; run with: node tools/test-recall-index.cjs
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const indexEngine = require('../electron/recall/index-engine.cjs')
const spool = require('../electron/recall/spool.cjs')
const store = require('../electron/recall/store.cjs')

const HOUR = 3600_000
const DAY = 24 * HOUR
const retentionDays = 14
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'bloub-recall-'))
const eventsFile = store.eventsFile(userData)

let clock = Date.now()
Date.now = () => clock
let count = 0
// Umlauts and dashes take more bytes than characters: that used to break the offset.
const event = (ts) => ({ ts, source: 'app', kind: 'focus', app: 'Firefox', title: `Besprechung für Büro – ${count++}`, text: '' })
const index = () => indexEngine.indexEvents({ userData, retentionDays }).indexed
const storedTs = () => fs.readFileSync(eventsFile, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line).ts)

try {
  // A full retention period of history, then one run per hour.
  store.appendEvents(userData, Array.from({ length: 14 * 24 }, (_, i) => event(clock - 14 * DAY + 60_000 + i * HOUR)))
  assert.equal(index(), 14 * 24)
  for (let hour = 0; hour < 30; hour++) {
    clock += HOUR
    store.appendEvents(userData, [event(clock - 2000), event(clock - 1000)])
    assert.equal(index(), 2, `hour ${hour}: both new events are indexed`)
    assert.ok(storedTs().every((ts) => ts >= clock - retentionDays * DAY), 'expired events are removed')
  }
  assert.equal(index(), 0, 'nothing is indexed twice')
  const rows = () => indexEngine.createQueryEngine(userData).search({ query: 'besprechung', limit: 10_000 }).rows
  assert.equal(rows()[0].title, `Besprechung für Büro – ${count - 1}`)
  assert.equal(new Set(rows().map((r) => r.title)).size, rows().length)

  // Commands from the shell can arrive long after they were typed, behind newer events.
  store.appendEvents(userData, [event(clock - 30 * DAY), event(clock - 13.5 * DAY)])
  index()
  assert.ok(storedTs().every((ts) => ts >= clock - retentionDays * DAY), 'late events that are too old are removed')
  clock += DAY
  store.appendEvent(userData, event(clock))
  index()
  assert.ok(storedTs().every((ts) => ts >= clock - retentionDays * DAY), 'late events expire on time')

  // A locked file (backup, virus scanner) only delays the run.
  const { openSync } = fs
  store.appendEvent(userData, event(clock))
  fs.openSync = () => {
    throw new Error('EBUSY: resource busy or locked')
  }
  assert.equal(index(), 0)
  fs.openSync = openSync
  assert.equal(index(), 1)

  // An unfinished last line waits for its rest.
  fs.appendFileSync(eventsFile, `{"ts":${clock},"source":"app","kind":"focus","title":"torn`)
  assert.equal(index(), 0)
  fs.appendFileSync(eventsFile, ' line"}\n')
  assert.equal(index(), 1)

  // An index written by the old version is rebuilt from events.jsonl.
  const stateFile = path.join(userData, 'recall', 'index', 'state.json')
  fs.writeFileSync(stateFile, JSON.stringify({ v: 1, offset: 12345 }))
  assert.equal(index(), storedTs().length)
  assert.equal(new Set(rows().map((r) => r.title)).size, rows().length)

  // Statistics follow the file.
  const before = store.storeStats(userData)
  store.appendEvent(userData, event(clock))
  assert.equal(store.storeStats(userData).lines, before.lines + 1)

  // Shell spool: byte order mark, unfinished line, empty files are removed.
  const dir = spool.spoolDir(userData)
  const file = path.join(dir, 'pwsh-1-1.jsonl')
  fs.mkdirSync(dir, { recursive: true })
  const command = (cmd) => JSON.stringify({ v: 1, host: 'pwsh', pid: 1, ts: clock, cmd, cwd: 'C:\\', exit: 0, durMs: 1 })
  fs.writeFileSync(file, `\uFEFF${command('git status')}\r\n${command('git pull').slice(0, 20)}`)
  assert.equal(spool.drainOnce(userData).consumed, 1)
  fs.appendFileSync(file, `${command('git pull').slice(20)}\r\n`)
  assert.equal(spool.drainOnce(userData).consumed, 1)
  spool.drainOnce(userData)
  assert.deepEqual(fs.readdirSync(dir), [])

  console.log('Recall indexing, retention, statistics and spool handling passed.')
} finally {
  fs.rmSync(userData, { recursive: true, force: true })
}
