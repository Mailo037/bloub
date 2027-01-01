// Runs tests inside the Tauri version, one after the other. The ones written for Electron work
// too, because both start the same main process.
// node tools/run-tauri.cjs test-tauri-app test-chat-scroll   SHOTS=<folder> is passed on.
// BLOUB_EXE=<file> tests a packed Bloub with the main process it brings along.
const { spawn } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const LIMIT_MS = 4 * 60 * 1000
const root = path.join(__dirname, '..')
const target = path.join(root, 'src-tauri', 'target')
const exe = (process.env.BLOUB_EXE && path.resolve(process.env.BLOUB_EXE)) || ['debug', 'release'].map((kind) => path.join(target, kind, 'bloub-pet.exe')).find(fs.existsSync)
if (!exe) throw new Error('Build it first: cargo build --manifest-path src-tauri/Cargo.toml')

function run(name) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'bloub-run-'))
  const shots = process.env.SHOTS && path.join(path.resolve(process.env.SHOTS), name)
  if (shots) fs.mkdirSync(shots, { recursive: true })
  const env = { ...process.env, ...(!process.env.BLOUB_EXE && { BLOUB_ROOT: root }), BLOUB_MAIN: path.join(__dirname, `${name}.cjs`), BLOUB_USER_DATA: folder, ...(shots && { SHOTS: shots }) }
  return new Promise((resolve) => {
    const from = Date.now()
    const child = spawn(exe, [], { env, cwd: root, stdio: 'inherit' })
    const timer = setTimeout(() => { console.error(`${name} took too long`); child.kill() }, LIMIT_MS)
    child.on('exit', (code) => { clearTimeout(timer); resolve({ name, code, seconds: Math.round((Date.now() - from) / 1000) }) })
  })
}

(async () => {
  const results = []
  for (const name of process.argv.slice(2)) {
    console.log(`\n== ${name}`)
    results.push(await run(name.replace(/\.cjs$/, '')))
  }
  console.log()
  for (const { name, code, seconds } of results) console.log(`${code === 0 ? 'PASS' : 'FAIL'} ${name} (${seconds} s)`)
  process.exit(results.every(({ code }) => code === 0) ? 0 : 1)
})()
