// Puts the Tauri version into one folder that runs on any Windows, with Node inside.
// Run on Windows after both builds: cargo build --release --manifest-path src-tauri/Cargo.toml
//   node tools/pack-tauri.cjs   writes release-tauri/Bloub
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const { build } = require('../package.json')

const root = path.join(__dirname, '..')
const out = path.join(root, 'release-tauri', 'Bloub')
const app = path.join(out, 'app')
const copy = (from, to = from) => fs.cpSync(path.join(root, from), path.join(app, to), { recursive: true })

fs.rmSync(out, { recursive: true, force: true })
fs.mkdirSync(app, { recursive: true })
fs.copyFileSync(path.join(root, 'src-tauri', 'target', 'release', 'bloub-pet.exe'), path.join(out, 'Bloub.exe'))
fs.copyFileSync(process.execPath, path.join(out, 'node.exe'))
for (const part of ['electron', 'vendor', 'src-tauri/backend', 'package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml']) copy(part)

// Only what the main process loads. Flat, because the code reaches into some packages by path.
execFileSync('pnpm', ['install', '--prod', '--frozen-lockfile', '--ignore-scripts', '--config.node-linker=hoisted', '--config.package-import-method=copy'], { cwd: app, stdio: 'inherit', shell: process.platform === 'win32' })
for (const file of ['pnpm-lock.yaml', 'pnpm-workspace.yaml']) fs.rmSync(path.join(app, file))

// The same packages and files the Electron version leaves out, see "files" in package.json.
const modules = path.join(app, 'node_modules')
for (const pattern of build.files) {
  const [, names] = /^!node_modules\/\{([^}]+)\}\/\*\*\/\*$/.exec(pattern) ?? []
  for (const name of names?.split(',') ?? []) fs.rmSync(path.join(modules, name), { recursive: true, force: true })
}
let bytes = 0
for (const entry of fs.readdirSync(out, { recursive: true, withFileTypes: true })) {
  if (!entry.isFile()) continue
  const file = path.join(entry.parentPath, entry.name)
  if (file.startsWith(modules) && /\.(?:map|ts|mts|cts)$/.test(entry.name)) fs.rmSync(file)
  else bytes += fs.statSync(file).size
}
console.log(`${out}: ${Math.round(bytes / 1e6)} MB`)
