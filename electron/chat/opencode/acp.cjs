// Agent Client Protocol connection: newline-delimited JSON-RPC 2.0 over the
// stdin/stdout of `opencode acp`.
const { spawn, execFile } = require('node:child_process')
const { commandFor } = require('./locate.cjs')

const STDERR_KEEP = 4000

class AcpError extends Error {
  constructor(error, method) {
    super(error?.message || `${method} failed`)
    this.name = 'AcpError'
    this.code = error?.code
    this.data = error?.data
  }
}

/**
 * onUpdate(sessionId, update)  session/update notifications
 * onRequest(method, params)    requests from opencode; return the result, or undefined to refuse
 * onClose(reason)              the process ended (once)
 */
function connect({ file, cwd, env, onUpdate, onRequest, onClose }) {
  const { command, args, options } = commandFor(file, ['acp'])
  let child
  try {
    child = spawn(command, args, { ...options, cwd, env, stdio: ['pipe', 'pipe', 'pipe'] })
  } catch (error) {
    // For example a broken download, or a build for another processor
    throw new Error(`opencode could not be started: ${error.message}`)
  }
  const pending = new Map()
  let nextId = 1
  let buffer = ''
  let stderr = ''
  let closed = false

  function close(reason) {
    if (closed) return
    closed = true
    for (const { reject, timer } of pending.values()) {
      clearTimeout(timer)
      reject(new Error(reason))
    }
    pending.clear()
    onClose?.(reason)
  }

  function write(message) {
    if (closed || !child.stdin.writable) return
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n')
  }

  async function answer(message) {
    let result
    try {
      result = await onRequest?.(message.method, message.params)
    } catch {
      result = undefined
    }
    if (result === undefined) write({ id: message.id, error: { code: -32601, message: `Not supported: ${message.method}` } })
    else write({ id: message.id, result })
  }

  function receive(line) {
    let message
    try {
      message = JSON.parse(line)
    } catch {
      return // not a protocol line
    }
    if (message.method) {
      if (message.id !== undefined) void answer(message)
      else if (message.method === 'session/update') onUpdate?.(message.params?.sessionId, message.params?.update || {})
      return
    }
    const entry = pending.get(message.id)
    if (!entry) return
    pending.delete(message.id)
    clearTimeout(entry.timer)
    if (message.error) entry.reject(new AcpError(message.error, entry.method))
    else entry.resolve(message.result || {})
  }

  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (chunk) => {
    buffer += chunk
    let end
    while ((end = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, end).trim()
      buffer = buffer.slice(end + 1)
      if (line) receive(line)
    }
  })
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-STDERR_KEEP) })
  child.stdin.on('error', () => { /* reported by exit */ })
  child.on('error', (error) => close(`opencode could not be started: ${error.message}`))
  child.on('exit', (code) => {
    const detail = code ? stderr.trim().split('\n').pop()?.slice(0, 300) : ''
    close(`opencode stopped unexpectedly${code ? ` (exit code ${code})` : ''}${detail ? `: ${detail}` : ''}`)
  })

  return {
    get closed() { return closed },
    notify: (method, params) => write({ method, params }),
    request(method, params, timeoutMs = 0) {
      if (closed) return Promise.reject(new Error('opencode is not running'))
      const id = nextId++
      return new Promise((resolve, reject) => {
        const timer = timeoutMs > 0
          ? setTimeout(() => {
              pending.delete(id)
              reject(new Error(`opencode did not answer in time (${method})`))
            }, timeoutMs)
          : undefined
        pending.set(id, { resolve, reject, timer, method })
        write({ id, method, params })
      })
    },
    /** opencode exits when its stdin closes; the kill is only a safety net. */
    dispose({ now = false } = {}) {
      close('opencode was stopped')
      try { child.stdin.end() } catch { /* already gone */ }
      const kill = () => {
        if (child.exitCode !== null || child.signalCode !== null) return
        if (process.platform === 'win32' && child.pid) {
          // Also ends the real binary when a .cmd shim sits in between.
          execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }, () => {})
        } else {
          child.kill('SIGKILL')
        }
      }
      if (now) kill()
      else setTimeout(kill, 3000).unref?.()
    }
  }
}

module.exports = { connect, AcpError }
