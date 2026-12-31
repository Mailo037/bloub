// Finds every setting, by its own name and by the words people use for it.
// pnpm run build && pnpm exec electron tools/test-settings-search.cjs
const assert = require('node:assert/strict')
const { app } = require('electron')
const openSettings = require('./settings-window.cjs')

const EXPECTED = {
  // the words on the page, and older names
  hotkey: 'Shortcut', provider: 'AI service', transcription: 'Speech to text', verbosity: 'Answer length', autostart: 'Open when the PC starts',
  'random events': 'Little moves on its own', 'push to talk': 'Hold to talk', workspace: 'Folders', screenshot: 'See all screens', retention: 'Keep for',
  clipboard: 'Copied text', purge: 'Delete everything', cursor: 'Eyes follow the mouse', expression: 'Face', claude: 'AI service',
  'voice sound': 'Voice', version: 'Bloub', update: 'Bloub', bug: 'Help', tutorial: 'Introduction',
  // German
  tastenkürzel: 'Shortcut', schlüssel: 'OpenAI key', farbe: 'Color', größe: 'Size', grosse: 'Size', gesicht: 'Face', maus: 'Eyes follow the mouse',
  gedächtnis: 'Remember things about me', ordner: 'Folders', laufwerk: 'The whole C: drive', bildschirmfoto: 'See all screens', befehle: 'Run commands',
  vorlesen: 'Read answers aloud', spracherkennung: 'Speech to text', zwischenablage: 'Copied text', beenden: 'Quit Bloub', löschen: 'Delete everything',
  'mikrofon': 'Speech to text', transkribieren: 'Speech to text', 'ohne internet': 'Speech to text', whisper: 'Speech model', sprachmodell: 'Speech model', aktualisieren: 'Bloub', anbieter: 'AI service', modell: 'Model', 'neu anfangen': 'Start fresh', aufnahmen: 'Recent recordings',
  'einführung': 'Introduction', anleitung: 'Introduction',
  // typing mistakes
  shrotcut: 'Shortcut', permisions: 'File access', tastenkurzl: 'Shortcut', recordngs: 'Recent recordings', chorme: 'Browser',
  // several words, in any order
  groq: 'Groq key', 'groq transcribe': 'Speech to text', parakeet: 'Speech model',
  'files change': 'File access', 'key gemini': 'Gemini key', 'record terminal': 'Terminal commands'
}

async function main() {
  const settings = await openSettings()
  const { run, wait, search, press } = settings
  await settings.names()

  // every setting is found by its own name
  const all = await run(`[...document.querySelectorAll('.well:not(.hidden) .well-body > :not(.hidden)')].map(window.nameOf)`)
  assert(all.length > 45, `${all.length} settings`)
  for (const name of new Set(all)) assert((await search(name)).includes(name), `“${name}” finds itself`)
  console.log(`PASS ${all.length} settings, each found by its own name`)

  const wrong = []
  for (const [words, name] of Object.entries(EXPECTED)) {
    const found = await search(words)
    if (!found.includes(name) || found.length > 16) wrong.push(`“${words}” should find “${name}”, got ${found.length}: ${found.join(', ')}`)
  }
  assert.deepEqual(wrong, [])
  assert.deepEqual(await search('schriftart'), [])
  console.log('PASS older names, German words, typing mistakes and several words')

  // what the page shows around the results
  await run(`document.querySelector('[data-tab="chat"]').click()`)
  await search('schlüssel')
  const state = () => run(`({
    pages: [...document.querySelectorAll('.pane:not(.hidden)')].map(p => p.id),
    hits: Object.fromEntries([...document.querySelectorAll('#tabs [data-hits]')].map(t => [t.dataset.tab, t.dataset.hits])),
    on: document.querySelector('#tabs .on')?.dataset.tab ?? null,
    status: document.getElementById('search-status').textContent,
    empty: !document.getElementById('search-empty').classList.contains('hidden'),
    title: document.getElementById('search-empty-title').textContent,
    query: document.getElementById('search-input').value,
    hiddenRows: document.querySelectorAll('.search-hidden').length,
    marks: CSS.highlights.get('settings-search')?.size ?? 0,
    focus: document.activeElement.id || document.activeElement.className
  })`)
  let now = await state()
  assert.deepEqual(now.pages, ['pane-connections', 'pane-audio'])
  assert.equal(now.hits.connections, '5')
  assert.equal(now.hits.look, '0')
  assert.match(now.status, /^\d+ settings found$/)
  await search('key')
  assert((await state()).marks > 3, 'the found words are marked')

  // Enter changes nothing. Down goes to the first result that can be seen, Esc back to the
  // page from before, then it closes
  await search('model')
  await press('Enter')
  assert.equal((await state()).focus, 'search-input')
  await press('Down')
  assert.notEqual((await state()).focus, 'search-input')
  assert.equal(await run(`document.documentElement.classList.contains('tabbing') && document.activeElement.checkVisibility()`), true)
  await press('Escape')
  now = await state()
  assert.deepEqual([now.pages, now.on, now.query, now.hiddenRows, now.marks], [['pane-chat'], 'chat', '', 0, 0])
  assert.equal((await run('calls()')).filter(([name]) => name === 'closeSettings').length, 0)
  await press('Escape')
  await wait(250)
  assert.equal((await run('calls()')).filter(([name]) => name === 'closeSettings').length, 1)
  console.log('PASS counts, marks, Down, Esc')

  // Results of several pages stand below each other. An open list lies above all of them.
  await run(`document.querySelector('[data-tab="chat"]').click()`)
  for (const query of ['answer', 'service', 'read']) {
    await search(query)
    await wait(300)
    const covered = await run(`(async () => {
      const covered = []
      for (const list of document.querySelectorAll('.pane:not(.hidden) .well:not(.search-hidden) .k-select')) {
        const trigger = list.querySelector('.k-select-trigger')
        if (!trigger.checkVisibility() || list.closest('.search-hidden')) continue
        trigger.scrollIntoView({ block: 'center' })
        trigger.click()
        await new Promise((r) => setTimeout(r, 500))
        const menu = list.querySelector('.k-select-menu'), box = menu.getBoundingClientRect()
        for (const y of [box.top + 12, (box.top + box.bottom) / 2, box.bottom - 12]) {
          const hit = document.elementFromPoint(box.left + 30, y)
          if (!menu.contains(hit)) covered.push(trigger.textContent.trim() + ' by ' + (hit?.id || hit?.className))
        }
        trigger.click()
      }
      return covered
    })()`)
    assert.deepEqual(covered, [], query)
  }
  console.log('PASS open lists in the results are not covered')

  // nothing found, a click on a page, the button in the field
  await search('schriftart')
  now = await state()
  assert(now.empty && now.title === 'Nothing found for “schriftart”' && !now.pages.length)
  await run(`document.querySelector('#search-ideas button').click()`)
  assert.equal((await state()).empty, false)
  await run(`document.querySelector('[data-tab="access"]').click()`)
  now = await state()
  assert.deepEqual([now.pages, now.on, now.query, now.hiddenRows], [['pane-access'], 'access', '', 0])
  await search('color')
  await run(`document.getElementById('search-clear').click()`)
  now = await state()
  assert.deepEqual([now.pages, now.query, now.focus], [['pane-access'], '', 'search-input'])
  assert.deepEqual(settings.errors, [])
  console.log('PASS empty result, leaving the search')
}
main().then(() => app.exit(0)).catch((error) => { console.error(error); app.exit(1) })
