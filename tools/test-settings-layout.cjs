// Structure and texts of the settings pages: order, plain English, nothing cut off, no lines.
// pnpm run build && pnpm exec electron tools/test-settings-layout.cjs
const assert = require('node:assert/strict')
const { app } = require('electron')
const openSettings = require('./settings-window.cjs')

// Words that explain nothing to someone who is not a developer.
const JARGON = /\b(endpoint|wire protocol|grants?|granted|verbosity|TTS|STT|token|producer|spool|hooks?|purge|retention|payload|pad settings|opt-in|root)\b/i
const GERMAN = /Transkription|Sprachchat|verwendet|Aufnahmen|Diktate|Werkzeuge|Suchen|Schließen|encre|framboise|clementine/

async function main() {
  const settings = await openSettings()
  const { win, run, wait } = settings
  const page = await run(`(() => {
    const ids = [...document.querySelectorAll('[id]')].map(el => el.id)
    const visible = (root) => { const clone = root.cloneNode(true); clone.querySelectorAll('.guide-list, #recall-ext-status, [data-tech]').forEach(e => e.remove()); return clone.textContent }
    return {
      lang: document.documentElement.lang,
      twice: ids.filter((id, i) => ids.indexOf(id) !== i),
      tabs: [...document.querySelectorAll('#tabs span')].map(e => e.textContent),
      text: [...document.querySelectorAll('.sidebar, .pane')].map(visible).join(' '),
      labels: [...document.querySelectorAll('[title], [aria-label], [placeholder]')].flatMap(el => ['title', 'aria-label', 'placeholder'].map(a => el.getAttribute(a) || '')).join(' '),
      hints: [...document.querySelectorAll('.setting-copy p, .k-switch-desc')].map(e => e.textContent.trim()).filter(Boolean),
      words: [...document.querySelectorAll('.well-body > *')].filter(row => !row.dataset.search && !row.closest('.well').dataset.search).map(row => row.textContent.trim().slice(0, 40)).filter(Boolean),
      switches: document.querySelectorAll('.k-switch').length
    }
  })()`)
  assert.equal(page.lang, 'en')
  assert.deepEqual(page.twice, [], 'every id once')
  assert.deepEqual(page.tabs, ['AI model', 'Appearance', 'Chat', 'Voice', 'Behavior', 'Permissions', 'Activity', 'About'])
  assert(page.switches >= 15)
  for (const text of [page.text, page.labels]) {
    assert.doesNotMatch(text, GERMAN)
    assert.doesNotMatch(text, JARGON)
    assert.doesNotMatch(text, /—/, 'no dashes between two half sentences')
  }
  assert.deepEqual(page.hints.filter((hint) => hint.length > 125), [], 'an explanation is short')
  assert.deepEqual(page.words, [], 'every setting has extra words for the search')
  console.log(`PASS texts: ${page.tabs.length} pages, ${page.hints.length} short explanations, no jargon`)

  // no page is wider than the window, at any size
  for (const width of [900, 680, 480]) {
    win.setSize(width, 800)
    await wait(80)
    const cut = await run(`(async () => {
      const cut = []
      for (const tab of document.querySelectorAll('#tabs [data-tab]')) {
        tab.click()
        await new Promise(requestAnimationFrame)
        const pane = document.getElementById('pane-' + tab.dataset.tab), right = pane.getBoundingClientRect().right + 1
        for (const el of pane.querySelectorAll('.well-body *')) if (el.getClientRects().length && !el.closest('.k-select-menu, .swatch, .k-switch') && el.getBoundingClientRect().right > right) cut.push(tab.dataset.tab + ' ' + (el.id || el.className))
      }
      return cut
    })()`)
    assert.deepEqual(cut, [], `at ${width}px`)
  }
  console.log('PASS nothing is cut off at 900, 680 and 480 px')

  // no lines and no outlines while the mouse is used
  const lines = await run(`(() => {
    document.documentElement.classList.remove('tabbing')
    return [...document.querySelectorAll('#card *')].filter(el => !(el instanceof SVGElement)).filter((el) => {
      const s = getComputedStyle(el)
      el.focus?.({ focusVisible: true })
      return parseFloat(s.borderTopWidth) > 0 || parseFloat(s.borderBottomWidth) > 0 || parseFloat(s.outlineWidth) > 0 && s.outlineStyle !== 'none'
    }).map(el => el.id || el.className)
  })()`)
  assert.deepEqual(lines, [])
  assert.deepEqual(settings.errors, [])
  console.log('PASS no lines, no outlines')
}
main().then(() => app.exit(0)).catch((error) => { console.error(error); app.exit(1) })
