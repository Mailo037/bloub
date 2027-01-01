// Starts the Windows helper (host.ps1 with Host.cs) and speaks to it: one JSON
// object per line, one answer per request. It is started when Bloub first uses the PC
// and goes away after a few idle minutes.
const { spawn } = require('node:child_process')
const path = require('node:path')

const START_MS = 30000 // the first start compiles, and a virus scanner may want a look
const REPLY_MS = 12000
const IDLE_MS = 5 * 60 * 1000
/** Steps that hold a key or a mouse button for a moment. */
const PRESSES = new Set(['click', 'drag', 'type', 'keys', 'clear'])

/** An error whose message goes to the model as it is. */
class HostError extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
  }
}

/** PowerShell cannot read out of app.asar, so electron-builder leaves these files next to it. */
function scriptPath() {
  return path.join(__dirname, 'host.ps1').replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`)
}

function windowsPowerShell() {
  const root = process.env.SystemRoot || 'C:\\Windows'
  return path.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
}

function startHelper() {
  return spawn(windowsPowerShell(), ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath()], {
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe']
  })
}

/** In the Tauri version the windows belong to the program that started this one. */
const OWN_PIDS = [process.pid, Number(process.env.BLOUB_HOST_PID)].filter(Boolean)

/**
 * `ownPids`: processes whose windows are Bloub itself. `start` is replaced in tests.
 */
function createHost({ ownPids = OWN_PIDS, start = startHelper, idleMs = IDLE_MS, startMs = START_MS, replyMs = REPLY_MS } = {}) {
  let running = null
  let idleTimer = null
  /** The last helper ended in the middle of a step, so a key may still be down. */
  let mayHold = false

  function open() {
    if (running) return running
    const child = start()
    const helper = { child, waiting: new Map(), nextId: 1, errors: '', ready: null, closed: false }
    running = helper

    let settle
    helper.ready = new Promise((resolve, reject) => { settle = { resolve, reject } })
    helper.ready.catch(() => {}) // whoever asks gets the error
    const startTimer = setTimeout(() => fail(new HostError('start', 'The helper for PC control did not start in time.')), startMs)

    function fail(error, { kill = true } = {}) {
      if (helper.closed) return
      helper.closed = true
      if (running === helper) running = null
      clearTimeout(startTimer)
      settle.reject(error)
      for (const { reject, timer } of helper.waiting.values()) {
        clearTimeout(timer)
        reject(error)
      }
      helper.waiting.clear()
      if (kill) child.kill()
    }
    helper.fail = fail

    let rest = ''
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk) => {
      const lines = (rest + chunk).split('\n')
      rest = lines.pop()
      for (const line of lines) {
        let message
        try { message = JSON.parse(line) } catch { continue }
        if (message.ready) {
          clearTimeout(startTimer)
          settle.resolve()
          continue
        }
        const request = helper.waiting.get(message.id)
        if (!request) continue
        helper.waiting.delete(message.id)
        clearTimeout(request.timer)
        if (message.error) request.reject(new HostError(message.code || 'error', message.error))
        else request.resolve(message.result ?? {})
      }
    })
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk) => { helper.errors = (helper.errors + chunk).slice(-2000) })
    child.stdin.on('error', () => {})
    child.on('error', (error) => fail(new HostError('start', `The helper for PC control could not be started: ${error.message}`)))
    child.on('exit', (code) => {
      if (helper.errors) console.error('[computer] helper:', helper.errors.trim())
      const blocked = code === 3 || /execution_?policies|UnauthorizedAccess|ConstrainedLanguage/i.test(helper.errors)
      fail(new HostError('start', blocked
        ? 'Windows did not let the helper for PC control start. A virus scanner or a rule of this PC blocks it. The user has to allow it, trying again does not help.'
        : 'The helper for PC control stopped.'))
    })
    void send(helper, 'own', { pids: ownPids.map(String) }, startMs + replyMs).catch(() => {})
    if (mayHold) {
      mayHold = false
      void send(helper, 'stop', { all: true }, startMs + replyMs).catch(() => {})
    }
    return helper
  }

  function send(helper, op, args, timeout) {
    return new Promise((resolve, reject) => {
      const id = helper.nextId++
      const timer = setTimeout(() => {
        // Windows gives no way to break off a question to a program that hangs.
        // Without the helper it is over, and the next step starts a new one.
        if (PRESSES.has(op)) mayHold = true
        helper.fail(new HostError('timeout', 'Windows took too long to answer. The program may be busy. Look again.'))
      }, timeout)
      helper.waiting.set(id, { resolve, reject, timer })
      helper.child.stdin.write(JSON.stringify({ ...args, id, op }) + '\n')
    })
  }

  async function call(op, args = {}, { timeout = replyMs } = {}) {
    clearTimeout(idleTimer)
    const helper = open()
    try {
      await helper.ready
      return await send(helper, op, args, timeout)
    } finally {
      clearTimeout(idleTimer)
      if (!helper.closed) {
        idleTimer = setTimeout(close, idleMs)
        idleTimer.unref?.()
      }
    }
  }

  /** Ends the helper. It also ends by itself when Bloub is gone, because its input closes. */
  function close() {
    clearTimeout(idleTimer)
    if (!running) return
    // It lets go of everything by itself when its input ends.
    const { child } = running
    child.stdin.end()
    running.fail(new HostError('closed', 'PC control was stopped.'), { kill: false })
    setTimeout(() => child.kill(), 1500).unref?.()
  }

  return { call, close, warmUp: () => { open().ready.catch(() => {}) } }
}

module.exports = { createHost, HostError }
