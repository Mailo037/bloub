// One request of the person that uses the PC: looking, acting, asking, waiting for the
// hands of the person, and stopping. It only knows its parts (helper, pictures, window
// on the screen) through what is passed in, so tools/test-computer.cjs can replace them.
const guard = require('./guard.cjs')
const { describe, windowId, windowName, quote } = require('./view.cjs')
const { difference } = require('./screen.cjs')
const { HostError } = require('./host.cjs')

const MAX_ELEMENTS = 220
const CALM_MS = 1200 // so long the hands have to rest before Bloub goes on
const CALM_AFTER_YES_MS = 600 // the hand that pressed Allow only has to let go
const PATIENCE_MS = 90000
const SETTLE_MS = 1500
const TYPES_PER_SECOND = 150 // slower than it is, for the time limit
const JUMP_MS = 250 // so long a Tab or a new line in a text takes at most
const ANSWER_MS = 90000
const READING_MS = 60 // for every character of the text in a question
const BUSY_MS = 15000 // so long somebody can still have their next key press in mind
const ANSWERED_MS = 1500 // so long the hand that answered moves on
const AWAKE_MS = 60000 // the helper ends after some idle minutes, but not while somebody still reads

const NOT_A_FIELD = new Set(['button', 'splitbutton', 'checkbox', 'radiobutton', 'menuitem', 'tabitem', 'hyperlink', 'slider', 'image'])

/** Ends the step, with a text for the model. */
const no = (code, message) => new HostError(code, message)

/** Titles of windows and names of buttons are in errors too. They can not end a <screen> there, and not fill the chat. */
function plain(message) {
  const text = message.replace(/\s+/g, ' ').replace(/</g, '‹').replace(/>/g, '›').trim()
  return text.length > 600 ? `${text.slice(0, 600)}…` : text
}

/** Two of the same name? Long names come shortened, and spaces can be missing. */
function sameName(whole, shown) {
  const [a, b] = [whole, shown].map((name) => String(name ?? '').replace(/\s+/g, ' ').trim())
  return a === b || (b.endsWith('…') && b.length > 1 && a.startsWith(b.slice(0, -1)))
}
/**
 * A name for a question. It must not hide its ending: signs that turn the direction of the text are
 * gone, many blanks are one, and a long name is cut in the middle.
 */
