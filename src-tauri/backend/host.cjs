// The line to the Tauri program that started this process: one JSON message per line,
// ours on stdout, its answers and events on stdin.
const fs = require('node:fs')
const { Worker, MessageChannel, receiveMessageOnPort } = require('node:worker_threads')

/** Reads stdin apart from everything else, so that we can wait for an answer without letting go. */
const READER = `
const { workerData: { port, count } } = require('node:worker_threads')
const fs = require('node:fs')
const tell = (text) => { port.postMessage(text); Atomics.add(count, 0, 1); Atomics.notify(count, 0) }
const part = Buffer.alloc(65536)
let rest = []
for (;;) {
  let size = 0
  try { size = fs.readSync(0, part, 0, part.length, null) } catch (error) { if (error.code === 'EAGAIN') continue }
  if (!size) break
  let from = 0
  for (let at; (at = part.subarray(0, size).indexOf(10, from)) >= 0; from = at + 1) {
    rest.push(Buffer.from(part.subarray(from, at)))
    tell(Buffer.concat(rest).toString('utf8'))
    rest = []
  }
  if (from < size) rest.push(Buffer.from(part.subarray(from, size)))
}
tell(null)
`

function connectHost({ onEvent, onGone }) {
  const count = new Int32Array(new SharedArrayBuffer(4))
  const { port1, port2 } = new MessageChannel()
  new Worker(READER, { eval: true, workerData: { port: port2, count }, transferList: [port2] }).unref()

  const trace = process.env.BLOUB_TRACE ? (arrow, text) => console.error(arrow, text.slice(0, 240)) : () => {}
  const waiting = new Map() // answers somebody awaits
  let early = [] // what arrived while we waited for something else
  let next = 0

  function write(message) {
    const text = JSON.stringify(message)
    trace('->', text)
    let line = Buffer.from(`${text}\n`)
    while (line.length) {
      try { line = line.subarray(fs.writeSync(1, line)) } catch (error) {
        if (error.code === 'EAGAIN') continue
        return onGone()
      }
    }
  }
  function handle(text) {
    if (text === null) return onGone()
    trace('<-', text)
    const message = JSON.parse(text)
    if (message.re === undefined) return onEvent(message)
    const job = waiting.get(message.re)
    waiting.delete(message.re)
    if (message.error !== undefined) job?.reject(new Error(message.error))
    else job?.resolve(message.value)
  }
  function catchUp() {
    const missed = early
    early = []
    for (const text of missed) handle(text)
  }
  port1.on('message', (text) => { catchUp(); handle(text) })

  return {
    /** Says something and goes on. */
    tell: write,
    /** Waits for the answer on the spot, because Electron answers these on the spot too. */
    ask(message) {
      const re = ++next
      write({ ...message, id: re })
      for (;;) {
        const seen = Atomics.load(count, 0)
        for (let got; (got = receiveMessageOnPort(port1));) {
          const text = got.message
          const answer = text?.startsWith(`{"re":${re},`) ? JSON.parse(text) : null
          if (!answer) { early.push(text); if (text === null) return onGone(); continue }
          if (early.length) setImmediate(catchUp)
          if (answer.error !== undefined) throw new Error(answer.error)
          return answer.value
        }
        Atomics.wait(count, 0, seen, 1000)
      }
    },
    /** For what takes a person, like a dialog. */
    request(message) {
      const re = ++next
      return new Promise((resolve, reject) => {
        waiting.set(re, { resolve, reject })
        write({ ...message, id: re })
      })
    }
  }
}

module.exports = { connectHost }
