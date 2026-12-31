// Starts the speech model when it is needed and ends it when nobody talks any more.
// It runs in its own process: it fills a lot of memory, and Bloub must not stand still while it reads.
const { fork } = require('node:child_process')
const path = require('node:path')

const WORKER = path.join(__dirname, 'worker.cjs')

/** Outside of Electron, for the tests. */
function plainProcess() {
  const child = fork(WORKER, { serialization: 'advanced' })
  return {
    send: (message) => child.send(message),
    onMessage: (cb) => child.on('message', cb),
    onExit: (cb) => child.on('exit', cb),
    kill: () => child.kill()
  }
}

function electronProcess(utilityProcess) {
  const child = utilityProcess.fork(WORKER, [], { serviceName: 'Bloub speech' })
  return {
    send: (message) => child.postMessage(message),
    onMessage: (cb) => child.on('message', cb),
    onExit: (cb) => child.on('exit', cb),
    // A process that has not started yet can't be ended, so that waits until it has.
    kill: () => { if (!child.kill()) child.once('spawn', () => child.kill()) }
  }
}

const CLOSED = 'The speech model was closed.'
const LOADING = {
  failed: 'The speech model does not start. Close some apps, or download it again in Settings → Voice.',
  slow: 'The speech model takes too long to start. Close some apps and try again.'
}
const READING = {
  failed: 'The speech model could not read this recording.',
  slow: 'The speech model took too long. Try a shorter recording.'
}
const BROKEN = 'The speech engine does not work on this PC. Install Bloub again, or choose another service in Settings → Voice.'

function createEngine({ start = plainProcess, idleMs = 5 * 60_000 } = {}) {
  let running = null
  let idle = null
  let line = Promise.resolve()
  /** Work that has not begun yet. */
  const waiting = new Set()

  /** One after the other: two models at once would need twice the memory. */
  function next(model, work) {
    clearTimeout(idle)
    const job = { id: model.id, stopped: false }
    waiting.add(job)
    const done = line.then(() => {
      waiting.delete(job)
      // The work before this one has just set the timer.
      clearTimeout(idle)
      if (job.stopped) throw new Error(CLOSED)
      return work()
    })
    line = done.catch(() => {}).then(() => {
      clearTimeout(idle)
      idle = setTimeout(unload, idleMs)
      idle.unref()
    })
    return done
  }

  function unload() {
    clearTimeout(idle)
    const last = running
    running = null
    last?.end()
    return last?.gone
  }

  /** Ends the work with one model, or with all of them. Done when its files are free again. */
  async function stop(id) {
    for (const job of waiting) if (!id || job.id === id) job.stopped = true
    if (!id || running?.id === id) await Promise.race([unload(), new Promise((resolve) => setTimeout(resolve, 5000).unref())])
  }

  function launch(model) {
    const child = start()
    const requests = new Map()
    let count = 0
    let over = false
    let free
    const self = {
      id: model.id,
      gone: new Promise((resolve) => { free = resolve }),
      /** `words` is what the person reads if it fails. The engine's own words are only for the log. */
      ask(message, limitMs, words) {
        return new Promise((resolve, reject) => {
          if (over) return reject(new Error(CLOSED))
          const id = ++count
          const timer = setTimeout(() => { if (running === self) running = null; self.end(words.slow) }, limitMs)
          requests.set(id, { resolve, reject, timer, words })
          child.send({ id, ...message })
        })
      },
      end(reason = CLOSED) {
        over = true
        for (const { reject, timer } of requests.values()) { clearTimeout(timer); reject(new Error(reason)) }
        requests.clear()
        child.kill()
      }
    }
    child.onMessage(({ id, ok, text, error, broken }) => {
      const request = requests.get(id)
      if (!request) return
      requests.delete(id)
      clearTimeout(request.timer)
      if (ok) request.resolve(text ?? '')
      else request.reject(new Error(broken ? BROKEN : request.words.failed, { cause: error }))
    })
    child.onExit(() => {
      if (running === self) running = null
      if (!over) self.end('The speech model stopped. This PC may not have enough free memory. Close some apps and try again.')
      free()
    })
    running = self
    return self
  }

  async function ready(model) {
    if (running?.id === model.id) return running
    unload()
    const worker = launch(model)
    try {
      await worker.ask({ load: model }, 120_000, LOADING)
    } catch (error) {
      if (running === worker) unload()
      throw error
    }
    return worker
  }

  return {
    /** Loads the model while the person is still talking. */
    prepare: (model) => next(model, () => ready(model)).then(() => {}),
    transcribe: (model, samples) => next(model, async () => {
      const worker = await ready(model)
      // A slow PC needs longer than the recording, but not ten times as long.
      return worker.ask({ transcribe: { samples } }, 60_000 + samples.length / 16 * 10, READING)
    }),
    stop,
    get running() { return !!running }
  }
}

module.exports = { createEngine, electronProcess }
