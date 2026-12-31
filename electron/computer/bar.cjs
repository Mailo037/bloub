// The small window at the top of the screen while Bloub uses the PC: it says what Bloub
// does, asks before important steps and stops everything. It also moves Bloub's other
// windows out of the way. The page is src/control.html.

const WIDTH = 460
const HEIGHT = 380 // room for a question with a long text, the rest of it lets the mouse through
const FADE_MS = 320

/**
 * `electron`: { BrowserWindow, screen, globalShortcut, ipcMain }.
 * `options`, `load`: how Bloub makes and fills a window without a frame.
 * `windows()`: Bloub's windows, `{ pet, others }`. `petIgnores()`: whether the pet lets the mouse through anyway.
 * `onStop()`: the person pressed Stop.
 */
function createBar({ electron, options, load, windows, petIgnores, onStop }) {
  const { BrowserWindow, screen, globalShortcut, ipcMain } = electron
  let bar = null
  let ready = null
  let state = { view: 'off' }
  let question = null
  let nextQuestion = 1
  let controlling = false
  let through = false // the mouse goes through everything that belongs to Bloub
  let hovered = false
  let wanted = false // it should be on the screen
  let hideTimer = null
  let steppedBack = []
  let putAway = []
  let escHeld = false

  const alive = (window) => window && !window.isDestroyed()
  /** Bloub's windows that are not in its own pictures. */
  const own = () => { const { pet, others } = windows(); return [pet, ...others].filter(alive) }

  function open() {
    if (alive(bar)) return ready
    bar = new BrowserWindow(options({
      width: WIDTH,
      height: HEIGHT,
      show: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      // A click on it must not take the focus from the window Bloub works in.
      focusable: false,
      resizable: false,
      movable: false
    }))
    bar.setContentProtection(true) // never in Bloub's own pictures
    bar.setAlwaysOnTop(true, 'screen-saver')
    bar.setIgnoreMouseEvents(true, { forward: true })
    const mine = bar
    ready = new Promise((resolve) => {
      const loaded = (event) => { if (alive(mine) && event.sender === mine.webContents) { ipcMain.off('control:ready', loaded); resolve() } }
      ipcMain.on('control:ready', loaded)
      setTimeout(resolve, 4000)
    })
    // Nobody could stop Bloub any more, so it stops by itself. The next time gets a new window.
    bar.webContents.on('render-process-gone', () => {
      if (alive(mine)) mine.destroy()
      if (state.view !== 'off') onStop()
    })
    bar.on('closed', () => { if (bar === mine) bar = null })
    load(bar, 'control.html')
    return ready
  }

  function send(next) {
    state = next
    if (alive(bar)) bar.webContents.send('control:state', state)
  }

  /** At the top of the screen where the mouse is. */
  function place() {
    const { workArea } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()) || screen.getPrimaryDisplay()
    bar.setBounds({ x: Math.round(workArea.x + (workArea.width - WIDTH) / 2), y: workArea.y, width: WIDTH, height: HEIGHT })
  }

  async function show() {
    wanted = true
    clearTimeout(hideTimer)
    await open()
    if (!wanted || !alive(bar)) return
    send(state) // what was said before the page was there got lost
    if (bar.isVisible()) return
    place()
    bar.showInactive()
    bar.setContentProtection(true) // Windows can forget it while a window is hidden
  }

  const mouse = () => {
    if (alive(bar)) bar.setIgnoreMouseEvents(through || !hovered, { forward: true })
    const { pet } = windows()
    if (alive(pet)) pet.setIgnoreMouseEvents(through || petIgnores(), { forward: true })
  }

  ipcMain.on('control:hover', (event, on) => {
    if (!alive(bar) || event.sender !== bar.webContents) return
    hovered = on === true
    mouse()
  })
  ipcMain.on('control:stop', (event) => { if (alive(bar) && event.sender === bar.webContents) onStop() })
  ipcMain.on('control:answer', (event, id, yes) => {
    if (alive(bar) && event.sender === bar.webContents && question?.id === id) question.done(yes === true)
  })

  /**
   * true, false, or null when nobody answered. `text`: what will be sent or typed.
   * `cut`: there is more of it than Bloub could read.
   * `said`: what the model says about it. `risky`: it destroys something or costs money.
   */
  async function ask({ title, detail = '', text = '', cut = false, said = '', risky = false, yes, no, signal, ms }) {
    await show()
    if (signal?.aborted) return false
    question?.done(false)
    const before = state
    const id = nextQuestion++
    const answer = await new Promise((resolve) => {
      const timer = setTimeout(() => question?.done(null), ms)
      const stop = () => question?.done(false)
      question = {
        id,
        done(value) {
          clearTimeout(timer)
          signal?.removeEventListener('abort', stop)
          question = null
          resolve(value)
        }
      }
      signal?.addEventListener('abort', stop, { once: true })
      send({ view: 'ask', id, title, detail, text, cut, said, risky, yes, no })
    })
    if (controlling) send({ ...before, view: 'work' })
    else if (answer !== true) end()
    return answer
  }

  function status(view, note) {
    if (!controlling) return
    send({ view, note: note ?? state.note ?? '', esc: escHeld })
  }

  const holdEsc = () => { escHeld = globalShortcut.register('Escape', onStop) }
  const freeEsc = () => { if (escHeld) globalShortcut.unregister('Escape'); escHeld = false }

  /** From now on Bloub uses mouse and keyboard. */
  function begin() {
    if (controlling) return
    controlling = true
    holdEsc()
    for (const window of own()) window.setContentProtection(true)
    // The windows Bloub works in have to be able to cover its chat.
    steppedBack = windows().others.filter((window) => alive(window) && window.isAlwaysOnTop())
    for (const window of steppedBack) window.setAlwaysOnTop(false)
    send({ view: 'work', note: '', esc: escHeld })
    void show()
  }

  function backOnTop(window) {
    window.setAlwaysOnTop(true, 'floating')
    if (window.isAlwaysOnTop()) return
    // Windows can ignore that for a window that lies behind the one in front. Told to be a
    // normal window once more it comes up first, and then it may stay on top again.
    window.setAlwaysOnTop(false)
    window.setAlwaysOnTop(true, 'floating')
  }

  function end() {
    wanted = false
    question?.done(false)
    if (controlling) {
      controlling = false
      freeEsc()
      through = false
      mouse()
      for (const window of own()) window.setContentProtection(false)
      for (const window of steppedBack) if (alive(window)) backOnTop(window)
      for (const { window, minimized } of putAway) {
        if (!alive(window)) continue
        if (minimized && window.isMinimized()) window.restore()
        else if (!minimized) window.showInactive()
      }
      steppedBack = []
      putAway = []
    }
    if (state.view === 'off') return
    send({ view: 'off' })
    hideTimer = setTimeout(() => { if (alive(bar) && state.view === 'off') bar.hide() }, FADE_MS)
  }

  /** While Bloub's mouse is on its way nothing of Bloub may catch the click. */
  async function passThrough(on) {
    through = on
    mouse()
    if (on) await new Promise((resolve) => setTimeout(resolve, 15))
  }

  /** The chat or the settings lie right where Bloub has to click. They come back at the end. */
  async function stepAside() {
    for (const window of windows().others) {
      if (!alive(window) || !window.isVisible() || window.isMinimized()) continue
      const minimized = window.isMinimizable()
      putAway.push({ window, minimized })
      if (minimized) window.minimize()
      else window.hide()
    }
    await new Promise((resolve) => setTimeout(resolve, 260))
  }

  /** Runs `take` while Bloub is not in the picture. */
  async function hidden(take) {
    if (controlling) return take()
    const all = own()
    for (const window of all) window.setContentProtection(true)
    try {
      await new Promise((resolve) => setTimeout(resolve, 60)) // until Windows has drawn the screen once more
      return await take()
    } finally {
      if (!controlling) for (const window of all) if (alive(window)) window.setContentProtection(false)
    }
  }

  /** Bloub presses Esc itself. That is not the person who wants to stop. */
  async function withoutEsc(press) {
    const held = escHeld
    freeEsc()
    try { return await press() } finally {
      if (held && controlling) setTimeout(() => { if (controlling && !escHeld) holdEsc() }, 80)
    }
  }

  return {
    show, ask, status, begin, end, passThrough, stepAside, hidden, withoutEsc,
    /** The pet asks for the mouse, or lets it through. */
    petMouse: mouse,
    /** Another part of Bloub registered all shortcuts anew. */
    keepEsc: () => { if (escHeld) holdEsc() },
    get busy() { return controlling || question !== null },
    get window() { return alive(bar) ? bar : null }
  }
}

module.exports = { createBar }
