// The sidebar of Settings: folding, names, memory, search and keyboard.
// pnpm run build && pnpm exec electron tools/test-settings-sidebar.cjs
const assert = require('node:assert/strict')
const { app } = require('electron')
const openSettings = require('./settings-window.cjs')

async function main() {
  const settings = await openSettings()
  const { win, run, wait, press } = settings
  const load = async () => { await settings.load(); await wait(150) }
  // The width and the labels move, so look at the state they arrive at.
  const state = () => run(`(document.getAnimations().filter(a => a instanceof CSSTransition).forEach(a => a.finish()), {
    width: document.getElementById('sidebar').getBoundingClientRect().width,
    expanded: document.getElementById('sidebar-toggle').getAttribute('aria-expanded'),
    label: document.getElementById('sidebar-toggle').getAttribute('aria-label'),
    searchVisible: document.getElementById('search-input').getClientRects().length > 0,
    focused: document.activeElement.id || document.activeElement.dataset.tab,
    filtered: document.querySelectorAll('.search-hidden').length,
    query: document.getElementById('search-input').value,
    page: document.querySelector('.pane:not(.hidden)')?.id
  })`)
  const click = (id) => run(`document.getElementById('${id}').click()`)

  assert.equal((await state()).width, 220)
  await click('sidebar-toggle')
  let now = await state()
  assert.deepEqual([now.width, now.expanded, now.label, now.searchVisible], [56, 'false', 'Expand sidebar', false])
  assert.equal(await run(`[...document.querySelectorAll('#tabs button')].every(b => b.title && b.getAttribute('aria-label') === b.title && b.getBoundingClientRect().width > 0)`), true)
  await load()
  assert.equal((await state()).width, 56, 'stays folded after a restart')

  await click('search-toggle')
  now = await state()
  assert.deepEqual([now.width, now.focused], [220, 'search-input'])
  await settings.names()
  await settings.search('no such setting')
  assert((await state()).filtered > 0)
  await click('sidebar-toggle')
  now = await state()
  assert.deepEqual([now.query, now.filtered, now.focused], ['', 0, 'sidebar-toggle'], 'folding ends the search')
  for (const key of ['K', 'F']) {
    await run(`document.activeElement.blur()`)
    await press(key, ['control'])
    now = await state()
    assert.deepEqual([now.width, now.focused], [220, 'search-input'], `Ctrl+${key}`)
  }
  await press('Escape')
  assert.equal((await state()).searchVisible, true, 'Esc leaves the field where it is')

  // Arrow keys walk through the pages
  await run(`document.querySelector('#tabs .on').focus()`)
  await press('Down')
  now = await state()
  assert.deepEqual([now.page, now.focused], ['pane-look', 'look'])
  await press('Up')
  await press('Up')
  assert.equal((await state()).page, 'pane-about')

  await load()
  assert.equal((await state()).width, 220, 'stays open after a restart')
  win.setSize(480, 600)
  await click('sidebar-toggle')
  assert.equal((await state()).width, 56)
  assert.equal(await run(`getComputedStyle(document.getElementById('sidebar-toggle')).getPropertyValue('-webkit-app-region')`), 'no-drag')
  assert.deepEqual(settings.errors, [])
  console.log('PASS: sidebar folding, names, memory, search, Ctrl+K, Ctrl+F, Esc and arrow keys')
}
main().then(() => app.exit(0)).catch((error) => { console.error(error); app.exit(1) })
