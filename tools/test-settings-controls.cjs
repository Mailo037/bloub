// Shortcuts, folders, recordings, colours and numbers in Settings, used like a person would.
// pnpm run build && pnpm exec electron tools/test-settings-controls.cjs
const assert = require('node:assert/strict')
const { app } = require('electron')
const openSettings = require('./settings-window.cjs')

async function main() {
  const settings = await openSettings()
  const { win, run, wait, press } = settings
  win.focus()
  const page = (id) => run(`document.querySelector('[data-tab="${id}"]').click()`)
  const calls = async (wanted) => (await run('calls()')).filter(([name]) => name === wanted).map(([, ...args]) => args)
  const text = (selector) => run(`document.querySelector('${selector}').textContent`)

  // A shortcut is pressed, not typed
  await page('chat')
  const hotkey = '#chat-hotkey .k-hotkey'
  assert.equal(await text(hotkey), 'Win + Alt + X')
  const record = async (selector) => { await run(`(() => { const b = document.querySelector('${selector}'); b.focus(); b.click() })()`) }
  await record(hotkey)
  assert.equal(await text(hotkey), 'Press the new keys')
  await press('K')
  assert.equal(await text(hotkey), 'Add Ctrl, Alt or Win', 'a letter alone is not enough')
  await press('K', ['control', 'shift'])
  assert.equal(await text(hotkey), 'Ctrl + Shift + K')
  assert.deepEqual(await calls('setHotkey'), [['Ctrl+Shift+K']])
  assert.equal(await text('#hotkey-status'), '')
  await record(hotkey)
  await press('.', ['control', 'alt'])
  assert.equal(await text(hotkey), 'Ctrl + Alt + .')
  await record(hotkey)
  await press('K', ['control', 'shift'])
  await record(hotkey)
  await press('Escape')
  assert.equal(await text(hotkey), 'Ctrl + Shift + K', 'Esc keeps the old keys')
  assert.equal((await calls('closeSettings')).length, 0, 'and the window')
  await record(hotkey)
  await press('T', ['control', 'alt'])
  await wait(50)
  assert.match(await text('#hotkey-status'), /Another app uses these keys.*Ctrl \+ Alt \+ B opens the chat/)
  await record(hotkey)
  await run(`document.activeElement.blur()`)
  assert.equal(await text(hotkey), 'Ctrl + Alt + T', 'clicking elsewhere keeps the old keys')
  await page('audio')
  await record('#audio-ptt .k-hotkey')
  await press('Backspace')
  assert.equal(await text('#audio-ptt .k-hotkey'), 'None')
  assert.deepEqual(await calls('setAudioPttHotkey'), [[null]])
  console.log('PASS shortcuts are recorded, checked and kept')

  // Who turns speech into text, and the models for this PC
  const speech = () => run(`({
    choice: document.querySelector('#speech-service-slot .k-select-trigger').textContent.trim(),
    models: [...document.querySelectorAll('.speech-model')].map((row) => [...row.querySelectorAll('.grant-name, small, button')].filter((e) => e.checkVisibility()).map((e) => e.textContent).filter(Boolean)),
    shown: ['speech-key-row', 'speech-local', 'speech-server'].filter((id) => !document.getElementById(id).classList.contains('hidden')),
    key: document.getElementById('speech-key-name').textContent
  })`)
  const press1 = (model) => run(`document.querySelectorAll('.speech-model')[${model}].querySelector('.k-action-btn').click()`)
  const more = async (model) => {
    await run(`document.querySelectorAll('.speech-model')[${model}].querySelector('[title="More"]').click()`)
    return run(`[...document.querySelectorAll('.menu:not(.leaving) .menu-item')].map(e => e.textContent)`)
  }
  let now = await speech()
  assert.deepEqual(now.shown, ['speech-local'], 'without anything chosen it happens on this PC')
  const [first, second] = now.models
  assert.deepEqual([first[2], first[3], second[3]], ['671 MB to download, once', 'Download', 'Download'])
  const pressKey = (model) => run(`(() => { const b = document.querySelectorAll('.speech-model')[${model}].querySelector('.k-action-btn'); b.focus(); b.click(); return document.activeElement === b })()`)
  // A double click starts it and does not stop it again
  await run(`[1, 2].forEach((detail) => document.querySelector('.speech-model .k-action-btn').dispatchEvent(new MouseEvent('click', { detail, bubbles: true })))`)
  await wait(50)
  assert.equal((await calls('cancelSpeechDownload')).length, 0)
  await run(`speechTest.setModel('parakeet', { received: 335.5e6 })`)
  now = await speech()
  assert.deepEqual(now.models[0].slice(2), ['336 MB of 671 MB', 'Stop'])
  assert.equal(await run(`document.querySelector('.speech-model .update-progress-fill').style.width`), '50%')
  await press1(0)
  await wait(50)
  assert.deepEqual((await speech()).models[0].slice(2), ['336 MB of 671 MB', 'Go on'], 'what is there is kept')
  await pressKey(0)
  await run(`speechTest.endDownload('parakeet', { installed: true, received: 671e6 }, { ok: true })`)
  await wait(50)
  assert.deepEqual((await speech()).models[0].slice(2), ['In use'])
  const spoken = () => run(`({ focus: document.activeElement.title, news: [...document.querySelectorAll('.speech-news')].map((n) => n.textContent) })`)
  assert.deepEqual(await spoken(), { focus: 'More', news: ['Parakeet is in use', ''] }, 'the focus stays in the row')
  await run(`speechTest.setModel('whisper', { installed: true, received: 375e6 })`)
  await press1(1)
  await wait(50)
  now = await speech()
  assert.deepEqual([now.models[0].slice(2), now.models[1].slice(2)], [['Use'], ['In use']])
  const { transcriptionProvider, speechModel } = (await calls('updateConfig')).at(-1)[0].audio
  assert.deepEqual([transcriptionProvider, speechModel], ['local', 'whisper'], 'choosing a model is also choosing this PC')
  assert.deepEqual(await more(1), ['Delete'])
  await run(`document.querySelector('.menu:not(.leaving) .danger').click()`)
  await wait(100)
  assert.equal((await calls('removeSpeechModel')).length, 0, 'asks first')
  await run(`[...document.querySelectorAll('.k-dialog button, [role="alertdialog"] button, [role="dialog"] button')].find((b) => b.textContent === 'Delete').click()`)
  await wait(400)
  assert.deepEqual(await calls('removeSpeechModel'), [['whisper']])
  assert.deepEqual((await speech()).models.map((row) => row.at(-1)), ['In use', 'Download'], 'the other one steps in')
  // Another service: its key, no models
  await run(`document.querySelector('#speech-service-slot .k-select-trigger').click()`)
  await run(`[...document.querySelectorAll('#speech-service-slot .k-option')].find((o) => o.textContent.startsWith('Groq')).click()`)
  await wait(600)
  now = await speech()
  assert.deepEqual([now.choice, now.shown, now.key], ['Groq', ['speech-key-row'], 'Groq key'])
  await run(`document.getElementById('speech-key-btn').click()`)
  await wait(100)
  assert.equal(await run('document.activeElement.id'), 'groq-apikey', 'the button leads to the field for the key')
  await page('audio')
  // The server has to run on this PC
  await run(`document.querySelector('#speech-service-slot .k-select-trigger').click()`)
  await run(`[...document.querySelectorAll('#speech-service-slot .k-option')].find((o) => o.textContent.startsWith('Your own')).click()`)
  await wait(100)
  const server = (url) => run(`(() => { const i = document.getElementById('speech-server-url'); i.value = '${url}'; i.dispatchEvent(new Event('change')); return i.validationMessage })()`)
  assert.match(await server('http://192.168.1.5:8080/inference'), /has to run on this PC/)
  assert.match(await server('127.0.0.1'), /full web address/)
  assert.equal(await server('http://127.0.0.1:9000/inference'), '')
  assert.deepEqual((await calls('updateConfig')).map(([c]) => c.audio?.whisperUrl).filter(Boolean), ['http://127.0.0.1:9000/inference'])
  console.log('PASS speech to text: download, stop, go on, use, delete, other services')

  // Recent recordings
  assert.deepEqual(await run(`[...document.querySelectorAll('.recording-text')].map(e => e.textContent)`),
    ['Water the plants tomorrow', 'Bloub could not understand this one.'])
  await run(`document.querySelector('.recording [title="Copy text"]').click()`)
  assert.deepEqual(await calls('copyDictation'), [['a']])
  const menu = async (row) => {
    await run(`document.querySelectorAll('.recording')[${row}].querySelector('[title="More"]').click()`)
    return run(`[...document.querySelectorAll('.menu:not(.leaving) .menu-item')].map(e => e.textContent)`)
  }
  assert.deepEqual(await menu(1), ['Turn into text again', 'Save the audio', 'Delete'])
  await run(`document.querySelector('.menu:not(.leaving) .danger').click()`)
  await wait(400)
  assert.deepEqual(await calls('deleteDictation'), [['b']])
  assert.equal(await run(`document.querySelectorAll('.recording').length`), 1)
  console.log('PASS recent recordings')

  // Folders
  await page('access')
  assert.match(await text('#grant-list'), /No folders yet/)
  await run(`document.getElementById('add-folder-btn').click()`)
  await wait(50)
  assert.equal(await text('#grant-list .grant-name'), 'Notes')
  await run(`window.kept = document.querySelector('.grant-chip'); document.querySelector('.grant-chip .k-switch').click()`)
  await wait(50)
  assert.equal(await run(`window.kept === document.querySelector('.grant-chip')`), true, 'the row stays the same')
  assert.deepEqual(await calls('setGrantSecrets'), [['C:\\Users\\me\\Notes', true]])
  assert.equal(await run(`document.querySelector('.grant-chip .k-switch').getAttribute('aria-checked')`), 'true')
  await run(`document.querySelector('.grant-chip [title="Remove folder"]').click()`)
  await wait(400)
  assert.equal(await run(`document.querySelectorAll('.grant-chip').length`), 0)
  assert.match(await text('#grant-list'), /No folders yet/)

  // Numbers stay within their limits, an empty field goes back to the usual value
  const number = async (id, value) => run(`(() => { const i = document.getElementById('${id}'); i.value = '${value}'; i.dispatchEvent(new Event('change')); return i.value })()`)
  assert.deepEqual([await number('max-tool-calls', 999), await number('max-tool-calls', ''), await number('max-draw-calls', 0)], ['60', '12', '0'])
  console.log('PASS folders and limits')

  // Choosing a look keeps the focus, says what is chosen, and the mark can be seen on every colour
  await page('look')
  await run(`(() => { const b = document.querySelector('.swatch[data-id="kaki"]'); b.focus(); b.click() })()`)
  await wait(60)
  const look = await run(`({ focus: document.activeElement.dataset.id, pressed: [...document.querySelectorAll('#color-row [aria-pressed="true"]')].map(b => b.dataset.id) })`)
  assert.deepEqual(look, { focus: 'kaki', pressed: ['kaki'] })
  const weak = await run(`[...document.querySelectorAll('.swatch')].map((b) => {
    const light = (c) => { const [r, g, b] = c.match(/[\\d.]+/g).map(n => { n /= 255; return n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4 }); return 0.2126 * r + 0.7152 * g + 0.0722 * b }
    const s = getComputedStyle(b), [x, y] = [light(s.backgroundColor), light(s.color)].sort((p, q) => q - p)
    return [b.dataset.id, (x + 0.05) / (y + 0.05)]
  }).filter(([, contrast]) => contrast < 4)`)
  assert.deepEqual(weak, [])
  console.log('PASS look: focus, chosen state and contrast')

  // While recording is off, the parts of the activity log say so and can still be set up
  await page('recall')
  assert.match(await text('#recall-sources-note'), /what else/)
  await run(`document.querySelector('#recall-master-slot .k-switch').click()`)
  await wait(60)
  assert.match(await text('#recall-sources-note'), /while .* is off/)
  assert.equal(await run(`!!document.querySelector('#recall-sources [inert], #recall-sources :disabled')`), false)

  // Links open outside
  await page('connections')
  await run(`document.querySelector('#gemini-key-guide [data-open]').click()`)
  assert.deepEqual(await calls('openExternal'), [['https://aistudio.google.com/app/apikey']])
  assert.deepEqual(settings.errors, [])
  console.log('PASS activity and links')
}
main().then(() => app.exit(0)).catch((error) => { console.error(error); app.exit(1) })
