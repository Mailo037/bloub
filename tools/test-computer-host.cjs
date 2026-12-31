// Runs the Windows helper against real windows: a small test window, the Start menu,
// Notepad. Only works on Windows, `.github/workflows/computer.yml` runs it there.
//   node tools/test-computer-host.cjs
const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createHost } = require('../electron/computer/host.cjs')

if (process.platform !== 'win32') {
  console.log('skipped: this test needs Windows')
  process.exit(0)
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const host = createHost()
/** A second helper plays the person: Windows can not tell its input from that of a hand. */
const person = createHost()
/** For the second helper Bloub's input is the one of a stranger, so it looks at that first. */
async function hand(op, args) {
  for (let tries = 0; ; tries++) {
    await person.call('idle')
    try { return await person.call(op, args) } catch (error) { if (error.code !== 'person' || tries === 5) throw error }
  }
}

async function until(what, check, ms = 15000) {
  const end = Date.now() + ms
  let last
  for (;;) {
    try {
      const value = await check()
      if (value) return value
    } catch (error) { last = error }
    if (Date.now() > end) throw new Error(`waited for ${what}${last ? `: ${last.message}` : ''}`)
    await sleep(250)
  }
}

let failed = 0
async function test(name, run) {
  const from = Date.now()
  try {
    await run()
    console.log(`ok   ${name} (${Date.now() - from} ms)`)
  } catch (error) {
    failed++
    console.log(`FAIL ${name}\n     ${error.stack?.split('\n').slice(0, 4).join('\n     ')}`)
  }
}

const listed = async (title) => (await host.call('windows')).windows.find((w) => w.title.includes(title))
const readAll = (window, find = '') => host.call('read', { window: window.id, find })
const read = async (window, find) => (await readAll(window, find)).elements
const named = (elements, type, name) => elements.find((e) => e.type === type && e.name.includes(name))

async function main() {
  const from = Date.now()
  await host.call('windows')
  console.log(`helper answered after ${Date.now() - from} ms`)

  const form = spawn('powershell.exe', ['-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'computer-test-window.ps1')], { stdio: 'inherit' })
  const window = await until('the test window', () => listed('Bloub test window'))
  console.log('window', JSON.stringify(window))

  let elements
  await test('reads buttons, fields and values', async () => {
    elements = await until('the elements', async () => {
      const list = await read(window)
      return named(list, 'button', 'Save') && list
    })
    for (const e of elements) console.log('     ', JSON.stringify(e))
    assert(named(elements, 'edit', 'Name').id)
    assert.equal(named(elements, 'edit', 'Name').value, 'old')
    assert(named(elements, 'checkbox', 'Remember').flags.includes('off'))
    const secret = named(elements, 'edit', 'Secret')
    assert(secret.flags.includes('password'))
    assert.equal(secret.value, undefined, 'a password never leaves the PC')
  })

  const click = async (element, extra = {}) => {
    const at = await host.call('locate', { element: element.id, reveal: true })
    await host.call('click', { x: at.x, y: at.y, button: 'left', ms: 120, window: window.id, ...extra })
    return at
  }
  const value = async (type, name) => named(await read(window), type, name)?.value

  await test('brings the window to the front', async () => {
    assert.equal((await host.call('activate', { window: window.id })).ok, true)
    const front = await host.call('focused')
    assert.equal(front.window.id, window.id)
  })

  await test('clicks a button', async () => {
    await click(named(elements, 'button', 'Save'))
    await until('the label', async () => named(await read(window), 'text', 'Saved 1'))
  })

  await test('checks a box', async () => {
    await click(named(elements, 'checkbox', 'Remember'))
    await until('the check', async () => named(await read(window), 'checkbox', 'Remember').flags.includes('on'))
  })

  await test('types with umlauts, emoji and every sign', async () => {
    await click(named(elements, 'edit', 'Name'))
    await host.call('clear', { window: window.id })
    const text = 'Grüße, "Bloub" 🎉 @€{}[]\\|~ 100% #ß'
    await host.call('type', { text, window: window.id })
    await until('the text', async () => (await value('edit', 'Name')) === text).catch(async (error) => {
      throw new Error(`${error.message}, got ${JSON.stringify(await value('edit', 'Name'))}`)
    })
  })

  await test('types several lines', async () => {
    await click(named(elements, 'document', 'Notes'))
    await host.call('type', { text: 'one\ntwo\nthree', window: window.id })
    await until('the lines', async () => (await value('document', 'Notes')) === 'one two three')
  })

  await test('long text arrives complete and fast', async () => {
    await click(named(elements, 'edit', 'Name'))
    await host.call('clear', { window: window.id })
    const text = 'abcdefghij'.repeat(28)
    const start = Date.now()
    await host.call('type', { text, window: window.id })
    console.log(`      ${text.length} characters in ${Date.now() - start} ms`)
    await until('the text', async () => (await value('edit', 'Name')) === text)
  })

  await test('clears a field and refuses to clear a button', async () => {
    await click(named(elements, 'edit', 'Name'))
    await host.call('clear', { window: window.id })
    await until('an empty field', async () => (await value('edit', 'Name')) === undefined)
    await click(named(elements, 'checkbox', 'Remember'))
    await assert.rejects(host.call('clear', { window: window.id }), { code: 'field' })
  })

  await test('Stop breaks off a long text', async () => {
    await click(named(elements, 'document', 'Notes'))
    const typing = host.call('type', { text: 'x'.repeat(4000), window: window.id })
    await sleep(400)
    const stopped = Date.now()
    const stop = host.call('stop')
    await assert.rejects(typing, { code: 'stopped' })
    await stop
    console.log(`      stopped after ${Date.now() - stopped} ms`)
    await host.call('clear', { window: window.id })
    await host.call('type', { text: 'on again', window: window.id })
    await until('the text after it', async () => (await value('document', 'Notes')) === 'on again')
  })

  await test('stops when the person types or moves the mouse in the middle of a step', async () => {
    const lines = async () => (await value('document', 'Notes'))?.length ?? 0
    for (const [what, act] of [['the mouse', () => hand('move', { x: 500, y: 500, ms: 0 })], ['a key', () => hand('keys', { keys: ['shift'] })]]) {
      await click(named(elements, 'document', 'Notes'))
      await host.call('clear', { window: window.id })
      const typing = host.call('type', { text: 'y'.repeat(3000), window: window.id })
      await Promise.all([assert.rejects(typing, (error) => { console.log(`       ${what}: ${error.code}, ${error.message}`); return error.code === 'person' }), sleep(300).then(act)])
      assert((await host.call('idle')).ms >= 0, 'and the next step knows of it too')
      assert(await lines() < 2900)
    }
    const at = await host.call('locate', { element: named(elements, 'button', 'Counter').id })
    const wheel = host.call('wheel', { x: at.x, y: at.y, dy: 30, dx: 0, window: window.id })
    await Promise.all([assert.rejects(wheel, { code: 'person' }), sleep(350).then(() => hand('move', { x: at.x + 200, y: at.y + 100, ms: 0 }))])
    await host.call('idle')
  })

  await test('notices the person between two parts of a step', async () => {
    const at = await click(named(elements, 'document', 'Notes'))
    await host.call('clear', { window: window.id })
    for (const [what, act] of [['a key', () => hand('keys', { keys: ['shift'] })], ['the wheel', () => hand('wheel', { x: at.x, y: at.y, dy: 1, dx: 0 })], ['the mouse', () => hand('move', { x: at.x + 60, y: at.y, ms: 0 })]]) {
      await host.call('type', { text: 'v', window: window.id })
      await sleep(150)
      await act()
      await assert.rejects(host.call('keys', { keys: ['enter'], window: window.id }), { code: 'person' }, what)
      assert((await host.call('idle')).ms >= 0, what)
    }
    assert.equal(await value('document', 'Notes'), 'vvv', 'no Enter in between')
    await host.call('keys', { keys: ['end'], window: window.id }) // and after a look it goes on
  })

  await test('a hand that only rests on the mouse does not stop it, and hides nobody', async () => {
    const at = await click(named(elements, 'document', 'Notes'))
    await host.call('clear', { window: window.id })
    const typing = host.call('type', { text: 'w'.repeat(1500), window: window.id })
    for (let i = 0; i < 4; i++) { await sleep(150); await hand('move', { x: at.x + (i === 2 ? 2 : 0), y: at.y, ms: 0 }) }
    await typing
    // The mouse is pushed a little, and nobody can say yet whether more comes
    await host.call('idle')
    await sleep(300)
    await hand('move', { x: at.x + 6, y: at.y, ms: 0 })
    const { ms } = await host.call('idle')
    assert(ms >= 0 && ms < 300, `${ms}`)
    await sleep(1000)
    assert((await host.call('idle')).ms >= 1000, 'the hands rest')
    await hand('keys', { keys: ['shift'] })
    assert((await host.call('idle')).ms < 1000)
  })

  await test('goes through a long step when nobody interferes', async () => {
    for (let i = 0; i < 2; i++) {
      await click(named(elements, 'document', 'Notes'))
      await host.call('clear', { window: window.id })
      await host.call('type', { text: 'z'.repeat(1000), window: window.id })
      const at = await host.call('locate', { element: named(elements, 'button', 'Counter').id })
      await host.call('wheel', { x: at.x, y: at.y, dy: i % 2 ? 20 : -20, dx: 0, window: window.id })
      await host.call('keys', { keys: ['shift', 'end'], repeat: 20, window: window.id })
      assert.equal((await host.call('idle')).ms, -1)
    }
  })

  await test('a Tab in a text stops at buttons and at password fields', async () => {
    await click(named(elements, 'edit', 'Name'))
    await assert.rejects(host.call('type', { text: 'a\tsecret', window: window.id }), { code: 'password' })
    assert.equal((await host.call('focused')).element.password, true)
    await click(named(elements, 'document', 'Notes'))
    await host.call('clear', { window: window.id })
    const label = async () => named(await read(window), 'text', 'Saved')?.name
    await assert.rejects(host.call('type', { text: 'b\t\n', window: window.id }), (error) => { console.log('      ', error.code, error.message); return error.code === 'field' })
    await host.call('type', { text: 'c\t', window: window.id }).catch(() => {})
    console.log('       label', await label())
  })

  await test('says what is in the field with the focus', async () => {
    await click(named(elements, 'edit', 'Name'))
    await host.call('clear', { window: window.id })
    await host.call('type', { text: 'Hello Mum', window: window.id })
    const { element } = await until('the text', async () => { const now = await host.call('focused'); return now.element.value === 'Hello Mum' && now })
    console.log('      ', JSON.stringify(element))
    await click(named(elements, 'edit', 'Secret'))
    const secret = (await host.call('focused')).element
    assert.deepEqual([secret.password, secret.value], [true, undefined])
    // All of it, also when only the end is in view
    await click(named(elements, 'document', 'Notes'))
    await host.call('clear', { window: window.id })
    await host.call('type', { text: Array.from({ length: 30 }, (_, i) => `line ${i}`).join('\n'), window: window.id })
    const long = (await host.call('focused')).element
    assert.match(long.value, /^line 0 line 1 .* line 29$/)
    assert.equal(long.cut, undefined)
  })

  await test('Stop puts a drag back where it began', async () => {
    const slider = named(await read(window), 'slider', 'Volume')
    const before = Number(slider.value ?? 0)
    const { x, y, width, height } = slider.rect
    const drag = host.call('drag', { x: x + 14, y: Math.round(y + height / 3), toX: x + width - 14, toY: Math.round(y + height / 3), ms: 2500, window: window.id })
    await Promise.all([assert.rejects(drag, { code: 'stopped' }), sleep(450).then(() => host.call('stop'))])
    await sleep(200)
    const after = Number(named(await read(window), 'slider', 'Volume').value ?? 0)
    console.log(`       slider ${before} -> ${after}`)
    assert(after <= 1)
    // The button is up again
    await click(named(elements, 'edit', 'Name'))
  })

  await test('repeated keys stop when a dialog opens', async () => {
    await click(named(elements, 'edit', 'Name'))
    await host.call('focus', { element: named(elements, 'button', 'Ask me').id })
    await assert.rejects(host.call('keys', { keys: ['space'], repeat: 6, window: window.id }), (error) => { console.log('      ', error.code, error.message); return error.code === 'front' })
    const dialog = await until('the dialog', async () => { const { active } = await host.call('windows'); return active.title === 'A question' && active })
    await host.call('keys', { keys: ['enter'], window: dialog.id })
    await until('the answer', async () => named(await read(window), 'text', 'answer Yes'))
  })

  await test('sees and uses an open menu', async () => {
    await click(named(elements, 'button', 'Save'), { button: 'right' })
    const item = await until('the menu', async () => (await read(window)).find((e) => e.name === 'Copy it' && e.popup))
    assert.equal((await read(window)).filter((e) => e.name === 'Copy it').length, 1, 'listed once')
    const at = await host.call('locate', { element: item.id })
    await host.call('click', { x: at.x, y: at.y, button: 'left', ms: 120, window: at.window.id })
    await until('the result', async () => named(await read(window), 'text', 'copied'))
  })

  await test('chooses from a list', async () => {
    await click(named(await read(window), 'combobox', 'Color'))
    const item = await until('the list', async () => named(await read(window), 'listitem', 'green'))
    const at = await host.call('locate', { element: item.id })
    await host.call('click', { x: at.x, y: at.y, button: 'left', ms: 120, window: at.window.id })
    await until('the choice', async () => named(await read(window), 'combobox', 'Color').value === 'green')
  })

  await test('a dialog has to be answered first', async () => {
    await click(named(elements, 'button', 'Ask me'))
    const dialog = await until('the dialog', async () => {
      const { active } = await host.call('windows')
      return active.title === 'A question' && active
    })
    const at = await host.call('locate', { element: named(elements, 'button', 'Counter').id })
    await assert.rejects(host.call('click', { x: at.x, y: at.y, button: 'left', window: window.id }), (error) => {
      console.log('      ', error.code, error.message)
      return error.code === 'covered'
    })
    const yes = (await read(dialog)).find((e) => /yes|ja/i.test(e.name))
    const place = await host.call('locate', { element: yes.id })
    await host.call('click', { x: place.x, y: place.y, button: 'left', ms: 120, window: dialog.id })
    await until('the answer', async () => named(await read(window), 'text', 'answer Yes'))
  })

  await test('double click, right click and wheel', async () => {
    const area = named(await read(window), 'button', 'Counter')
    await click(area, { count: 2 })
    await until('double', async () => named(await read(window), 'text', 'double 1'))
    await click(area, { button: 'right' })
    await until('right', async () => named(await read(window), 'text', 'right 1'))
    const turned = async () => Number(/wheel (-?\d+)/.exec((await read(window)).map((e) => e.name).join())?.[1])
    const at = await host.call('locate', { element: area.id })
    await host.call('wheel', { x: at.x, y: at.y, dy: 1, dx: 0, window: window.id })
    const before = await until('the first step', turned)
    await host.call('wheel', { x: at.x, y: at.y, dy: 3, dx: 0, window: window.id })
    await until('wheel', async () => await turned() === before - 360)
  })

  await test('drags', async () => {
    const slider = named(await read(window), 'slider', 'Volume')
    const { x, y, width, height } = slider.rect
    await host.call('drag', { x: x + 14, y: Math.round(y + height / 3), toX: x + width - 14, toY: Math.round(y + height / 3), ms: 200, window: window.id })
    const after = await until('the slider', async () => {
      const now = named(await read(window), 'slider', 'Volume')
      return Number(now.value) > 5 && now
    })
    console.log('      slider at', after.value)
  })

  await test('finds an element by words', async () => {
    const hits = await read(window, 'save')
    assert(hits.length >= 1 && hits.every((e) => /save/i.test(`${e.name} ${e.value}`)))
  })

  await test('says what is at a point', async () => {
    const at = await host.call('locate', { element: named(elements, 'button', 'Save').id })
    const there = await host.call('at', { x: at.x, y: at.y })
    assert.equal(there.window.id, window.id)
    assert.equal(there.element.name, 'Save')
    assert.equal(there.own, false)
    // For a Bloub that owns this window, something of its own is there
    const other = createHost({ ownPids: [form.pid] })
    const own = await other.call('at', { x: at.x, y: at.y })
    other.close()
    assert.equal(own.own, true)
    assert.notEqual(own.window?.id, window.id)
  })

  await test('knows its own input from the input of a person', async () => {
    await host.call('move', { x: 300, y: 300, ms: 0 })
    await sleep(400)
    assert.equal((await host.call('idle')).ms, -1)
  })

  await test('refuses a click when another window is in the way', async () => {
    await assert.rejects(host.call('click', { x: 2, y: 2, button: 'left', window: window.id }), { code: 'covered' })
  })

  await test('places, minimizes and restores a window', async () => {
    await host.call('arrange', { window: window.id, action: 'place', x: 40, y: 40, width: 700, height: 560 })
    const placed = await until('the place', async () => {
      const now = await listed('Bloub test window')
      return Math.abs(now.rect.x - 40) <= 2 && Math.abs(now.rect.width - 700) <= 2 && now
    })
    console.log('      ', JSON.stringify(placed.rect))
    await host.call('arrange', { window: window.id, action: 'minimize' })
    await until('minimized', async () => (await listed('Bloub test window')).minimized)
    assert.equal((await host.call('activate', { window: window.id })).ok, true)
  })

  await test('an element that is gone says so', async () => {
    await assert.rejects(host.call('locate', { element: 99999 }), { code: 'gone' })
  })

  await test('lists the apps of the Start menu and starts one', async () => {
    const start = Date.now()
    const { apps } = await host.call('apps', {}, { timeout: 20000 })
    console.log(`      ${apps.length} apps in ${Date.now() - start} ms, for example ${apps.slice(0, 8).map((a) => a.name).join(', ')}`)
    const app = apps.find((a) => /notepad|editor/i.test(a.name)) || apps.find((a) => /paint|wordpad|explorer/i.test(a.name))
    await host.call('start', { app: app.id })
    const opened = await until(app.name, async () => (await host.call('windows')).windows.find((w) => w.id !== window.id && /notepad|editor|paint|wordpad|explorer/i.test(`${w.title} ${w.process}`)))
    console.log('      opened', JSON.stringify(opened))
    if (/notepad/i.test(opened.process)) {
      await host.call('activate', { window: opened.id })
      await host.call('type', { text: 'Hello from Bloub', window: opened.id })
      const list = await until('the text in Notepad', async () => {
        const now = await read(opened)
        return now.some((e) => e.value?.includes('Hello from Bloub')) && now
      })
      for (const e of list) console.log('      ', JSON.stringify(e))
    }
    await assert.rejects(host.call('start', { app: 'C:\\Windows\\System32\\cmd.exe & calc' }), { code: 'app' })
  })

  await test('knows the files behind the names in the Explorer', async () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'bloub-files-'))
    fs.writeFileSync(path.join(folder, 'setup.exe'), 'not really')
    fs.writeFileSync(path.join(folder, 'letter.txt'), 'hi')
    fs.writeFileSync(path.join(folder, 'offer  2025.exe'), 'not really')
    const endless = `${'a very long name '.repeat(10).trim()}.exe`
    fs.writeFileSync(path.join(folder, endless), 'not really')
    spawn('explorer.exe', [folder], { stdio: 'ignore' })
    const explorer = await until('the Explorer', async () => (await host.call('windows')).windows.find((w) => w.className === 'CabinetWClass' && w.title.includes(path.basename(folder))))
    await host.call('activate', { window: explorer.id })
    const files = await until('the files', async () => { const list = (await read(explorer)).filter((e) => e.type === 'listitem' && /setup|letter/.test(e.name)); return list.length === 2 && list })
    for (const file of files) {
      const start = Date.now()
      const at = await host.call('locate', { element: file.id, reveal: true })
      const there = await host.call('at', { x: at.x, y: at.y })
      console.log(`       ${JSON.stringify(at)} (${Date.now() - start} ms)\n       at: ${JSON.stringify(there.element)}`)
      assert(at.files.includes(file.name.includes('setup') ? 'setup.exe' : 'letter.txt'))
      assert.deepEqual([there.element.type, there.element.files, there.element.editable], ['listitem', at.files, false])
    }
    // What is selected, and what is called so
    const [letter, setup] = files.sort((a, b) => a.name.localeCompare(b.name))
    const real = fs.realpathSync.native(folder)
    const pick = async (item, hold = []) => { const at = await host.call('locate', { element: item.id, reveal: true }); await host.call('click', { x: at.x, y: at.y, button: 'left', hold, ms: 120, window: explorer.id }); await sleep(400) }
    await pick(letter)
    const start = Date.now()
    const one = await host.call('files', { window: explorer.id })
    console.log(`       selected ${JSON.stringify(one)} (${Date.now() - start} ms)`)
    assert.deepEqual(one, { items: [{ name: letter.name, file: 'letter.txt', path: path.join(real, 'letter.txt'), folder: false }], count: 1, known: true })
    const marked = async (item) => { const at = await host.call('locate', { element: item.id, reveal: true }); return [at.selected, (await host.call('at', { x: at.x, y: at.y })).element.selected] }
    assert.deepEqual([await marked(letter), await marked(setup)], [[true, true], [false, false]], 'which of the two is selected')
    await pick(setup, ['ctrl'])
    assert.deepEqual((await host.call('files', { window: explorer.id })).items.map((item) => path.basename(item.path)).sort(), ['letter.txt', 'setup.exe'])
    assert.equal((await host.call('files', { window: explorer.id, name: setup.name })).items[0].path, path.join(real, 'setup.exe'))
    assert.deepEqual(await host.call('files', { window: explorer.id, name: 'nothing' }), { items: [], count: 0, known: false })
    const long = named(await read(explorer), 'listitem', 'a very long name')
    assert.ok(long.name.endsWith('…'), `a long name comes shortened: ${long.name}`)
    assert.equal((await host.call('files', { window: explorer.id, name: long.name })).items[0]?.file, endless)
    assert.deepEqual(await host.call('files', { window: window.id }), await host.call('files', { window: explorer.id }), 'a window without files, such as a menu: the one in front counts')
    const offer = await host.call('locate', { element: named(await read(explorer), 'listitem', 'offer').id, reveal: true })
    assert.deepEqual(offer.files, ['offer  2025.exe'], 'two spaces in the name hide nothing')
    // A new name is written right in the list
    await host.call('click', { x: offer.x, y: offer.y, button: 'left', ms: 120, window: explorer.id })
    await host.call('keys', { keys: ['f2'], window: explorer.id })
    const name = await until('the field for the name', async () => { const { element } = await host.call('focused'); return element?.type === 'edit' && element }, 5000)
    console.log('       new name', JSON.stringify(name))
    assert.equal(name.inList, true)
    await host.call('keys', { keys: ['esc'], window: explorer.id })
    await host.call('keys', { keys: ['ctrl', 'l'], window: explorer.id })
    const bar = await until('the address bar', async () => { const { element } = await host.call('focused'); return element?.editable && element })
    console.log('       address bar', JSON.stringify(bar))
    assert.match(bar.name, /address/i)
    await host.call('type', { text: path.join(folder, 'setup'), window: explorer.id })
    const typed = await until('the path', async () => { const { element } = await host.call('focused'); return element?.value?.endsWith('setup') && element })
    console.log('       typed', JSON.stringify(typed))
    assert.deepEqual(typed.files, ['setup.exe'])
    await host.call('keys', { keys: ['esc'], window: explorer.id })
    await host.call('arrange', { window: explorer.id, action: 'close' })
  })

  await test('two tabs in one window of the Explorer', async () => {
    const folders = ['first', 'second'].map((name) => { const folder = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), `bloub-${name}-`)); fs.writeFileSync(path.join(folder, `${name}.txt`), 'x'); return folder })
    spawn('explorer.exe', [folders[0]], { stdio: 'ignore' })
    const explorer = await until('the Explorer', async () => (await host.call('windows')).windows.find((w) => w.className === 'CabinetWClass' && w.title.includes(path.basename(folders[0]))))
    await host.call('activate', { window: explorer.id })
    await sleep(1500)
    const all = async () => { await host.call('keys', { keys: ['ctrl', 'a'], window: explorer.id }); await sleep(500); return (await host.call('files', { window: explorer.id })).items.map((item) => path.basename(item.path)).join() }
    assert.equal(await until('the first file', async () => (await all()) === 'first.txt' && 'yes'), 'yes')
    await host.call('keys', { keys: ['ctrl', 't'], window: explorer.id })
    await sleep(2000)
    await host.call('keys', { keys: ['ctrl', 'l'], window: explorer.id })
    await sleep(500)
    await host.call('type', { text: folders[1], window: explorer.id })
    await host.call('keys', { keys: ['enter'], window: explorer.id })
    await sleep(2000)
    const title = (await host.call('windows')).windows.find((w) => w.id === explorer.id)?.title
    console.log('       title', title, JSON.stringify(await host.call('focused')))
    if (title?.includes(path.basename(folders[1]))) {
      await host.call('keys', { keys: ['tab'], window: explorer.id })
      const second = await host.call('files', { window: explorer.id })
      console.log('       second tab', JSON.stringify(second))
      assert.ok(!JSON.stringify(second).includes('first.txt'), 'not what is selected in the tab behind')
      assert.equal((await host.call('files', { window: explorer.id, name: 'second' })).count || (await host.call('files', { window: explorer.id, name: 'second.txt' })).count, 1)
      await host.call('keys', { keys: ['ctrl', '1'], window: explorer.id })
      await sleep(1000)
      assert.equal((await host.call('files', { window: explorer.id })).items[0]?.name.slice(0, 5), 'first')
    }
    // Windows closes one tab at a time
    await until('both to be closed', async () => {
      if (!(await host.call('windows')).windows.some((w) => w.id === explorer.id)) return true
      await host.call('arrange', { window: explorer.id, action: 'close' })
      return false
    })
  })

  await test('says what is selected on the desktop', async () => {
    const desktop = path.join(os.homedir(), 'Desktop', 'Bloub test.txt')
    fs.writeFileSync(desktop, 'x')
    try {
      await host.call('keys', { keys: ['win', 'd'] })
      await sleep(1500)
      const { window: front, element } = await host.call('focused')
      console.log('       in front', JSON.stringify(front), JSON.stringify(element))
      assert.match(front.className, /^(?:Progman|WorkerW)$/)
      const named = await until('the file', async () => { const found = await host.call('files', { window: front.id, name: 'Bloub test' }); return found.count === 1 ? found : (await host.call('files', { window: front.id, name: 'Bloub test.txt' })) })
      console.log('       on the desktop', JSON.stringify(named))
      assert.equal(named.items[0].path, desktop)
      await host.call('type', { text: 'Bloub te', window: front.id }) // the letters jump to it
      await sleep(600)
      const selected = await host.call('files', { window: front.id })
      console.log('       selected', JSON.stringify(selected))
      assert.equal(selected.items[0].path, desktop)
      // A folder is a window of the same program, but not the desktop
      spawn('explorer.exe', [os.tmpdir()], { stdio: 'ignore' })
      const above = await until('a folder in front', async () => { const { active } = await host.call('windows'); return active?.className === 'CabinetWClass' && active })
      await sleep(1500) // it takes the front a second time once it is ready
      const back = await host.call('activate', { window: front.id })
      const now = await host.call('focused')
      console.log('       desktop again', JSON.stringify(back), JSON.stringify(now))
      assert.equal(back.ok, true)
      assert.match(now.window.className, /^(?:Progman|WorkerW)$/)
      assert.equal((await host.call('files', { window: front.id })).items[0].path, desktop)
      await host.call('arrange', { window: above.id, action: 'close' })
    } finally {
      fs.rmSync(desktop, { force: true })
      await host.call('keys', { keys: ['win', 'd'] })
      await sleep(800)
    }
  })

  await test('sees whether the person does something else, and names only Enter', async () => {
    await host.call('activate', { window: window.id })
    await host.call('focus', { element: named(await read(window), 'document', 'Notes').id })
    await sleep(400)
    const calm = await host.call('idle')
    console.log('       hands', JSON.stringify(calm))
    assert.deepEqual([calm.key, calm.button, calm.enter, calm.window, calm.own], [false, false, false, window.id, false])
    const during = async (what, run) => {
      let busy = true
      const done = run().finally(() => { busy = false })
      let seen = false
      while (busy) seen = (await host.call('idle'))[what] || seen
      await done
      return seen
    }
    assert.equal(await during('key', () => hand('keys', { keys: ['right'], repeat: 60 })), true)
    assert.equal(await during('enter', () => hand('keys', { keys: ['enter'], repeat: 60 })), true)
    const later = await host.call('idle')
    assert.ok(later.last > calm.last && later.x === calm.x)
    assert.ok(later.rest < 3000, `${later.rest} ms since the person did something`)
    await sleep(600)
    const again = await host.call('hands')
    assert.ok(again.rest >= later.rest + 500 && again.window === window.id)
    assert.ok(again.used === later.used && later.used !== calm.used, 'one input has one time, however late it is asked')
  })

  await test('types into the Start menu', async () => {
    const before = (await host.call('windows')).active
    await host.call('keys', { keys: ['win'] })
    const start = await until('the Start menu', async () => { const { active } = await host.call('windows'); return active?.id !== before?.id && active }, 4000).catch(() => null)
    if (!start) return console.log('       there is none here')
    console.log('      ', JSON.stringify(start), JSON.stringify((await host.call('focused')).element))
    await host.call('type', { text: 'notepad', window: start.id })
    await sleep(1500)
    const now = await host.call('focused')
    console.log('       after typing', JSON.stringify(now))
    await host.call('keys', { keys: ['esc'] })
    await host.call('keys', { keys: ['esc'] })
  })

  await test('reads and uses a web page', async () => {
    const browser = [
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
    ].find((file) => fs.existsSync(file))
    assert(browser, 'no browser here')
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'bloub-web-'))
    const rows = Array.from({ length: 400 }, (_, i) => `<li><a href="#${i}">Entry ${i}</a> <button>Open ${i}</button></li>`).join('')
    fs.writeFileSync(path.join(folder, 'page.html'), `<!doctype html><title>Practice page</title>
      <label>Search <input id="q"></label><button onclick="out.textContent='found ' + q.value">Find</button><p id="out">nothing</p>
      <label>Code <input type="password" value="geheim"></label><label>Amount <input type="number" value="1"></label><textarea aria-label="Note"></textarea><ul>${rows}</ul>`)
    const web = spawn(browser, [`--user-data-dir=${path.join(folder, 'profile')}`, '--no-first-run', '--no-default-browser-check', '--window-size=900,700', path.join(folder, 'page.html')], { stdio: 'ignore' })
    try {
      const page = await until('the browser', () => listed('Practice page'), 30000)
      await host.call('activate', { window: page.id })
      let last
      await until('the page', async () => {
        last = await readAll(page)
        console.log(`       read ${last.elements.length} of ${last.visited} in ${last.ms} ms${last.cut ? ', cut' : ''}`)
        return named(last.elements, 'button', 'Find')
      }, 30000)
      for (const e of last.elements.slice(0, 40)) console.log('       ', JSON.stringify(e))
      assert(!JSON.stringify(last.elements).includes('geheim'), 'a password never leaves the PC')
      const use = async (element) => {
        const at = await host.call('locate', { element: element.id, reveal: true })
        await host.call('click', { x: at.x, y: at.y, button: 'left', ms: 120, window: page.id })
      }
      await use(named(last.elements, 'edit', 'Search'))
      await host.call('type', { text: 'Käse 🧀', window: page.id })
      await use(named(last.elements, 'button', 'Find'))
      await until('the result', async () => named(await read(page), 'text', 'found Käse 🧀'))
      // From the field to the button and on to the password, as a form is filled in with Tab
      await use(named(last.elements, 'edit', 'Search'))
      await assert.rejects(host.call('type', { text: 'x\t\n', window: page.id }), (error) => { console.log('       ', error.code, error.message); return error.code === 'field' })
      await use(named(last.elements, 'edit', 'Search'))
      await assert.rejects(host.call('type', { text: 'x\t\tsecret', window: page.id }), { code: 'password' })
      await use(named(last.elements, 'edit', 'Note'))
      await host.call('type', { text: 'one\ntwo', window: page.id })
      await until('both lines', async () => (await host.call('focused')).element.value === 'one two', 5000) // browsers say it a moment later
      await use(named(await read(page), 'spinner', 'Amount'))
      await host.call('clear', { window: page.id })
      await host.call('type', { text: '5', window: page.id })
      const amount = await until('the amount', async () => { const { element } = await host.call('focused'); return element?.value === '5' && element }, 5000)
      console.log('       ', JSON.stringify(amount))
      const far = (await read(page, 'open 399'))[0]
      console.log('       ', JSON.stringify(far))
      const at = await host.call('locate', { element: far.id, reveal: true })
      console.log('       ', JSON.stringify(at))
      assert(at.y < page.rect.y + page.rect.height, 'scrolled into view')
    } finally { web.kill() }
  })

  await test('closes a window', async () => {
    await host.call('arrange', { window: window.id, action: 'close' })
    await until('closed', async () => !(await listed('Bloub test window')))
    await assert.rejects(host.call('activate', { window: window.id }), { code: 'gone' })
  })

  form.kill()
  person.close()
  host.close()
  await assert.rejects(Promise.race([host.call('nothing'), sleep(40000)]), { code: 'op' })
  console.log('ok   starts again after it was closed')
  host.close()
}

main().catch((error) => { failed++; console.error(error) }).finally(() => {
  console.log(failed ? `${failed} failed` : 'all passed')
  process.exit(failed ? 1 : 0)
})
