// Isolated Electron test: nothing in the windows pops, everything fades, and
// every right-click menu offers the same actions as its "..." button.
// Run: electron tools/test-ui-motion.cjs   (needs `pnpm run build` first)
const { app, BrowserWindow } = require('electron')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const assert = require('node:assert/strict')
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'bloub-motion-'))
app.setPath('userData', userData)
const history = require('../electron/chat/history.cjs')
require('../electron/chat/agent.cjs').createChat = () => ({
  runTurn: async () => {}, abort: () => {}, isBusy: () => false, supportsVision: () => true
})
require('../electron/main.cjs')

const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
async function waitFor(fn, label) {
  for (let i = 0; i < 120; i++) { if (await fn()) return; await delay(50) }
  throw new Error(`Timed out waiting for ${label}`)
}
const byUrl = url => BrowserWindow.getAllWindows().find(w => w.webContents.getURL().endsWith(url))

// Runs in the page: does `action`, then records the opacity of `selector` per frame.
const sampler = (action, selector) => `(async () => {
  ${action}
  const seen = []
  const start = performance.now()
  while (performance.now() - start < 700) {
    const el = document.querySelector(${JSON.stringify(selector)})
    seen.push(el?.checkVisibility({ visibilityProperty: true }) ? Number(getComputedStyle(el).opacity) : null)
    await new Promise(resolve => requestAnimationFrame(resolve))
  }
  return seen
})()`
const between = v => v !== null && v > 0.02 && v < 0.98

