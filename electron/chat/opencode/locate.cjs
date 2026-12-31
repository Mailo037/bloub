// Finds the opencode CLI the user already has installed. Bloub never ships or
// downloads opencode itself: it only starts the local one, which owns its own
// logins (ChatGPT, GitHub Copilot, Claude Code, free models, Ollama ...).
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFile } = require('node:child_process')

// Where the npm packages keep the native binary, relative to a global bin dir.
// v2 is @opencode/cli, v1 is opencode-ai.
const NPM_BINARIES = [
  ['node_modules', '@opencode', 'cli', 'bin', 'opencode.exe'],
  ['node_modules', 'opencode-ai', 'bin', 'opencode.exe']
]

function isFile(file) {
  try {
    return fs.statSync(file).isFile()
  } catch {
    return false
  }
}

// Windows gives a program its PATH once, at start. This copy from the registry
// also has the folders of everything installed since then.
let registryPath = ''
let registryReadAt = 0
const REGISTRY_PATH_SCRIPT = "[Console]::OutputEncoding = [Text.Encoding]::UTF8; [Environment]::GetEnvironmentVariable('Path', 'User') + ';' + [Environment]::GetEnvironmentVariable('Path', 'Machine')"

function readRegistryPath() {
  registryReadAt = Date.now()
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', REGISTRY_PATH_SCRIPT], { windowsHide: true, timeout: 10000 }, (error, stdout) => {
      if (!error) registryPath = String(stdout).replace(/^\uFEFF/, '').trim()
      resolve()
    })
  })
}

function searchDirs({ env, platform, home }) {
  const win = platform === 'win32'
  const p = win ? path.win32 : path.posix
  const envPath = Object.entries(env).find(([key]) => key.toUpperCase() === 'PATH')?.[1] || ''
  // Only absolute entries: a relative one would depend on Bloub's own folder.
  const fromPath = `${envPath}${p.delimiter}${win ? registryPath : ''}`.split(p.delimiter).map((dir) => dir.replace(/^"|"$/g, '')).filter((dir) => dir && p.isAbsolute(dir))
  const known = win
    ? [
        p.join(home, '.opencode', 'bin'),
        env.APPDATA && p.join(env.APPDATA, 'npm'),
        env.PNPM_HOME,
        env.PNPM_HOME && p.join(env.PNPM_HOME, 'bin'),
        env.LOCALAPPDATA && p.join(env.LOCALAPPDATA, 'pnpm'),
        env.LOCALAPPDATA && p.join(env.LOCALAPPDATA, 'pnpm', 'bin'), // pnpm 11+
        env.LOCALAPPDATA && p.join(env.LOCALAPPDATA, 'Volta', 'bin'),
        env.LOCALAPPDATA && p.join(env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links'),
        p.join(home, '.bun', 'bin'),
        p.join(home, 'scoop', 'shims'),
        env.ProgramData && p.join(env.ProgramData, 'chocolatey', 'bin')
      ]
    : [
        p.join(home, '.opencode', 'bin'),
        p.join(home, '.local', 'bin'),
        p.join(home, '.bun', 'bin'),
        p.join(home, '.npm-global', 'bin'),
        '/opt/homebrew/bin',
        '/usr/local/bin',
        '/usr/bin'
      ]
  return [...new Set([...fromPath, ...known.filter(Boolean)])]
}

/**
 * npm, pnpm and Volta install a .cmd shim on Windows. Node cannot start those
 * without a shell, so follow the shim to the real .exe whenever possible.
 */
function resolveShim(file) {
  if (!/\.(cmd|bat)$/i.test(file)) return file
  const dir = path.dirname(file)
  for (const parts of NPM_BINARIES) {
    const exe = path.join(dir, ...parts)
    if (isFile(exe)) return exe
  }
  try {
    // Older packages start a script with a node.exe next to the shim: not that one.
    const target = /"%(?:~dp0|dp0%)[\\/]?([^"%]*opencode[^"%\\/]*\.exe)"/i.exec(fs.readFileSync(file, 'utf8'))?.[1]
    if (target) {
      const exe = path.resolve(dir, ...target.split(/[\\/]+/))
      if (isFile(exe)) return exe
    }
  } catch {
    /* unreadable shim: start it through cmd.exe */
  }
  return file
}

/** Returns the absolute path of the opencode binary, or null. */
function findOpencode({ override = '', env = process.env, platform = process.platform, home = os.homedir() } = {}) {
  const names = platform === 'win32' ? ['opencode.exe', 'opencode.cmd', 'opencode.bat'] : ['opencode']
  const manual = typeof override === 'string' ? override.trim().replace(/^"|"$/g, '') : ''
  if (manual) {
    if (!path.isAbsolute(manual)) return null
    // The setting may name the binary or the folder that holds it. Anything
    // that is not called opencode is refused, so this never runs other programs.
    if (isFile(manual)) return /^opencode2?(\.(exe|cmd|bat))?$/i.test(path.basename(manual)) ? resolveShim(manual) : null
    const inside = names.map((name) => path.join(manual, name)).find(isFile)
    return inside ? resolveShim(inside) : null
  }
  for (const dir of searchDirs({ env, platform, home })) {
    for (const name of names) {
      const file = path.join(dir, name)
      if (isFile(file)) return resolveShim(file)
    }
  }
  return null
}

/** findOpencode, but also sees programs installed while Bloub is running. */
async function locateOpencode(override, { refresh = false } = {}) {
  const file = findOpencode({ override })
  if (file || override || process.platform !== 'win32') return file
  if (!refresh && Date.now() - registryReadAt < 30000) return null
  await readRegistryPath()
  return findOpencode()
}

/** Command line for child_process; .cmd files need cmd.exe with exact quoting. */
function commandFor(file, args) {
  if (/\.(cmd|bat)$/i.test(file)) {
    return {
      command: process.env.ComSpec || 'cmd.exe',
      args: ['/d', '/s', '/c', `""${file}" ${args.join(' ')}"`],
      options: { windowsHide: true, windowsVerbatimArguments: true }
    }
  }
  return { command: file, args, options: { windowsHide: true } }
}

/** `opencode --version`: "opencode v2.7.0" (v2) or "1.19.6" (v1). */
function readVersion(file, timeout = 15000) {
  const { command, args, options } = commandFor(file, ['--version'])
  return new Promise((resolve) => {
    try {
      execFile(command, args, { ...options, timeout }, (error, stdout) => {
        resolve(error ? null : /\d+\.\d+\.\d+[\w.-]*/.exec(String(stdout))?.[0] || null)
      })
    } catch {
      resolve(null) // not a program Windows can start
    }
  })
}

module.exports = { findOpencode, locateOpencode, resolveShim, commandFor, readVersion }