function readable(name) {
  const signs = [...String(name ?? '').replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').replace(/[\s\u115f\u1160\u200b-\u200d\u2060\u2800\u3164\uffa0]+/g, ' ').trim()]
  return signs.length > 100 ? `${signs.slice(0, 70).join('')}…${signs.slice(-28).join('')}` : signs.join('')
}

const TELL_THE_REST = 'Tell the user what is done and what is left. They can say "go on".'

/** "(3) Mail", "Inbox (3)", "Mail - 1 new item" and "• Mail" only say that something new came in. "Offer (1)" is a name. */
function withoutNews({ title, ...window }) {
  if (guard.isExplorer(window)) return title
  const name = title.replace(/^\s*[•●*!]\s*/, '').replace(/ - \d+\+? (?:new items?|neue elemente?|neues element)\b/i, '')
    .replace(/^\s*\(\d+\+?\)/, '').replace(/((?:^|[^\p{L}])(?:inbox|posteingang|whatsapp|messenger|telegram|gmail|outlook))\s*\(\d+\+?\)/iu, '$1')
  return (guard.isMessenger(window) ? name.replace(/\s*\(\d+\+?\)(?!\.\w)/g, '') : name).trim()
}
const sameTitle = (a, b) => withoutNews(a) === withoutNews(b)

/**
 * `host`: the Windows helper. `screen`: createScreen(). `ui`: the bar on the screen.
 * `openUrl(url)`: opens a web page. `ownShortcuts()`: Bloub's own global shortcuts, which it must not press.
 */
function createControl({ host, screen, ui, openUrl, ownShortcuts = () => [], now = Date.now, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) }) {
  let owner = null

  /**
   * `mode`: 'ask' or 'allowed'. `steps`: how many steps this answer may take.
   * `vision`: the model can see pictures.
   */
  function turn({ signal, mode = 'ask', steps = 40, shellEnabled = false, vision = true }) {
    const rules = { shellEnabled }
    const me = {}
    let left = steps
    let allowed = mode === 'allowed'
    let denied = false
    let refusals = 0
    let working = false
    let closed = false
    let broken = false // a step of this round failed, so the ones after it do not fit any more
    let acted = false // something was done since the last round, so the screen needs a moment
    /**
     * What happened to the front window since the last look: null for nothing, otherwise an
     * object. `leaves`: this window should no longer be in front. `unsure`: nobody knows.
     */
    let since = null
    let next // the same for the step that runs right now, undefined for an ordinary one
    let opens = false // the file that was clicked last in the Explorer is a program
    let menu = null // a menu can be open in the Explorer: { window, element } it was opened on, empty when that is not sure any more
    let touched = null // what was clicked last in the Explorer
    let stands = 0 // the window that this step brought to the front
    let person = { at: -Infinity } // what they used last: { used, at, window, own }, or { at, answer: true } for a question
    let wantsLook = null
    let view = null
    const seen = new Map() // element number -> what it was when the model saw it

    const alive = () => { if (signal?.aborted || closed) throw no('stopped', '(stopped by the user)') }
    const pause = async (ms) => { await sleep(ms); alive() }
    /** Every request of a step. After Stop none goes out any more, also when it came during the one before. */
    const call = async (...request) => {
      alive()
      try { return await host.call(...request) } finally { alive() }
    }

    /* ------------------------------------------------------ the person */

    async function ask(question) {
      const awake = setInterval(() => { if (!closed) host.call('idle').catch(() => {}) }, AWAKE_MS)
      try {
        const reading = (question.text?.length ?? 0) + (question.items ?? []).reduce((sum, { name }) => sum + name.length, 0)
        // Without `hands` only a click answers.
        const enter = question.first || stands ? { window: stands, drafts: !!(question.first || person.own), hands: () => host.call('idle') } : {}
        if (person.answer) enter.rest = 0
        // They were busy in another window, and an Enter could still be meant for that one.
        else if (!question.first && !person.own && person.window !== stands && now() - person.at < BUSY_MS) enter.rest = BUSY_MS
        const answer = await ui.ask({ ...question, ...enter, signal, ms: ANSWER_MS + reading * READING_MS })
        alive()
        if (answer !== null) person = { at: now(), answer: true }
        return answer
      } finally { clearInterval(awake) }
    }

    /** Remembers where the person was when they used something, before Bloub goes on. */
    function notice({ used, rest, window, own }) {
      const at = now() - rest
      if (person.answer ? at > person.at + ANSWERED_MS : used !== person.used) person = { used, at, window, own }
    }

    /** Once per task, before the first step that touches anything. */
    async function permission(note) {
      if (denied) throw no('denied', 'The user said no to using the PC. Do not try again. Answer without it.')
      if (owner && owner !== me) throw no('busy', 'Another chat is using the PC right now. Tell the user to stop it first.')
      if (!allowed) {
        owner = me
        const answer = await ask({ first: true, title: 'Let Bloub use your PC?', detail: note, yes: 'Allow', no: 'No' })
        if (answer !== true) {
          denied = true
          throw no('denied', answer === null
            ? 'The user did not answer the question whether you may use the PC. Do not try again. Say that you need their OK.'
            : 'The user does not want you to use the PC now. Do not try again. Answer without it.')
        }
        allowed = true
      }
      if (!working) {
        owner = me
        working = true
        ui.begin()
      }
    }

    /** Before a step others notice or that can not be taken back. `files`: see `filesFor`. */
    async function approve(risk, { title, detail = '', text = '', cut = false, said = '', files = null }) {
      if (!risk && !said) return
      // `text` is what will really be sent. What the model says about it stands apart.
      const answer = await ask({
        title, detail, cut, said: said === detail ? '' : said, risky: guard.isRisky(risk), yes: 'Allow', no: 'No',
        ...(files ? { items: files.items.map(({ file, path, folder }) => ({ name: readable(file), path, folder })), more: files.count - files.items.length } : { text })
      })
      if (answer === true) {
        refusals = 0
        await calm(CALM_AFTER_YES_MS)
        return
      }
      refusals++
      if (refusals >= 3) denied = true
      throw no('denied', answer === null
        ? 'Not done: the user did not answer. Stop here and tell them what is waiting for their OK.'
        : 'Not done: the user said no to this step. Do not try it another way. Go on without it, or ask what they want instead.')
    }

    /** Waits until the hands of the person rest for `rest` ms. True when it took a while. */
    async function calm(rest) {
      const from = now()
      let told = false
      for (;;) {
        const hands = await call('idle')
        const { ms } = hands
        notice(hands)
        if (ms < 0 || ms >= rest) break
        if (now() - from > PATIENCE_MS) throw no('person', 'The user keeps using the mouse and the keyboard, so nothing was done. Stop here and offer to go on later.')
        if (!told && now() - from > 700) { told = true; ui.status('wait') }
        await pause(Math.min(400, Math.max(80, rest - ms)))
      }
      if (told) ui.status('work')
      return told
    }

    /** Two pairs of hands on one mouse do not work. The person goes first. */
    async function handsOff() {
      if (!(await calm(CALM_MS))) return
      // They may have scrolled, typed or closed something.
      if (view?.glance && difference(view.glance, await screen.glance(view.display)) > 0.01) {
        throw no('person', 'The user used the PC in between and the screen changed, so this step was not done. Look at the new screen.')
      }
    }

    /* --------------------------------------------------------- targets */

    const knownWindow = (text) => {
      const id = windowId(text)
      if (!view?.windows.some((window) => window.id === id)) throw no('gone', `There is no window ${quote(text)}. Use a name from the newest <screen>, e.g. "w3".`)
      return view.windows.find((window) => window.id === id)
    }

    function check(window) {
      const reason = guard.windowRule(window, rules)
      if (reason) throw no('rule', reason)
    }

    /** Where a step goes: from an element number or a place in the picture to real pixels. */
    async function aim({ element: id, x, y }) {
      if (!view) throw no('look', 'You have not looked at the screen yet. Call pc_look first.')
      if (id !== undefined) {
        const before = seen.get(id)
        if (!before) throw no('gone', `There is no element ${id} in the newest <screen>. Use a number from there.`)
        const at = await call('locate', { element: id, reveal: true })
        if (before.name && at.name !== before.name) throw no('gone', `Element ${id} is now ${quote(at.name)}, not ${quote(before.name)}, so nothing was done. Look at the new screen.`)
        if (at.enabled === false) throw no('disabled', `${quote(at.name || at.type)} is greyed out right now.`)
        check(at.window)
        return { id, x: at.x, y: at.y, window: at.window, element: at, name: at.name || before.help || at.help || at.type }
      }
      if (x === undefined || y === undefined) return null
      const { width, height } = view.size
      if (x < 0 || y < 0 || x >= width || y >= height) throw no('place', `${x},${y} is outside the picture, which is ${width}x${height}.`)
      const place = view.toScreen({ x, y })
      const look = async () => {
        const there = await call('at', place)
        check(there.window)
        if (!view.all.has(there.window.id)) throw no('covered', `A new window ${quote(there.window.title)} is there now, so nothing was done. Look at the new screen.`)
        return there
      }
      let there = await look()
      // Bloub itself lies on top, which the model does not see. What is below it only says who it is without that.
      if (there.own) { await front(there.window); there = await look() }
      if (there.own) { await ui.stepAside(); there = await look() }
      return { ...place, window: there.window, element: there.element, name: there.element?.name || there.element?.help || `${x},${y}` }
    }

    /** The window that text and keys without a target go to. */
    async function inFront() {
      if (!view) throw no('look', 'You have not looked at the screen yet. Call pc_look first.')
      if (since) {
        // A step of this round may have brought another one to the front.
        await settle()
        let { active } = await call('windows')
        // The Start menu takes a moment.
        for (let tries = 0; tries < 6 && active?.id === since.leaves; tries++) {
          await pause(200)
          ;({ active } = await call('windows'))
        }
        if (since.unsure || !active || active.id === since.leaves) throw no('front', 'It is not clear which window is in front now, so nothing was done. Look at the new screen first.')
        check(active)
        return active
      }
      if (!view.active) throw no('front', 'No window is in front. Look at the new screen first.')
      check(view.active)
      return view.active
    }

    /** After a question the person may have clicked something else. The answer was only for what it asked about. */
    async function stillThere(before) {
      const { element, window } = await call('focused')
      if (window?.id !== before.window.id || !sameTitle(window, before.window) ||
        element?.name !== before.element?.name || element?.type !== before.element?.type) {
        throw no('gone', 'Something else has the focus since the question, so nothing was done. Look at the new screen.')
      }
    }

    const LISTED = /^(?:listitem|dataitem|treeitem)$/

    /** Is this an entry of the menu that Bloub opened on a file? Not every menu says what it is. */
    const inMenu = ({ window, element }) => !!menu?.element && guard.isExplorer(window) &&
      (!element || /^(?:menuitem|menu|pane|window|element)$/.test(element.type) || (element.type === 'button' && guard.isMenu(window)))

    /**
     * The files that a step in the Explorer or on the desktop deletes or starts, as they are on the disk. null when
     * that is not clear: then the question shows what the screen says.
     * `alone`: the step takes only this one, also when others are selected. `drag`: it does so when this one is not selected.
     */
    async function filesFor(risk, { window, element }, { alone = false, drag = false } = {}) {
      if (!/^(?:delete|program|admin)$/.test(risk) || !guard.showsFiles(window) || element?.editable) return null
      const own = LISTED.test(element?.type ?? '')
      if (!own && risk === 'delete' && !guard.deletesSelected(element?.name || element?.help || '')) return null
      const inside = !own && inMenu({ window, element })
      if (!own && !inside && (alone || (menu && element?.type === 'menuitem'))) return null
      const file = own ? element : inside ? menu.element : touched
      // In the tree on the left there is only one. A button above the files does not say which side it means then.
      if (file?.type === 'treeitem') return own || inside ? { items: [{ name: file.name, file: file.name, path: '', folder: true }], count: 1 } : null
      if (drag && file.selected === undefined) return null
      if (!alone && !(drag && !file.selected)) {
        const selected = await call('files', { window: window.id })
        if (!selected.known || selected.count === 0) return null
        return (!own && !inside) || selected.items.some((item) => sameName(item.name, file.name)) ? selected : null
      }
      const one = await call('files', { window: window.id, name: file.name })
      return one.known && (!file.files?.length || file.files.includes(one.items[0].file)) ? one : null
    }

    /** The answer was for these files and no others. */
    async function sameFiles(files, ...which) {
      if (files && JSON.stringify(await filesFor(...which)) !== JSON.stringify(files)) {
        throw no('gone', 'Other files are selected since the question, so nothing was done. Look at the new screen.')
      }
    }

    async function front(window) {
      notice(await call('hands'))
      const { ok, window: there } = await call('activate', { window: window.id })
      stands = there
      if (!ok) throw no('front', `Windows did not let ${quote(window.title)} come to the front. Click on it, or ask the user to do that.`)
    }

    /** A step with the mouse. Bloub's own windows let it through, or step aside. */
    async function withMouse(target, step) {
      alive()
      await front(target.window)
      if (target.id !== undefined) {
        // Coming to the front can restore, move or scroll a window.
        const at = await call('locate', { element: target.id, reveal: true })
        if (at.x === undefined) return { invoked: (await call('invoke', { element: target.id })).ok }
        target.x = at.x
        target.y = at.y
        target.window = at.window
      }
      await ui.passThrough(true)
      try {
        return await step(target)
      } catch (error) {
        if (error.code !== 'own') throw error
        alive()
        await ui.stepAside()
        return await step(target)
      } finally { await ui.passThrough(false) }
    }

    const glide = 420

    /**
     * Brings the mouse there and looks once more: a list can scroll while the mouse is on its way.
     * `same(element)`: whether what is there now will do.
     */
    async function reach(target, same) {
      for (let tries = 0; tries < 3; tries++) {
        const { x, y } = target
        await call('move', { x, y, ms: glide })
        if (target.id === undefined) {
          const there = await call('at', { x, y })
          // With Bloub itself in between nobody knows. Then the click fails and is tried again.
          if (there.own || same(there.element)) return
          break
        }
        const at = await call('locate', { element: target.id, reveal: false })
        if (at.name !== target.element.name || at.x === undefined) break
        const { rect } = at
        if (!rect || (x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height)) return
        target.x = at.x
        target.y = at.y
      }
      throw no('gone', `${quote(target.name)} moved away in the last moment, so nothing was done. Look at the new screen.`)
    }

    async function clickOn(target, { button = 'left', count = 1, hold = [] } = {}) {
      const risk = riskOf(target, { button, count })
      const same = (element) => riskOf({ ...target, element, name: element?.name || element?.help || target.name }, { button, count }) === risk
      return withMouse(target, async (at) => {
        await reach(at, same)
        return call('click', { x: at.x, y: at.y, button, count, hold, ms: 0, window: at.window.id })
      })
    }

    const appOf = (window) => window?.title || window?.process || ''
    /** What a question shows about the element with the focus: the text in a field, or its name. */
    const textOf = (element) => (element?.editable ? element.value : element?.name) || ''
    const EVERYTHING = '\nand everything else that is selected'
    const RISKS = {
      send: 'Send this?', buy: 'Spend money?', delete: 'Delete this?', admin: 'Start this as administrator?', account: 'Go on?', agree: 'Agree to this?', program: 'Start this program?', call: 'Call somebody?', yes: 'Say yes here?', unsaved: 'Close without saving?'
    }
    /** The focus is on some button then, and its name would only confuse. */
    const textFor = (risk, element) => {
      if (!risk || risk === 'yes' || risk === 'unsaved') return ''
      if (/^(?:program|admin)$/.test(risk) && !element?.editable && element?.files?.length) return [...new Set(element.files.map(readable))].join('\n')
      const several = risk === 'delete' && LISTED.test(element?.type ?? '') && element.type !== 'treeitem' ? EVERYTHING : ''
      return element?.editable ? textOf(element) : textOf(element) && readable(textOf(element)) + several
    }
    /** "Delete these 3?" when it is clear which. */
    const titleFor = (risk, files) => (risk === 'delete' && files?.count > 1 ? `Delete these ${files.count}?` : RISKS[risk])

    /**
     * Before Enter: what it does right where the cursor is now. Text may have come in pieces or
     * from the clipboard, and a Tab may have gone to a button.
     */
    async function judgeEnter(window, keys = ['enter']) {
      const { element, window: there } = await call('focused')
      if (there) check(there)
      const place = { window: there ?? window, element }
      const rule = guard.enterRule({ ...place, shellEnabled })
      if (rule) throw no('rule', rule)
      return { ...place, risk: riskOfKeys(keys, place) }
    }

    /** An item of the Explorer that is a program: "Open" in its menu starts it. */
    function remember({ window, element }) {
      // Not every menu says what has the focus. The file is still the same then.
      if (!guard.isExplorer(window) || !element || /^(?:menuitem|menu|pane|window|element)$/.test(element.type)) return
      opens = element.type === 'listitem' && guard.isProgram(element, window)
      if (element.type !== 'button') touched = LISTED.test(element.type) ? element : null
    }
    /** All that is selected in the Explorer opens at once, so a program can be among it. */
    async function withSelected({ window, element }) {
      if (!guard.showsFiles(window) || element?.type !== 'listitem') return element
      const { items } = await call('files', { window: window.id })
      return items.some((item) => sameName(item.name, element.name)) ? { ...element, files: [...(element.files ?? []), ...items.map(({ file }) => file)] } : element
    }
    const ADMIN = /^(?:run as administrator|als administrator ausführen)$/i
    const OPENS = /^(?:open|öffnen|run|ausführen)$/i
    /** In Windows 11 this opens the menu of older versions. */
    const MORE = /^(?:show more options|weitere optionen anzeigen)$/i

    /** Something else was done in between, so the menu can be closed or another one. */
    const forgetMenu = () => { if (menu) menu = {} }

    /** The key that does the same as an entry in the menu of a file. */
    const keyInstead = (risk, name) => (risk === 'delete' && guard.deletesSelected(name) ? 'delete' : risk === 'program' && /^(?:open|öffnen)$/i.test(name) ? 'enter' : '')

    /**
     * After a yes to an entry in the menu of a file. The menu closes when the person goes to look at the
     * files in between. Then the key does what they allowed, and only for the same files: a folder in the
     * tree and what has no place on the disk can have a twin, so nothing happens there.
     * Returns true when that was necessary.
     */
    async function menuGone(error, { risk, name, files }) {
      const key = files?.items.every((item) => item.path) ? keyInstead(risk, name) : ''
      if (!key || !['gone', 'front', 'covered', 'disabled', 'place'].includes(error.code)) throw error
      const { window, element } = menu
      menu = null
      await front(window)
      const place = await call('focused')
      if (place.window?.id !== window.id || place.element?.type !== element.type || place.element.name !== element.name) {
        throw no('gone', 'The menu closed while the user looked at the files, so nothing was done. Open it again.')
      }
      await sameFiles(files, risk, place)
      await call('keys', { keys: [key], window: window.id })
      return true
    }

    /** 'admin', 'program', or '' when this does not start one. */
    const starting = (place) => (!starts(place) ? '' : ADMIN.test(place.element?.name ?? '') ? 'admin' : 'program')
    const starts = ({ window, element }) => opens && guard.isExplorer(window) &&
      (element?.type === 'menuitem' ? OPENS.test(element.name) || ADMIN.test(element.name) : menu && (!element || /^(?:menu|pane|window|element)$/.test(element.type)))

    function riskOf(target, { button = 'left', count = 1 }) {
      if (button !== 'left') return ''
      const element = { ...target.element, name: target.name }
      return starting({ window: target.window, element }) || guard.clickRisk({ element, window: target.window, count })
    }

    const riskOfKeys = (keys, place) => (/^(?:enter|space)$/.test(keys.join('+')) && starting(place)) || guard.keyRisk(keys, place)
    /** These press what has the focus, and after each press that can be something else. */
    const PRESSES = /^(?:(?:alt\+)?.|enter|space|(?:shift\+)?delete|ctrl\+(?:d|enter))$/

    /** Move the window that is in front, and leave it there. */
    const STAYS = /^(?:shift\+)?win\+(?:left|right|up|down)$/

    /* ---------------------------------------------------------- steps */

    const STEPS = {
      async pc_look(args) {
        const zoom = [args.x, args.y, args.width, args.height].every((value) => value !== undefined)
        if (zoom && !view) throw no('look', 'Look at the whole screen first, then zoom in.')
        wantsLook = {
          window: args.window ? knownWindow(args.window) : undefined,
          find: args.find?.trim() || '',
          region: zoom ? { x: args.x, y: args.y, width: args.width, height: args.height } : undefined
        }
        return 'Looked at the screen.'
      },

      async pc_click(args) {
        let target = await aim(args)
        if (!target) throw no('place', 'Say where: an element number, or x and y.')
        const count = args.count ?? 1
        const button = args.button ?? 'left'
        if (count > 1 && args.hold?.length && guard.showsFiles(target.window)) throw no('key', 'With a key held down a double click opens everything that is selected. Select the files first, then press Enter.')
        const risk = riskOf(target, { button, count })
        if (risk || args.confirm) {
          await front(target.window) // the person sees what it is about
          const alone = count > 1
          const files = await filesFor(risk, target, { alone })
          const inside = inMenu(target)
          const program = guard.showsFiles(target.window) && /^(?:program|admin)$/.test(risk)
          const selected = guard.showsFiles(target.window) && risk === 'delete' && guard.deletesSelected(target.name) && !(menu && target.element?.type === 'menuitem')
          const text = files ? '' : program ? textFor(risk, inside ? menu.element : target.element) : selected ? 'Everything that is selected' : ''
          await approve(risk, { title: program ? RISKS[risk] : `Click ${quote(readable(target.name))}?`, detail: `In ${appOf(inside ? menu.window : target.window)}`, text, files, said: args.confirm })
          try {
            await front(target.window) // the question took a while
            const again = await aim(args)
            if (again.window.id !== target.window.id || again.name !== target.name || again.element?.type !== target.element?.type || riskOf(again, { button, count }) !== risk) {
              throw no('gone', `Something else is at that place since the question (${quote(again.name)}), so nothing was done. Look at the new screen.`)
            }
            await sameFiles(files, risk, again, { alone })
            target = again
          } catch (error) {
            if (!inside) throw error
            if (await menuGone(error, { risk, name: target.name, files })) return `Did ${quote(target.name)} with the key for it, because the menu was closed.`
          }
        }
        remember(target)
        if (!(menu && MORE.test(target.name))) menu = null
        const how = await clickOn(target, { button, count, hold: args.hold })
        if (how?.invoked === false) throw no('place', `${quote(target.name)} is not visible, so it can not be clicked. Scroll to it first.`)
        if (button === 'right' && guard.isExplorer(target.window)) {
          const element = await withSelected(target)
          menu = { window: target.window, element }
          opens = element?.type === 'listitem' && guard.isProgram(element, target.window)
        }
        return `${button === 'right' ? 'Right-clicked' : count === 2 ? 'Double-clicked' : 'Clicked'} ${quote(target.name)} in ${quote(appOf(target.window))}.`
      },

      async pc_type(args) {
        let window
        const target = await aim(args)
        if (target) {
          if (target.element?.password) throw no('rule', guard.textRule('', { element: target.element }))
          await clickOn(target)
          await pause(90)
          window = target.window
        } else {
          window = await inFront()
          await front(window)
        }
        const { element, window: there } = await call('focused')
        if (there) { check(there); window = there }
        const rule = guard.textRule(args.text, { window, element, shellEnabled })
        if (rule) throw no('rule', rule)
        if (element && NOT_A_FIELD.has(element.type) && !element.editable) {
          throw no('field', `The cursor is on the ${element.type} ${quote(element.name)}, not in a text field, so nothing was typed. Click the field first.`)
        }
        const sends = guard.sendsOnEnter({ window, element })
        let asked = ''
        if (args.confirm || (args.enter && sends)) {
          asked = args.enter && sends ? 'send' : ''
          const already = args.clear ? '' : element?.value ?? ''
          await approve(asked, { title: args.enter ? 'Send this?' : 'Type this?', detail: `In ${appOf(window)}`, text: already + args.text, cut: !args.clear && !!element?.cut, said: args.confirm })
          await front(window)
          await stillThere({ window, element })
        }
        if (args.clear) await call('clear', { window: window.id })
        // In a chat Enter would send the first line on its own.
        const soft = sends && args.text.includes('\n')
        const jumps = args.text.match(/[\t\n]/g)?.length ?? 0
        await call('type', { text: args.text, window: window.id, soft }, { timeout: 12000 + (args.text.length / TYPES_PER_SECOND) * 1000 + jumps * JUMP_MS })
        if (args.enter) {
          await pause(120) // browsers say a moment later what is in a field
          const now = await judgeEnter(window)
          if (now.risk && now.risk !== asked) {
            await approve(now.risk, { title: RISKS[now.risk], detail: `In ${appOf(now.window)}`, text: textFor(now.risk, now.element), cut: now.element?.cut })
            await front(window)
            await stillThere(now)
          }
          await call('keys', { keys: ['enter'], window: window.id })
        }
        return `Typed ${args.text.length} characters${element?.name ? ` into ${quote(element.name)}` : ''} in ${quote(appOf(window))}${args.enter ? ' and pressed Enter' : ''}.`
      },

      async pc_key(args) {
        const keys = guard.parseKeys(args.keys)
        if (keys.length === 0) throw no('key', 'Say which key.')
        const rule = guard.keyRule(keys, rules)
        if (rule) throw no('rule', rule)
        if (ownShortcuts().some((combo) => combo && guard.parseKeys(combo).join() === keys.join())) throw no('rule', 'This is a shortcut of Bloub itself.')
        const everywhere = keys.includes('win') || /^(?:volume|media|play)/.test(keys[0])
        const window = everywhere ? null : await inFront()
        if (window) await front(window)
        const focused = await call('focused')
        const place = { window: focused.window ?? window ?? view?.active, element: focused.element }
        if (/^(?:enter|shift\+f10|apps|menu|contextmenu)$/.test(keys.join('+'))) place.element = await withSelected(place)
        if (window && focused.window) check(focused.window)
        const combo = keys.join('+')
        const judge = (place) => {
          const forbidden = window && (guard.keyFieldRule(keys, { ...place, shellEnabled }) || (keys.includes('enter') && guard.enterRule({ ...place, shellEnabled })))
          if (forbidden) throw no('rule', forbidden)
          if (menu && /^(?:alt\+)?.$/.test(combo) && guard.isExplorer(place.window) && !place.element?.editable) {
            throw no('rule', 'In the menu of a file a letter can start or delete it. Click the entry you want, or go there with the arrow keys and press Enter.')
          }
          return riskOfKeys(keys, place)
        }
        const risk = judge(place)
        const repeat = args.repeat ?? 1
        if (risk && repeat > 1) throw no('repeat', 'The user is asked before this key, so it is pressed once at a time. To delete several things, select all of them first and press it once.')
        if (risk || args.confirm) {
          const files = await filesFor(risk, place)
          const text = textFor(risk, place.element)
          const hint = risk === 'send' && !text ? '. Its text can not be read, look at it there' : ''
          await approve(risk, { title: titleFor(risk, files) || `Press ${args.keys}?`, detail: `In ${appOf(place.window)}${hint}`, text, files, cut: !files && !!text && place.element?.cut, said: args.confirm })
          const inside = inMenu(place)
          try {
            if (window) {
              await front(window)
              await stillThere(place)
            }
            await sameFiles(files, risk, place)
          } catch (error) {
            if (!inside) throw error
            if (await menuGone(error, { risk, name: place.element?.name, files })) return `Pressed ${keys.join('+')}. The menu was closed, so it was done with the key for it.`
          }
        }
        if (focused.window) remember(place) // the menu of a file opens with a key too
        const press = async () => {
          const once = PRESSES.test(combo) && !(place.element?.editable && combo !== 'enter')
          for (let i = 0; i < (once ? repeat : 1); i++) {
            if (i > 0) {
              const { element, window: there } = await call('focused')
              if (judge({ window: there ?? place.window, element })) throw no('repeat', `Stopped after ${i} of ${repeat} presses, because the next one needs the OK of the user. Look at the new screen.`)
            }
            await call('keys', { keys, repeat: once ? 1 : repeat, ...(window ? { window: window.id } : {}) })
          }
        }
        // These bring something else to the front, sooner or later.
        if ((keys.includes('win') && !STAYS.test(combo)) || (keys.includes('alt') && keys.includes('tab'))) next = { leaves: (await call('windows')).active?.id }
        // Esc is also the key that stops Bloub.
        if (keys.length === 1 && keys[0] === 'esc') await ui.withoutEsc(press)
        else await press()
        if (everywhere && !keys.includes('win')) next = since // the sound does not change the window
        if (/^(?:shift\+f10|apps|menu|contextmenu)$/.test(combo)) menu = guard.isExplorer(place.window) ? place : null
        else if (/^(?:enter|esc)$/.test(combo)) menu = null
        else if (!/^(?:up|down|left|right|home|end)$/.test(combo)) forgetMenu()
        return `Pressed ${keys.join('+')}${args.repeat > 1 ? ` ${args.repeat} times` : ''}.`
      },

      async pc_scroll(args) {
        const amount = args.amount ?? 5
        let target = await aim(args)
        if (!target) {
          const window = await inFront()
          target = { x: Math.round(window.rect.x + window.rect.width / 2), y: Math.round(window.rect.y + window.rect.height / 2), window }
        }
        const dx = args.direction === 'right' ? amount : args.direction === 'left' ? -amount : 0
        const dy = args.direction === 'down' ? amount : args.direction === 'up' ? -amount : 0
        await withMouse(target, ({ x, y, window }) => call('wheel', { x, y, dx, dy, ms: glide, window: window.id }))
        return `Scrolled ${args.direction}.`
      },

      async pc_drag(args) {
        const both = async () => ({ from: await aim({ x: args.x, y: args.y }), to: await aim({ x: args.to_x, y: args.to_y }) })
        let { from, to } = await both()
        const risk = /^(?:recycle bin|papierkorb)$/i.test(to.name) ? 'delete' : ''
        if (risk || args.confirm) {
          await front(from.window)
          const files = await filesFor(risk, from, { drag: true })
          const title = files?.count > 1 ? titleFor(risk, files) : `${risk ? 'Delete' : 'Move'} ${quote(readable(from.name))}?`
          const text = !files && guard.showsFiles(from.window) && from.element?.type === 'listitem' && from.element.selected !== false ? readable(from.name) + EVERYTHING : ''
          await approve(risk, { title, detail: risk ? `To ${quote(to.name)}` : `To ${appOf(to.window)}`, text, files, said: args.confirm })
          await front(from.window)
          const again = await both()
          if (again.from.name !== from.name || again.to.name !== to.name || again.to.window.id !== to.window.id) throw no('gone', 'Something else is at that place since the question, so nothing was done. Look at the new screen.')
          await sameFiles(files, risk, again.from, { drag: true })
          ;({ from, to } = again)
        }
        const same = (element) => (element?.name ?? '') === (from.element?.name ?? '')
        await withMouse(from, async (at) => {
          await reach(at, same)
          return call('drag', { x: at.x, y: at.y, toX: to.x, toY: to.y, ms: glide, window: at.window.id })
        })
        touched = menu = null // a drag selects too
        return `Dragged from ${args.x},${args.y} to ${args.to_x},${args.to_y}.`
      },

      async pc_open(args) {
        const before = await call('windows')
        let opened
        if (args.url) {
          const url = args.url.trim()
          if (!/^(?:https?:\/\/[^\s]+|ms-settings:[\w-]*)$/i.test(url)) throw no('url', 'Only web addresses with http:// or https:// and pages of the Windows settings (ms-settings:...) can be opened.')
          alive()
          await openUrl(url)
          opened = url
        } else if (args.app) {
          const app = await findApp(args.app)
          await call('start', { app: app.id })
          opened = app.name
        } else throw no('app', 'Say which app, or which web page.')
        const from = now()
        const was = new Set(before.all)
        // An app that is in front already may do nothing at all, and a page can have the title of the one before it.
        const title = before.active?.title.toLowerCase() ?? ''
        const there = !args.url && (title === opened.toLowerCase() || [' - ', ' – ', ' — '].some((line) => title.endsWith(line + opened.toLowerCase())))
        for (;;) {
          await pause(300)
          const { active, all } = await call('windows')
          const same = active && active.id === before.active?.id
          // A page in a new tab changes the title of the browser.
          const came = active && (!same || !was.has(active.id) || (args.url && !sameTitle(active, before.active)))
          if (came) return `Opened ${quote(opened)}. ${windowName(active.id)} ${quote(active.title)} is in front.`
          if (now() - from <= (args.url ? 4000 : same && there ? 3000 : 9000)) continue
          // Something may still come, so the next step without a target has to look first.
          next = { unsure: true }
          if (same && there) return `${quote(active.title)} was in front already and still is.`
          return `Opened ${quote(opened)}. No other window has come to the front yet. It may need a moment, or it was in front already.`
        }
      },

      async pc_window(args) {
        const window = knownWindow(args.window)
        check(window)
        if (args.confirm) {
          await front(window) // the person sees which one
          await approve('', { title: `${args.action} ${quote(window.title)}?`, detail: '', said: args.confirm })
        }
        if (args.action === 'front') {
          await front(window)
        } else if (args.action.endsWith('half')) {
          const area = screen.workArea(view.display)
          const width = Math.round(area.width / 2)
          await call('arrange', { window: window.id, action: 'place', x: area.x + (args.action === 'right half' ? area.width - width : 0), y: area.y, width, height: area.height })
          await front(window)
        } else {
          await call('arrange', { window: window.id, action: args.action })
        }
        return `${quote(window.title)}: ${args.action}.`
      },

      async pc_wait(args) {
        const until = now() + args.seconds * 1000
        const words = args.text?.trim()
        while (now() < until) {
          await pause(Math.min(words ? 600 : 500, Math.max(50, until - now())))
          if (!words) continue
          const { active } = await call('windows')
          if (!active || guard.isSecret(active)) continue
          const found = await call('read', { window: active.id, max: 3, find: words }).catch(() => null)
          if (found?.elements.length > 0) return `${quote(words)} is there now.`
        }
        return words ? `Waited ${args.seconds} seconds, but ${quote(words)} did not appear.` : `Waited ${args.seconds} seconds.`
      }
    }

    async function findApp(name) {
      const plain = (text) => text.toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
      const wanted = plain(name)
      const score = (app) => {
        const have = plain(app.name)
        if (have === wanted) return 100
        if (have.startsWith(`${wanted} `) || wanted.startsWith(`${have} `)) return 80 - Math.abs(have.length - wanted.length) / 10
        const parts = wanted.split(' ')
        const hits = parts.filter((part) => have.split(' ').some((word) => word.startsWith(part))).length
        return hits === parts.length ? 60 - have.length / 10 : (hits / parts.length) * 30
      }
      const best = ({ apps }) => apps.map((app) => ({ app, points: score(app) })).filter(({ app }) => !/^(?:https?|file):/i.test(app.id)).sort((a, b) => b.points - a.points)
      let list = best(await call('apps', {}, { timeout: 20000 }))
      // Maybe it was installed a moment ago.
      if (!(list[0]?.points >= 40)) list = best(await call('apps', { refresh: true }, { timeout: 20000 }))
      if (!(list[0]?.points >= 40)) {
        const near = list.filter(({ points }) => points > 0).slice(0, 6).map(({ app }) => quote(app.name)).join(', ')
        throw no('app', `There is no app ${quote(name)} in the Start menu.${near ? ` Similar: ${near}.` : ''}`)
      }
      return list[0].app
    }

    /* ----------------------------------------------------------- looking */

    /** Waits until the screen is calm, at most a moment. */
    async function settle() {
      if (!view?.display) return
      const until = now() + SETTLE_MS
      await pause(140)
      let last = await screen.glance(view.display)
      while (now() < until) {
        await pause(130)
        const next = await screen.glance(view.display)
        if (difference(last, next) < 0.004) return
        last = next
      }
    }

    async function readWindow(window, find) {
      if (!window || window.minimized) return null
      const options = { window: window.id, max: MAX_ELEMENTS, find }
      let read = await call('read', options)
      // Browsers only start to describe a page once somebody asks.
      if (!find && /^Chrome_WidgetWin/.test(window.className) && read.elements.length < 25 && read.elements.every((element) => element.type !== 'document')) {
        await pause(450)
        read = await call('read', options)
      }
      return read
    }

    const fingerprint = (read) => (read ? read.elements.map((e) => `${e.id}${e.name}${e.value ?? ''}${(e.flags ?? []).join()}${e.rect.x},${e.rect.y}`).join('|') : '')

    async function look({ window, find = '', region } = {}) {
      const notes = []
      const { windows, active, all, mouse } = await call('windows')
      if (active && !windows.some((entry) => entry.id === active.id)) windows.push(active) // a dialog
      // A part of the picture is a part of the last one, whichever window that showed.
      const zoom = region && !window ? view : null
      const wanted = window ?? zoom?.active
      const subject = wanted ? windows.find((entry) => entry.id === wanted.id) ?? active : active
      const display = zoom?.display ?? screen.displayFor(subject?.rect)
      const area = screen.physical(display)
      const visible = (entry) => !entry.minimized && entry.rect.x < area.x + area.width && entry.rect.x + entry.rect.width > area.x && entry.rect.y < area.y + area.height && entry.rect.y + entry.rect.height > area.y
      const secret = [...windows, ...(active ? [active] : [])].find((entry) => guard.isSecret(entry) && visible(entry))
      if (secret) notes.push(`There is no picture, because ${quote(secret.title)} is open and holds passwords or security settings.`)

      let read = null
      if (subject && !guard.isSecret(subject)) {
        try { read = await readWindow(subject, find) } catch (error) {
          alive()
          if (error.code === 'start' || error.code === 'closed') throw error
          notes.push(`The elements of this window could not be read: ${plain(error.message)}`)
        }
        if (subject.minimized) notes.push(`${quote(subject.title)} is minimized. Bring it to the front to read it.`)
      }
      alive()
      const [shot, glance] = await ui.hidden(async () => [await screen.picture(display, region), await screen.glance(display)])
      alive()
      if (!shot.image && !secret) notes.push('Windows gave no picture of the screen. Go by the elements.')
      if (region && shot.image) notes.push('The picture shows the part you asked for, larger. Positions still count in the whole picture.')

      const previous = view
      const print = fingerprint(read)
      view = {
        display, glance, print, find,
        size: shot.size, toScreen: shot.toScreen,
        active: subject,
        windows, all: new Set([...all, ...windows.map((entry) => entry.id), ...(read?.popups ?? []).map((entry) => entry.id)])
      }
      since = null
      for (const element of read?.elements ?? []) if (element.id) seen.set(element.id, element)
      const text = describe({ active: subject ?? active, windows, read, find, picture: shot.size, mouse: shot.toPicture(mouse), toPicture: shot.toPicture, vision: vision && !secret, notes })
      const same = previous && !find && !previous.find && previous.active?.id === view.active?.id && previous.print === print && difference(previous.glance, glance) < 0.0005
      return { text, picture: vision && !secret ? shot.image : null, same }
    }

    /* --------------------------------------------------------- the loop */

    /** One tool call. Never throws. */
    async function run(name, args = {}) {
      const step = STEPS[name]
      const quiet = name === 'pc_look' || name === 'pc_wait'
      try {
        alive()
        if (broken) throw no('skipped', 'Not done, because a step before it in the same round failed.')
        if (left <= 0) throw no('limit', `Not done: ${steps} steps are the limit for one answer. ${TELL_THE_REST}`)
        left--
        stands = 0
        if (!quiet) {
          await permission(args.note)
          ui.status('work', args.note)
          await handsOff()
          if (!/^pc_(?:click|key|drag)$/.test(name)) forgetMenu()
        }
        const said = await step(args)
        alive()
        if (!quiet) { acted = true; since = next === undefined ? {} : next }
        wantsLook ??= {}
        return { ok: true, content: said }
      } catch (error) {
        broken = true
        if (!quiet) { acted = true; since ??= {} }
        if (signal?.aborted || closed) return { ok: false, content: '(stopped by the user)', isError: true }
        // Nothing to see after a "no" or a missing helper.
        if (!['denied', 'busy', 'limit', 'skipped', 'start', 'look'].includes(error.code)) wantsLook ??= {}
        if (!(error instanceof HostError)) console.error('[computer]', error)
        return { ok: false, content: plain(error.message), isError: true }
      } finally { next = undefined }
    }

    /** A call that made no sense takes a step too, or a confused model would go on for ever. */
    function miss() {
      left--
      broken = true
    }

    /** After a round of tool calls: the screen as it is now, or null when nothing asked for it. */
    async function afterRound() {
      const options = wantsLook
      const failed = broken
      const moved = acted
      broken = acted = false
      wantsLook = null
      if (!options || signal?.aborted || closed) return null
      // The tools are gone in the next request, so this is where the model hears why.
      const last = left <= 0 ? `That was the last of the ${steps} steps for one answer. ${TELL_THE_REST}\n` : ''
      try {
        const plainLook = Object.keys(options).length === 0
        if (plainLook || moved) await settle()
        const { text, picture, same } = await look(options)
        const hint = plainLook && same && !failed ? 'Nothing on the screen changed.\n' : ''
        return { text: last + hint + text, picture }
      } catch (error) {
        if (!(error instanceof HostError)) console.error('[computer]', error)
        return signal?.aborted || closed ? null : { text: `${last}The screen could not be read: ${plain(error.message)}`, picture: null }
      }
    }

    /** Always call this at the end, also after an error or Stop. */
    function end() {
      if (closed) return
      closed = true
      if (owner !== me) return
      owner = null
      // Breaks off what the helper is doing and lets go of every key.
      if (signal?.aborted) void host.call('stop').catch(() => {})
      ui.end()
    }

    const onAbort = () => end()
    if (signal) {
      if (signal.aborted) closed = true
      else signal.addEventListener('abort', onAbort, { once: true })
    }

    return { run, miss, afterRound, end, get usable() { return left > 0 && !denied && !closed } }
  }

  return { turn }
}

module.exports = { createControl }
