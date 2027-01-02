// Starts what people download, the way they do: installed, portable and from the zip.
// On Windows, after `pnpm run dist`: node tools/test-release.cjs
const { spawn, execFileSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const { version } = require('../package.json')
const release = path.join(__dirname, '..', 'release')
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'bloub-release-'))
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function starts(name, exe) {
  const profile = path.join(temp, `profile-${name}`)
  const app = spawn(exe, [`--user-data-dir=${profile}`, '--remote-debugging-port=0'], { stdio: 'ignore' })
  let pages = []
  try {
    for (let i = 0; i < 180; i++) {
      await wait(500)
      try {
        const port = fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]
        pages = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).map(({ url }) => url.split('/').pop())
      } catch { /* not there yet */ }
      // The pet, and the introduction that comes on a first start
      if (pages.includes('index.html') && pages.includes('onboarding.html')) return console.log(`PASS ${name} starts`)
    }
    throw new Error(`${name} does not start: ${pages}`)
  } finally {
    try { execFileSync('taskkill', ['/pid', String(app.pid), '/t', '/f'], { stdio: 'ignore' }) } catch { /* it is gone */ }
    await wait(1500)
  }
}

async function main() {
  const folder = path.join(temp, 'installed')
  // `/D` has to be the last one and without quotes
  execFileSync(path.join(release, `Bloub Pet Setup ${version}.exe`), ['/S', `/D=${folder}`], { windowsVerbatimArguments: true })
  await starts('installed', path.join(folder, 'Bloub Pet.exe'))
  await starts('portable', path.join(release, `Bloub Pet ${version}.exe`))
  const unzipped = path.join(temp, 'zip')
  fs.mkdirSync(unzipped)
  execFileSync(path.join(process.env.SystemRoot, 'System32', 'tar.exe'), ['-xf', path.join(release, `Bloub Pet-${version}-win.zip`), '-C', unzipped])
  await starts('zip', path.join(unzipped, 'Bloub Pet.exe'))
}
main().then(() => process.exit(0), (error) => { console.error(error); process.exit(1) })
