// Runs the named tests one after the other: they share the desktop, the mouse and the focus.
const { spawnSync } = require('node:child_process')
const fs = require('node:fs')
const electron = require('electron')
const needsElectron = (file) => /require\('electron'\)|settings-window\.cjs/.test(fs.readFileSync(file, 'utf8'))
const failed = []
for (const name of process.argv.slice(2)) {
  const file = `tools/test-${name}.cjs`
  const began = Date.now()
  const run = spawnSync(needsElectron(file) ? electron : process.execPath, [file], { encoding: 'utf8', timeout: 240000 })
  const ok = run.status === 0
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name} (${Math.round((Date.now() - began) / 1000)} s)`)
  if (!ok) { failed.push(name); console.log((run.stdout + run.stderr).split('\n').filter((l) => !/DevTools|gpu|GPU/.test(l)).slice(-60).join('\n')) }
}
console.log(failed.length ? `FAILED: ${failed.join(', ')}` : 'ALL PASSED')
process.exit(failed.length ? 1 : 0)
