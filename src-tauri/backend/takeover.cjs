// The first start of this version takes along what the Electron version knows: settings, keys,
// chats, memory, recordings and speech models. It copies, so the other Bloub keeps everything.
const fs = require('node:fs')
const path = require('node:path')

const CONFIG = 'bloub-pet.config.json'
// Everything else in that folder belongs to Electron's browser. `Local State` has the key for the secrets.
const OURS = /^(?:bloub-|chat|dictation|opencode|recall|speech-models$|Local State$)/

/** Models have hundreds of megabytes and never change, so both versions can share them on the disk. */
function share(from, to) {
  if (fs.statSync(from).isDirectory()) {
    fs.mkdirSync(to, { recursive: true })
    for (const name of fs.readdirSync(from)) share(path.join(from, name), path.join(to, name))
    return
  }
  try { fs.linkSync(from, to) } catch { fs.copyFileSync(from, to) }
}

/** Returns whether anything came along. Only when `to` is not in use yet, and all or nothing. */
function takeOver(from, to) {
  if (fs.existsSync(path.join(to, CONFIG)) || !fs.existsSync(path.join(from, CONFIG))) return false
  const draft = `${to}.new`
  try {
    fs.rmSync(draft, { recursive: true, force: true })
    fs.mkdirSync(draft, { recursive: true })
    for (const name of fs.readdirSync(from)) {
      if (!OURS.test(name)) continue
      const [source, target] = [path.join(from, name), path.join(draft, name)]
      if (name === 'speech-models') share(source, target)
      else fs.cpSync(source, target, { recursive: true })
    }
    // Otherwise two Bloubs come up with Windows
    const config = JSON.parse(fs.readFileSync(path.join(draft, CONFIG), 'utf8'))
    fs.writeFileSync(path.join(draft, CONFIG), JSON.stringify({ ...config, autostart: false }, null, 2))
    fs.mkdirSync(to, { recursive: true })
    // The settings come last: without them the next start tries again
    for (const name of fs.readdirSync(draft).sort((a, b) => (a === CONFIG) - (b === CONFIG))) {
      fs.rmSync(path.join(to, name), { recursive: true, force: true })
      fs.renameSync(path.join(draft, name), path.join(to, name))
    }
    return true
  } catch (error) {
    console.error('[takeover]', error)
    return false
  } finally {
    fs.rmSync(draft, { recursive: true, force: true })
  }
}

module.exports = { takeOver }