/** Everything that scrolls has soft edges: it stands in one of the two lists in chrome.css. */
function scrollEdges() {
  const src = path.join(__dirname, '..', 'src')
  const rules = [src, path.join(src, 'ui')].flatMap((dir) => fs.readdirSync(dir).filter((file) => file.endsWith('.css')).flatMap((file) => {
    const css = fs.readFileSync(path.join(dir, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    return [...css.matchAll(/([^{};]+)\{([^{}]*)\}/g)].map(([, selector, body]) => ({ file, body, selectors: selector.split(',').map((s) => s.trim()) }))
  }))
  const soft = new Set(rules.filter(({ body }) => /animation-timeline: scroll/.test(body)).flatMap(({ selectors }) => selectors))
  const scrolls = rules.filter(({ body }) => /overflow(?:-[xy])?:[^;]*\b(?:auto|scroll)\b/.test(body))
  assert.ok(scrolls.length > 10, 'the scroll areas are found')
  for (const { file, selectors } of scrolls) for (const selector of selectors) assert.ok(soft.has(selector), `${selector} in ${file} scrolls with hard edges, add it to "scroll fade" in chrome.css`)
}

async function run() {
  scrollEdges()
  console.log('PASS everything that scrolls has soft edges')
  await app.whenReady()
  let pet, chat, settings
  await waitFor(() => (pet = byUrl('/index.html')), 'pet window')
  await waitFor(() => pet.webContents.executeJavaScript('!!document.querySelector("#pet-open-chat")'), 'pet toolbar')
  const inPet = js => pet.webContents.executeJavaScript(js)

  const fadesIn = async (evaluate, action, selector, name) => {
    const seen = await evaluate(sampler(action, selector))
    assert.ok(seen.some(between), `${name} fades in: ${JSON.stringify(seen.slice(0, 12))}`)
    assert.equal(seen.at(-1), 1, `${name} ends fully visible`)
  }
  const fadesOut = async (evaluate, action, selector, name) => {
    const seen = await evaluate(sampler(action, selector))
    assert.ok(seen.some(between), `${name} fades out: ${JSON.stringify(seen.slice(0, 12))}`)
    assert.equal(seen.at(-1), null, `${name} is gone afterwards`)
  }

  // Pet menu
  const rightClick = selector => `(() => { const r = document.querySelector('${selector}').getBoundingClientRect(); document.querySelector('${selector}').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 })) })();`
  await fadesIn(inPet, rightClick('#bot'), '#pet-menu', 'pet menu')
  await fadesOut(inPet, `document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));`, '#pet-menu', 'pet menu')
  console.log('PASS pet menu fades in and out')

  const barHeight = () => inPet(`document.querySelector('#pet-bar').offsetHeight`)
  for (const event of [{ type: 'accepted', chipText: '', attachments: [] }, { type: 'token', text: '- one more line\n'.repeat(40) }]) pet.webContents.send('chat:event', event)
  await waitFor(() => inPet(`document.querySelectorAll('#reply-body li').length > 5`), 'long answer')
  await delay(400)
  assert.equal(await barHeight(), 42, 'a long answer scrolls instead of squeezing the bar')
  pet.webContents.send('chat:event', { type: 'done', truncated: false })
  console.log('PASS a long answer leaves the bar whole')

  // Chat list, menus and dialog
  for (const text of ['First chat', 'Second chat']) {
    const { id } = await inPet('window.bloubPet.newChat()')
    history.appendRecord(userData, { role: 'user', parts: [{ type: 'text', text }] }, id)
    history.appendRecord(userData, { role: 'assistant', content: 'A **bold** answer.' }, id)
  }
  await inPet('document.querySelector("#pet-open-chat").click()')
  await waitFor(() => (chat = byUrl('/chat.html')) && chat.isVisible(), 'chat window')
  chat.setSize(560, 720)
  const inChat = js => chat.webContents.executeJavaScript(js)
  await waitFor(() => inChat('document.querySelectorAll(".message-row").length === 2'), 'messages')
  await fadesIn(inChat, `document.querySelector('#toggle-history-btn').click();`, '#history-drawer', 'chat list')
  await waitFor(() => inChat('document.querySelectorAll(".history-item").length === 2'), 'chats listed')
  const labels = () => inChat(`[...document.querySelectorAll('.menu:not(.leaving) .menu-item')].map(b => b.textContent)`)
  await inChat(`document.querySelector('.history-item .more').click()`)
  const fromButton = await labels()
  await inChat(`document.querySelector('.history-item .more').click()`)
  assert.deepEqual(await labels(), [], 'a second click closes the menu')
  await fadesIn(inChat, rightClick('.history-item'), '.menu:not(.leaving)', 'context menu')
  assert.deepEqual(await labels(), fromButton)
  assert.equal(fromButton.at(-1), 'Delete…', 'the destructive action is at the bottom')
  await fadesOut(inChat, `document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));`, '.menu', 'context menu')
  assert.equal(await inChat(`document.querySelector('#history-drawer').classList.contains('hidden')`), false, 'Esc closes the menu, not the list')
  console.log('PASS chat list: right click and "..." open the same menu, Esc closes only the menu')

  await inChat(rightClick('.history-item'))
  await fadesIn(inChat, `document.querySelector('.menu .delete').click();`, '.k-dialog', 'dialog')
  await fadesOut(inChat, `document.querySelector('.k-dialog .k-btn').click();`, '.k-overlay', 'dialog')
  await fadesOut(inChat, `document.querySelector('#toggle-history-btn').click();`, '#history-drawer', 'chat list')
  assert.equal(await inChat('document.querySelectorAll(".history-item").length'), 2, 'Cancel deletes nothing')
  await inChat(rightClick('.message-row.assistant .assistant-content'))
  assert.deepEqual(await labels(), ['Copy message', 'Regenerate'])
  await inChat(rightClick('.message-row.user .user-bubble'))
  assert.deepEqual(await labels(), ['Copy message'], 'opening another menu replaces the first')
  await inChat(`document.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))`)
  assert.deepEqual(await labels(), [], 'a click elsewhere closes the menu')

  // The chat scrolls by itself while an answer streams in; that must not close a menu.
  await inChat(rightClick('.message-row.user .user-bubble'))
  await inChat(`document.querySelector('#messages-container').dispatchEvent(new Event('scroll'))`)
  assert.deepEqual(await labels(), ['Copy message'], 'the menu survives scrolling by the chat')
  await inChat(`document.dispatchEvent(new WheelEvent('wheel', { bubbles: true }))`)
  assert.deepEqual(await labels(), [], 'the mouse wheel closes it')
  await fadesIn(inChat, `document.querySelector('#new-chat-btn').click();`, '#empty-state', 'welcome screen')
  console.log('PASS dialog, chat list, messages and welcome screen fade')

  // Settings
  await inPet('window.bloubPet.toggleSettings()')
  await waitFor(() => (settings = byUrl('/settings.html')) && settings.isVisible(), 'settings window')
  const inSettings = js => settings.webContents.executeJavaScript(js)
  await delay(500)
  await fadesIn(inSettings, `document.querySelector('[data-tab="look"]').click();`, '#pane-look', 'settings page')
  const heights = await inSettings(`(async () => {
    document.querySelector('[data-tab="pet"]').click()
    const seen = []
    for (let i = 0; i < 20; i++) { seen.push(document.querySelector('#scroll').scrollHeight); await new Promise(requestAnimationFrame) }
    return [...new Set(seen)]
  })()`)
  assert.equal(heights.length, 1, `a page opens at its final height: ${heights}`)
  await inSettings(`document.querySelector('[data-tab="chat"]').click()`)
  await fadesIn(inSettings, `document.querySelector('#chat-verbosity-slot button').click();`, '#chat-verbosity-slot .k-select-menu', 'dropdown')
  await fadesOut(inSettings, `document.querySelector('#chat-verbosity-slot button').click();`, '#chat-verbosity-slot .k-select-menu', 'dropdown')

  // The icons keep their place while the sidebar closes around them.
  const icon = '#tabs .nav-icon'
  const sidebar = await inSettings(`(async () => {
    localStorage.removeItem('bloub.settings.sidebarCollapsed')
    const icons = [], widths = []
    document.querySelector('#sidebar-toggle').click()
    const start = performance.now()
    while (performance.now() - start < 500) {
      icons.push(document.querySelector('${icon}').getBoundingClientRect().left)
      widths.push(document.querySelector('#sidebar').getBoundingClientRect().width)
      await new Promise(resolve => requestAnimationFrame(resolve))
    }
    document.querySelector('#sidebar-toggle').click()
    return { icons: [...new Set(icons)], widths }
  })()`)
  assert.equal(sidebar.icons.length, 1, 'sidebar icons do not move')
  assert.ok(sidebar.widths.some(w => w > 60 && w < 216) && sidebar.widths.at(-1) === 56, 'sidebar width animates')
  console.log('PASS settings pages, dropdown, sections and sidebar move smoothly')
}
run().then(() => app.exit(0)).catch(error => { console.error(error); app.exit(1) })
