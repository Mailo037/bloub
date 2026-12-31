// The speech models on this PC: what is there, getting one, deleting one.
const fs = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { Readable } = require('node:stream')
const { pipeline } = require('node:stream/promises')

const SILENT_MS = 30_000
const OFFLINE = 'The download stopped. Check your internet connection, then go on.'
const BUSY = 'The download server is busy. Go on in a few minutes.'
const NOT_SAVED = 'The model could not be saved. Try again.'

/** A message for the person. Everything else is a technical error. */
class Told extends Error {}

const sizeOf = (file) => { try { return fs.statSync(file).size } catch { return 0 } }
const gigabytes = (bytes) => `${(bytes / 1e9).toFixed(1)} GB`

/** Whether a file is what models.cjs says: by its SHA-256, or by the id that git gives it. */
async function isRight(file, { size, sha256, gitId }) {
  const hash = sha256 ? createHash('sha256') : createHash('sha1').update(`blob ${size}\0`)
  await pipeline(fs.createReadStream(file), hash)
  return hash.digest('hex') === (sha256 ?? gitId)
}

/** Whether an answer is a part of this file, from `start` on, and not the page of a web filter. */
function belongs(response, start, size) {
  const header = (name) => response.headers.get(name) ?? ''
  if (/text\/html/.test(header('content-type'))) return false
  const [, from, all] = /^bytes (\d+)-\d+\/(\d+)$/.exec(header('content-range')) ?? []
  if (from) return Number(from) === start && Number(all) === size
  // Packed on the way, it has another length.
  return !header('content-length') || !!header('content-encoding') || Number(header('content-length')) === size - (response.status === 206 ? start : 0)
}

/** What stopped a download for good, in words for the person. */
function reason(error) {
  if (/^(EACCES|EBUSY|EIO|EISDIR|EPERM|EROFS)$/.test(error?.code)) return NOT_SAVED
  return error?.busy ? BUSY : OFFLINE
}

function createModelStore({ dir, models, fetch = globalThis.fetch, onChange = () => {}, pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) }) {
  /** Running downloads, and the reason why the last one stopped. */
  const running = new Map()
  const problems = new Map()

  const find = (id) => models.find((model) => model.id === id)
  const folder = (model) => path.join(dir, model.id)
  const place = (model, file) => path.join(folder(model), file.name)
  const total = (model) => model.files.reduce((sum, file) => sum + file.size, 0)
  const isThere = (model, file) => sizeOf(place(model, file)) === file.size
  const installed = (id) => { const model = find(id); return !!model && model.files.every((file) => isThere(model, file)) }
  const received = (model) => model.files.reduce((sum, file) =>
    sum + (isThere(model, file) ? file.size : Math.min(file.size, sizeOf(place(model, file) + '.part'))), 0)

  /** One file, going on where the last try stopped. It only gets its name when it is complete and right. */
  async function getFile(model, file, signal) {
    const target = place(model, file)
    const part = target + '.part'
    let failures = 0
    while (sizeOf(part) !== file.size) {
      let start = sizeOf(part)
      if (start > file.size) { fs.rmSync(part); start = 0 }
      const silence = new AbortController()
      let alarm
      const heard = () => { clearTimeout(alarm); alarm = setTimeout(() => silence.abort(), SILENT_MS) }
      try {
        heard()
        const response = await fetch(file.url, {
          cache: 'no-store',
          headers: start ? { Range: `bytes=${start}-` } : {},
          signal: AbortSignal.any([signal, silence.signal])
        })
        if (response.status >= 400 && response.status < 500 && response.status !== 416 && response.status !== 429) {
          throw new Told('The model is not available right now. Try again later.')
        }
        if (response.status === 416) fs.rmSync(part, { force: true })
        if (!response.ok) throw Object.assign(new Error(`HTTP ${response.status}`), { busy: true })
        const goesOn = start > 0 && response.status === 206
        if (!belongs(response, start, file.size)) throw new Error('This answer is not the file.')
        await pipeline(
          Readable.fromWeb(response.body),
          async function * (chunks) { for await (const chunk of chunks) { heard(); yield chunk; onChange() } },
          fs.createWriteStream(part, { flags: goesOn ? 'a' : 'w' })
        )
        const now = sizeOf(part)
        if (now > file.size) fs.rmSync(part)
        if (now !== file.size) throw new Error(`${now} of ${file.size} bytes`)
      } catch (error) {
        if (signal.aborted || error instanceof Told) throw error
        if (error?.code === 'ENOSPC') throw new Told(`There is not enough space on this PC. The model needs ${gigabytes(total(model))}.`)
        failures = sizeOf(part) > start ? 0 : failures + 1
        if (failures > 3) throw new Told(reason(error), { cause: error })
        await pause(1000 * 2 ** failures)
        if (signal.aborted) throw error
      } finally {
        clearTimeout(alarm)
      }
    }
    if (!await isRight(part, file)) {
      fs.rmSync(part, { force: true })
      throw new Told('The download was damaged. Please start it again.')
    }
    if (signal.aborted) throw signal.reason
    fs.renameSync(part, target)
  }

  async function getAll(model, signal) {
    fs.mkdirSync(folder(model), { recursive: true })
    const missing = total(model) - received(model)
    const space = await fs.promises.statfs(folder(model)).catch(() => null)
    if (space && space.bavail * space.bsize < missing + 200e6) {
      throw new Told(`There is not enough space on this PC. The model needs ${gigabytes(total(model))}.`)
    }
    for (const file of model.files) if (!isThere(model, file)) await getFile(model, file, signal)
  }

  /** Ends when the model is there, or with a message for the person. */
  function download(id) {
    const model = find(id)
    if (!model) return Promise.resolve({ ok: false, error: 'Unknown model.' })
    if (running.has(id)) return running.get(id).done
    const stop = new AbortController()
    problems.delete(id)
    const done = getAll(model, stop.signal).then(() => ({ ok: true }), (error) => {
      if (stop.signal.aborted) return { ok: false, stopped: true }
      const message = error instanceof Told ? error.message : NOT_SAVED
      problems.set(id, message)
      return { ok: false, error: message, detail: error }
    }).finally(() => { running.delete(id); onChange(true) })
    running.set(id, { stop, done })
    onChange(true)
    return done
  }

  async function cancel(id) {
    const job = running.get(id)
    job?.stop.abort()
    await job?.done
  }

  /** Also ends a download, and throws away what is there of it. */
  async function remove(id) {
    const model = find(id)
    if (!model) return false
    await cancel(id)
    problems.delete(id)
    try {
      await fs.promises.rm(folder(model), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
      return true
    } catch {
      problems.set(id, 'The model could not be deleted. Start Bloub again, then try once more.')
      return false
    } finally {
      onChange(true)
    }
  }

  return {
    find, folder, installed, download, cancel, remove,
    list: () => models.map((model) => ({
      id: model.id,
      name: model.name,
      about: model.about,
      size: total(model),
      received: received(model),
      installed: installed(model.id),
      downloading: running.has(model.id),
      error: problems.get(model.id) ?? ''
    }))
  }
}

module.exports = { createModelStore }
