import { initLiveVoice } from './live-voice'
/**
 * The dock under Bloub, in the same window. On top is one bar that never moves:
 * write, talk, stop and record all happen in it. Notes and the answer appear
 * below. While the mouse is away the dock shrinks to a small grip.
 */
import { getBridge, createSvgIcon, type ChatEvent, type AttachChip, type Grant } from './shared'
import { createMarkdownStream } from './markdown-lite'
import { friendlyError } from './chat-format'
import { faded, leave } from './ui/motion'
import { iconStack, uiIcon } from './ui/icons'

export type ChatReaction = 'aha' | 'ohno' | 'laugh' | 'celebrate'

/** Abstand der Schimmer-Schritte: rund 30 pro Sekunde sehen genauso fluessig aus. */
const GLIMMER_STEP_MS = 33

export interface MountChatCallbacks {
  onThinkingStart?: () => void
  onStreamingStart?: () => void
  onTurnEnd?: (success: boolean) => void
  /** Reaction read from the answer text: got it, went wrong, a joke, or something to celebrate. */
  onReact?: (kind: ChatReaction) => void
  /** The microphone went on or off, for Bloub's face. */
  onListeningChange?: (active: boolean) => void
}

export function mountChat(root: HTMLElement, callbacks?: MountChatCallbacks): void {
  const bridge = getBridge()

  root.innerHTML = `
    <div id="pet-bar">
      <div id="input-row" class="bar-row reveal">
        <textarea id="chat-input" rows="1" placeholder="Message Bloub…" aria-label="Message Bloub" spellcheck="false"></textarea>
        <button id="pet-open-chat" type="button" class="bar-btn" title="Open chat window" aria-label="Open chat window"></button>
        <button id="send" type="button" class="bar-btn"></button>
      </div>
      <div id="mic-row" class="bar-row reveal hidden">
        <span id="mic-meter" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span>
        <span id="mic-status" class="bar-status" role="status"></span>
        <button id="mic-cancel" type="button" class="bar-btn" title="Discard (Esc)" aria-label="Discard recording"></button>
      </div>
    </div>
    <div id="chip-row"></div>
    <div id="note-row"></div>
    <div id="reply" class="hidden">
      <button id="reply-audio" aria-label="Read answer aloud" title="Read answer aloud">
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">
          <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon>
          <path d="M15.5 8.5a5 5 0 0 1 0 7"></path>
          <path d="M18.5 5.5a9 9 0 0 1 0 13"></path>
        </svg>
      </button>
      <button id="reply-close" aria-label="Hide answer" title="Hide answer"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg></button>
      <div id="reply-scroll"><div id="reply-body"></div></div>
    </div>
  `

  const chipRow = root.querySelector('#chip-row') as HTMLElement
  const noteRow = root.querySelector('#note-row') as HTMLElement
  const reply = root.querySelector('#reply') as HTMLElement
  const replyAudio = root.querySelector('#reply-audio') as HTMLButtonElement
  const replyClose = root.querySelector('#reply-close') as HTMLButtonElement | null
  const replyScroll = root.querySelector('#reply-scroll') as HTMLElement
  const replyBody = root.querySelector('#reply-body') as HTMLElement
  const inputRow = root.querySelector('#input-row') as HTMLElement
  const input = root.querySelector('#chat-input') as HTMLTextAreaElement
  const sendBtn = root.querySelector('#send') as HTMLButtonElement
  const micRow = root.querySelector('#mic-row') as HTMLElement
  const micMeter = root.querySelector('#mic-meter') as HTMLElement
  const micStatus = root.querySelector('#mic-status') as HTMLElement
  const bar = root.querySelector('#pet-bar') as HTMLElement
  const openChatBtn = root.querySelector('#pet-open-chat') as HTMLButtonElement
  openChatBtn.append(uiIcon('open', 18))
  const micCancel = root.querySelector('#mic-cancel') as HTMLButtonElement
  micCancel.append(uiIcon('close', 18))
  const dockContent = document.createElement('div')
  dockContent.className = 'pet-dock-content'
  dockContent.append(...Array.from(root.children))
  const mini = document.createElement('button')
  mini.className = 'pet-dock-mini'
  mini.setAttribute('aria-label', 'Open Bloub controls')
  mini.tabIndex = -1
  root.append(dockContent, mini)
  root.classList.remove('hidden')
  replyAudio.disabled = true

  /* ------------------------------------------------------------- the bar */

  type Row = 'input' | 'mic' | 'voice'
  let row: Row = 'input'
  /** Someone was typing when another row took over. */
  let wasTyping = false
  /** Only one row shows at a time, the bar around it stays where it is. */
  function showRow(next: Row) {
    if (row === 'input' && next !== 'input') wasTyping = document.activeElement === input
    row = next
    inputRow.classList.toggle('hidden', next !== 'input')
    micRow.classList.toggle('hidden', next !== 'mic')
    liveVoice.panel.classList.toggle('hidden', next !== 'voice')
    if (next !== 'input') compact(false)
    else if (wasTyping) { wasTyping = false; input.focus() }
  }

  type Action = 'voice' | 'send' | 'stop'
  const ACTION_LABELS: Record<Action, string> = { voice: 'Talk to Bloub', send: 'Send (Enter)', stop: 'Stop (Esc)' }
  const actionIcon = iconStack(['voice', 'send', 'stop'], 18)
  sendBtn.append(actionIcon.el)
  let action: Action | '' = ''
  /** Stop turns into Talk by itself. A click that comes right after was meant for Stop. */
  let guardedUntil = 0
  /** The right button does what fits: talk while the field is empty, send, or stop. */
  function refreshAction() {
    const filled = !!input.value.trim() || fileChips.length > 0
    const next: Action = streaming ? 'stop' : filled ? 'send' : 'voice'
    inputRow.classList.toggle('filled', filled)
    if (next === action) return
    if (action && next === 'voice') guardedUntil = performance.now() + 450
    action = next
    sendBtn.dataset.action = next
    sendBtn.title = ACTION_LABELS[next]
    sendBtn.setAttribute('aria-label', ACTION_LABELS[next])
    actionIcon.show(next)
  }
  function setStreaming(on: boolean) {
    streaming = on
    if (on) compact(false)
    refreshAction()
  }

  // A click anywhere on the bar starts typing, not only on the text itself.
  bar.addEventListener('mousedown', (e) => {
    if (row !== 'input' || (e.target as Element).closest('button, textarea')) return
    e.preventDefault()
    input.focus()
  })
  // Without the focus the field shrinks, and the button would slide out from under the mouse.
  openChatBtn.addEventListener('mousedown', (e) => e.preventDefault())
  openChatBtn.addEventListener('click', () => { void bridge.openChatWindow?.() })

  /* ------------------------------------------------- shrink to the grip */

  let lastTyping = -Infinity
  /** An answer stays at least this long, so it can be read with the mouse elsewhere. */
  let readUntil = 0
  let away = false
  /** The introduction tells people to write here, so the bar has to be there. */
  let introducing = false
  let awayTimer: ReturnType<typeof setTimeout> | undefined

  const isSmall = () => root.classList.contains('pet-compact')
  function compact(next: boolean) {
    clearTimeout(awayTimer)
    // Opened by an answer while the mouse is elsewhere: shrink again afterwards.
    awayTimer = !next && away ? setTimeout(rest, 650) : undefined
    root.classList.toggle('pet-compact', next)
    dockContent.inert = next
    mini.tabIndex = next ? 0 : -1
    if (next) input.blur()
  }
  function moveAway() {
    away = true
    if (!isSmall()) awayTimer = setTimeout(rest, 650)
  }
  /** The mouse is away: shrink as soon as nothing here is in use any more. */
  function rest() {
    const now = performance.now()
    const writing = document.activeElement === input && document.hasFocus() && (!!input.value.trim() || now - lastTyping < 8000)
    if (streaming || introducing || row !== 'input' || writing || now < readUntil) awayTimer = setTimeout(rest, 1000)
    else compact(true)
  }
  function proximity(x: number, y: number) {
    const r = root.getBoundingClientRect()
    const distance = Math.hypot(Math.max(0, Math.abs(x - (r.left + r.width / 2)) - 160), Math.max(0, Math.abs(y - r.top) - 100))
    if (distance < 55 && (away || isSmall())) {
      away = false
      compact(false)
    } else if (distance > 130 && !away) moveAway()
  }
  bridge.onGlobalCursor?.((p) => proximity(p.x, p.y))
  bridge.onOnboardingPlace?.((place) => {
    introducing = place === 'desk'
    if (introducing) compact(false)
    // On the card an old answer would cover the page.
    if (place === 'card' && !streaming && !reply.classList.contains('hidden')) closeReply()
  })
  window.addEventListener('pointermove', (e) => proximity(e.clientX, e.clientY))
  // Without the global cursor the window itself is all we know: whoever leaves it is away.
  let globalCursor = true
  document.documentElement.addEventListener('mouseleave', () => { if (!globalCursor && !away) moveAway() })
  // `mousedown`, because the grip gives way to the bar before a click is complete.
  for (const event of ['mousedown', 'click']) mini.addEventListener(event, (e) => { e.preventDefault(); compact(false); input.focus() })
  for (const event of ['input', 'focus']) input.addEventListener(event, () => { lastTyping = performance.now() })

  interface FileChip extends AttachChip {
    id: string
  }

  let fileChips: FileChip[] = []
  let grants: Grant[] = []
  let streaming = false
  /** The chat of the running turn, so that Stop ends this one and no other. */
  let turnChatId = ''
  let stopTimer: ReturnType<typeof setTimeout> | undefined
  /** The own message is on its way, the main process has not confirmed it yet. */
  let sending = false
  /** The person closed the answer while it was still being written. It stays closed. */
  let dismissed = false
  let buffer = ''
  let rafPending = false
  let userScrolledUp = false
  /** Where the answer was scrolled to last, by hand or by itself. */
  let lastTop = 0
  let voiceEnabled = false

  /* ---------------------------------------------------- antwort ausfaden */

  let fade = 0
  /** Fade the answer out and empty it. Whatever shows it again in between cancels that. */
  function fadeOutReply(done: () => void) {
    if (reply.classList.contains('hidden')) return done()
    const mine = ++fade
    reply.classList.add('fade-out')
    void faded(reply).then(() => {
      if (mine !== fade) return
      replyBody.replaceChildren()
      reply.classList.remove('fade-out')
      done()
    })
  }
  function showReply() {
    fade++
    reply.classList.remove('hidden', 'fade-out')
  }

  /* -------------------------------------------------------------- chips */

  function chipOf(icon: string, label: string): HTMLElement {
    const chip = document.createElement('span')
    chip.className = 'chip'
    const name = document.createElement('span')
    name.className = 'chip-name'
    name.textContent = label
    chip.append(createSvgIcon(icon, 13), name)
    return chip
  }

  function chipButton(icon: string, title: string, on: boolean, click: () => void): HTMLElement {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = `chip-btn${on ? ' on' : ''}`
    button.title = title
    button.setAttribute('aria-label', title)
    button.append(createSvgIcon(icon, 12))
    button.addEventListener('click', click)
    return button
  }

  function renderChips() {
    const nodes: HTMLElement[] = []
    for (const chip of fileChips) {
      const label = chip.note ? `${chip.name}: ${chip.note}` : chip.name
      const c = chipOf(iconNameFor(chip), label)
      c.title = label
      c.dataset.key = chip.id
      c.append(chipButton('close', `Remove ${chip.name}`, false, () => {
        fileChips = fileChips.filter((x) => x.id !== chip.id)
        renderChips()
      }))
      nodes.push(c)
    }
    // The full drive is switched in the settings, so it is no chip.
    const folders = grants.filter((g) => !g.isRoot)
    const useGrants = (fresh?: Grant[]) => {
      grants = fresh ?? grants
      renderChips()
    }
    if (folders.length > 2) {
      const c = chipOf('folder', `${folders.length} folders`)
      c.title = c.dataset.key = folders.map((g) => g.path).join('\n')
      nodes.push(c)
    } else {
      for (const g of folders) {
        const c = chipOf('folder', g.path.split(/[\\/]/).filter(Boolean).pop() ?? g.path)
        c.title = c.dataset.key = g.path
        c.append(
          chipButton('shield', g.allowSecrets ? 'Secret files are allowed. Click to stop that' : 'Allow secret files in this folder', !!g.allowSecrets, () => void bridge.setGrantSecrets?.(g.path, !g.allowSecrets)?.then(useGrants)),
          chipButton('close', 'Remove access to this folder', false, () => void bridge.removeGrant?.(g.path)?.then(useGrants))
        )
        nodes.push(c)
      }
    }
    // Only what is new comes in with a move. The others stay, or go on where their move is.
    const known = new Map(Array.from(chipRow.children, (chip) => {
      const move = chip.getAnimations().find((animation) => animation instanceof CSSAnimation)
      const at = move && Number(move.currentTime ?? 0) - (move.effect?.getTiming().delay ?? 0)
      return [(chip as HTMLElement).dataset.key, at] as const
    }))
    for (const chip of nodes) {
      if (!known.has(chip.dataset.key)) continue
      const at = known.get(chip.dataset.key)
      if (at === undefined) chip.style.animation = 'none'
      else chip.style.animationDelay = `${-at}ms`
    }
    chipRow.replaceChildren(...nodes)
    refreshAction()
  }

  function iconNameFor(chip: AttachChip): string {
    switch (chip.kind) {
      case 'image':
        return 'image'
      case 'folder':
      case 'grant':
        return 'folder'
      case 'pdf':
        return 'pdf'
      case 'text':
        return 'text'
      default:
        return 'clip'
    }
  }

  /* ---------------------------------------------------------- antworten */

  /**
   * Der Schimmer animiert background-position hinter dem Text, und das malt bei
   * jedem Schritt neu. Frei laufend tut er das mit jedem Monitor-Bild und kostete
   * mehr als der ganze Bloub. Deshalb steht die CSS-Animation und wird von hier
   * aus weitergeschoben.
   */
  let glimmerTimer: ReturnType<typeof setInterval> | undefined
  const glimmerSweeps = () =>
    replyBody.getAnimations().filter((a) => a instanceof CSSAnimation && a.animationName === 'glimmer')

  function stepGlimmer() {
    const hidden = document.body.classList.contains('pet-hidden')
    for (const sweep of glimmerSweeps()) {
      if (hidden && sweep.playState === 'paused') continue
      sweep.pause()
      sweep.currentTime = performance.now()
    }
  }

  function setGlimmer(on: boolean) {
    replyBody.classList.toggle('glimmer', on)
    clearInterval(glimmerTimer)
    if (!on) {
      // Angehaltene CSS-Animationen raeumt Chromium nicht immer selbst weg.
      for (const sweep of glimmerSweeps()) sweep.cancel()
      return
    }
    stepGlimmer()
    glimmerTimer = setInterval(stepGlimmer, GLIMMER_STEP_MS)
  }

  function setStatusLine(text: string) {
    replyBody.replaceChildren()
    const line = document.createElement('div')
    line.className = 'status-line'
    line.textContent = text
    replyBody.appendChild(line)
    scrollReply(true)
  }

  /** What the AI is doing right now, above the answer. One at a time, the answer needs the room. */
  function addNote(text: string): HTMLElement {
    clearNotes()
    const line = document.createElement('div')
    line.className = 'note-line'
    line.textContent = text
    line.title = text
    noteRow.appendChild(line)
    return line
  }

  function dropNote(line: HTMLElement) {
    line.classList.add('note-out')
    void leave(line)
  }

  function clearNotes() {
    for (const line of Array.from(noteRow.children)) dropNote(line as HTMLElement)
  }

  /** A short message (too short, busy, not supported). The bar stays usable meanwhile. */
  function tell(text: string, ms = 3200) {
    compact(false)
    const line = addNote(text)
    readUntil = Math.max(readUntil, performance.now() + ms)
    setTimeout(() => dropNote(line), ms)
  }

  function scrollReply(force: boolean) {
    if (!force && userScrolledUp) return
    replyScroll.scrollTop = replyScroll.scrollHeight
    lastTop = replyScroll.scrollTop
  }
  // A growing draft takes room from the answer. Its last line stays in sight.
  new ResizeObserver(() => scrollReply(false)).observe(replyScroll)

  const replyMarkdown = createMarkdownStream({ codeClass: 'code-block' })

  /** Antwort auf den Stand von `buffer` bringen. */
  function renderReply() {
    if (replyBody.childNodes.length !== 1 || replyBody.firstChild !== replyMarkdown.root) {
      replyBody.replaceChildren(replyMarkdown.root)
    }
    replyMarkdown.update(buffer)
  }

  function scheduleStreamRender() {
    if (rafPending) return
    rafPending = true
    requestAnimationFrame(() => {
      rafPending = false
      renderReply()
      scrollReply(false)
    })
  }

  /* ------------------------------------- gesichts-reaktionen aus dem text */

  /**
   * Der Bloub reagiert im Text mit der Mimik: erkennt der Renderer beim
   * Streamen "aha/jetzt hab ichs"-Phrasen, hopft er freudig; bei "oh nein/
   * Fehler"-Phrasen schuettelt er den Kopf. Mit Cooldown, damit Code-Blöcke
   * oder Aufzählungen ihn nicht in Dauerschleife versetzen.
   */
  const REACT_RULES: Array<{ re: RegExp; kind: ChatReaction }> = [
    {
      re: /glückwunsch|gratulier|congrat|hooray|🎉|🥳/i,
      kind: 'celebrate'
    },
    {
      re: /\bhaha|\bhehe|😂|🤣/i,
      kind: 'laugh'
    },
    {
      re: /jetzt hab ich('?s| es)|ich hab'?s|ich habe es (gefunden|geschafft)|\baha\b|got it|found it|es klappt|hat geklappt|hat funktioniert|geschafft|solved it|erledigt/i,
      kind: 'aha'
    },
    {
      re: /oh nein|oh no\b|uh ?oh|oops|^ups\b|,\s*ups\b|fehler|leider nicht|hat leider|nicht geklappt|nicht funktioniert|schiefgegangen|schiefgelaufen|gescheitert|\berror\b/i,
      kind: 'ohno'
    }
  ]
  let lastReactKind = ''
  let lastReactAt = 0

  function maybeReact() {
    const tail = buffer.slice(-500)
    for (const { re, kind } of REACT_RULES) {
      if (!re.test(tail)) continue
      const now = Date.now()
      if (now - lastReactAt < 6000) return
      if (kind === lastReactKind && now - lastReactAt < 20000) return
      lastReactKind = kind
      lastReactAt = now
      callbacks?.onReact?.(kind)
      return
    }
  }

  /* ------------------------------------------------------------- senden */

  /** Send the field, or something spoken. A draft in the field survives the latter. */
  function send(spoken = '') {
    const text = spoken || input.value.trim()
    if (streaming || (!text && fileChips.length === 0)) return
    stopSpeech()
    const attachmentIds = fileChips.map((c) => c.id)
    fileChips = []
    if (!spoken) input.value = ''
    startTurn()
    sending = true
    autosizeInput()
    renderChips()
    void bridge.sendChat?.({ text, attachmentIds })
  }

  /** A turn begins: by sending, or in the main process (dropped files, autopilot). */
  function startTurn() {
    clearTimeout(stopTimer)
    stopTimer = undefined
    setStreaming(true)
    sending = false
    turnChatId = ''
    dismissed = false
    userScrolledUp = false
    buffer = ''
    replyAudio.disabled = true
    clearNotes()
    showReply()
    replyBody.classList.remove('error')
    replyBody.removeAttribute('title')
    setGlimmer(true)
    setStatusLine('Thinking…')
    callbacks?.onThinkingStart?.()
  }

  /** The turn is over, however it ended. */
  function endTurn() {
    clearTimeout(stopTimer)
    stopTimer = undefined
    sending = false
    setStreaming(false)
    setGlimmer(false)
    clearNotes()
    // Reading time by length, so a short "Done." does not stay as long as a page.
    readUntil = dismissed ? 0 : performance.now() + Math.min(45000, 6000 + (replyBody.textContent?.length ?? 0) * 45)
  }

  /** Stop the running answer. What is already there stays. */
  function stopTurn() {
    if (!streaming || stopTimer) return
    stopSpeech()
    bridge.abortChat?.(turnChatId || undefined)
    // The main process answers with `done`. Do not wait for it forever.
    stopTimer = setTimeout(finishStopped, 1500)
  }

  function finishStopped() {
    endTurn()
    if (!buffer.trim()) closeReply()
    callbacks?.onTurnEnd?.(false)
  }

  function closeReply() {
    stopSpeech()
    dismissed = streaming
    // While it is still being written the text goes on in the chat window.
    if (!streaming) {
      buffer = ''
      readUntil = 0
      replyAudio.disabled = true
    }
    clearNotes()
    fadeOutReply(() => reply.classList.add('hidden'))
  }

  // The field keeps the focus, so the next message can be typed right away.
  sendBtn.addEventListener('mousedown', (e) => e.preventDefault())
  sendBtn.addEventListener('click', (e) => {
    if (e.detail > 1 || (action === 'voice' && performance.now() < guardedUntil)) return
    if (action === 'voice') return void liveVoice.start()
    if (action === 'stop') stopTurn()
    else send()
    input.focus()
  })

  input.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return
    e.preventDefault()
    send()
  })

  /** Esc goes one step back: end the talk, stop, hide the answer, shrink. The controls never vanish. */
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || document.querySelector('#pet-menu:not(.hidden)')) return
    if (row === 'voice') liveVoice.stop()
    else if (row === 'mic') discardRecording()
    else if (streaming) stopTurn()
    else if (!reply.classList.contains('hidden')) closeReply()
    else compact(true)
  }, true)

  // Paste: Text inline, Dateien und Bilder als Attachment-Chip
  input.addEventListener('paste', (e) => {
    const files = Array.from(e.clipboardData?.items ?? [])
      .filter((item) => item.kind === 'file')
      .map((item) => item.getAsFile())
      .filter((f): f is File => !!f)
    if (files.length === 0) return
    e.preventDefault()
    for (const f of files) void addFileChip(f)
  })

  /**
   * Eingefuegte Datei beim Main registrieren — nur dessen Anhang-IDs kennt
   * buildUserParts. Ohne Pfad (Screenshot aus der Zwischenablage) wird das
   * Bild als Daten uebergeben. Kein automatischer Turn: gesendet wird mit Enter.
   */
  async function addFileChip(f: File) {
    const path = bridge.pathForFile?.(f)
    let chips: AttachChip[] = []
    if (path) {
      chips = (await bridge.attachPaths?.([path], { inspect: false }))?.chips ?? []
    } else if (f.type.startsWith('image/')) {
      const data = await new Promise<string>((resolve, reject) => {
        const r = new FileReader()
        r.onload = () => resolve(String(r.result).split(',')[1] ?? '')
        r.onerror = () => reject(r.error)
        r.readAsDataURL(f)
      }).catch(() => '')
      const res = data ? await bridge.attachData?.({ name: f.name, mime: f.type, data }) : undefined
      if (res?.ok && res.chip) chips = [res.chip]
    }
    for (const chip of chips) {
      // Ordner-Grants zeigt renderChips ueber die Config; nur echte Anhaenge hier
      if (chip.kind === 'grant') continue
      addChip(chip)
    }
    renderChips()
  }

  /** Only what the main process keeps can be sent along. The rest is worth a word, not a chip. */
  function addChip(chip: AttachChip) {
    if (chip.id) fileChips.push(chip as FileChip)
    else tell(`${chip.name}: ${chip.note || 'not supported'}`)
  }

  function autosizeInput() {
    const from = input.offsetHeight
    input.style.height = 'auto'
    // Between one row and the max-height of the CSS, the rest scrolls
    const to = Math.max(32, Math.min(input.scrollHeight, 90))
    // Back to where it was first, so that the next line opens with a curve
    input.style.height = `${from}px`
    void input.offsetHeight
    input.style.height = `${to}px`
    refreshAction()
  }

  input.addEventListener('input', autosizeInput)

  /* ------------------------------------------------- antwort-eingriffe */

  // Schliessen-Knopf bei Hover ueber die Antwort
  replyClose?.addEventListener('click', (e) => {
    e.stopPropagation()
    closeReply()
  })

  // A click on the finished answer is the start of a follow-up.
  reply.addEventListener('click', () => {
    if (!streaming) input.focus()
  })

  // The answer follows its end until someone goes up, with the wheel, the scrollbar or a finger.
  replyScroll.addEventListener('scroll', () => {
    const top = replyScroll.scrollTop
    // Only a way down leads back to the end, a first small step up is still close to it.
    if (top + replyScroll.clientHeight >= replyScroll.scrollHeight - 2) {
      if (top > lastTop) userScrolledUp = false
    } else if (top < lastTop) userScrolledUp = true
    lastTop = top
  }, { passive: true })
  // The wheel says so before the next word can pull the text down again.
  replyScroll.addEventListener('wheel', (e) => { if (e.deltaY < 0 && replyScroll.scrollTop > 0) userScrolledUp = true }, { passive: true })

  /* --------------------------------------------------------- ipc-events */

  const TURN_EVENTS = ['status', 'note', 'tools', 'clear', 'token', 'done', 'error']

  bridge.onChatEvent?.((ev: ChatEvent) => {
    if (TURN_EVENTS.includes(ev.type)) {
      // A turn that was given up, or one that goes on in another chat.
      if (!streaming && ev.type !== 'error') return
      if (turnChatId && ev.chatId && ev.chatId !== turnChatId) return
    }
    switch (ev.type) {
      case 'status':
        setStatusLine(ev.text)
        break
      case 'accepted': {
        // Datei-Drop wird automatisch inspiziert: diese Chips sind damit verbraucht.
        if (ev.attachments?.length) {
          fileChips = fileChips.filter((c) => !ev.attachments.includes(c.id))
          renderChips()
        }
        // Not the echo of the own message: dropped files or Bloub's own idea. That
        // is a new turn, also when it cuts off the one before.
        if (!sending) startTurn()
        sending = false
        turnChatId = ev.chatId ?? ''
        break
      }
      case 'note':
        addNote(ev.text)
        break
      case 'tools':
        // Tool-Batch laeuft: der Bloub denkt wieder — auch mitten im Stream.
        if (streaming) {
          setGlimmer(true)
          callbacks?.onThinkingStart?.()
        }
        break
      case 'clear':
        // The answer starts over after a tool. What was there so far was only on the way.
        buffer = ''
        stopSpeech()
        userScrolledUp = false
        if (dismissed) break
        fadeOutReply(() => {
          // The next words may have arrived during the fade.
          if (buffer) scheduleStreamRender()
          else { setGlimmer(true); setStatusLine('Thinking…') }
        })
        break
      case 'token':
        if (streaming && buffer === '') {
          setGlimmer(false)
          callbacks?.onStreamingStart?.()
        }
        buffer += ev.text
        maybeReact()
        scheduleStreamRender()
        break
      case 'done': {
        // Esc and the bar on the screen stop it from outside.
        if (stopTimer || ev.truncated) {
          finishStopped()
          break
        }
        if (!dismissed) showReply()
        if (replyBody.classList.contains('error')) {
          // Fehler bleibt sichtbar
        } else if (buffer) {
          renderReply()
        } else {
          replyBody.replaceChildren(document.createTextNode("Bloub didn't answer this time. Try again. If it keeps happening, check Settings → AI model."))
        }
        scrollReply(false)
        endTurn()
        replyAudio.disabled = !buffer.trim()
        if (!dismissed) speakReplyIfEnabled(buffer)
        callbacks?.onTurnEnd?.(true)
        break
      }
      case 'error': {
        dismissed = false
        showReply()
        replyBody.classList.add('error')
        const info = friendlyError(ev.message)
        const title = document.createElement('strong')
        title.className = 'error-title'
        title.textContent = info.title
        const hint = document.createElement('span')
        hint.className = 'error-hint'
        hint.textContent = info.hint
        replyBody.title = info.detail
        replyBody.replaceChildren(title, hint)
        replyAudio.disabled = true
        scrollReply(false)
        endTurn()
        callbacks?.onTurnEnd?.(false)
        break
      }
      case 'attachments': {
        let sawGrant = false
        for (const chip of ev.chips) {
          if (chip.kind === 'grant' && chip.path) {
            sawGrant = true
            if (!grants.some((g) => g.path === chip.path)) {
              grants.push({ path: chip.path, allowSecrets: false })
            }
          } else addChip(chip)
        }
        renderChips()
        if (sawGrant) {
          void bridge.getConfig?.().then((cfg) => {
            grants = cfg.chat?.grants ?? grants
            renderChips()
          })
        }
        break
      }
      case 'archived':
        // The chat was archived in the settings: nothing of it stays on screen.
        endTurn()
        fileChips = []
        grants = []
        renderChips()
        closeReply()
        break
      default:
        break
    }
  })

  /* ---------------------------------------------------------------- init */

  async function init() {
    const cfg = await bridge.getConfig?.()
    globalCursor = cfg?.globalCursorTracking !== false
    grants = cfg?.chat?.grants ?? []
    voiceEnabled = !!(cfg?.audio?.voiceEnabled || cfg?.chat?.voiceAlways)
    renderChips()
    autosizeInput()
  }

  void init()

  bridge.onConfigChanged?.((cfg) => {
    globalCursor = cfg.globalCursorTracking !== false
    const nextVoiceEnabled = !!(cfg.audio?.voiceEnabled || cfg.chat?.voiceAlways)
    if (voiceEnabled && !nextVoiceEnabled) stopSpeech()
    voiceEnabled = nextVoiceEnabled
  })

  /* ----------------------------------------------- push-to-talk (mikro) */

  let mediaRecorder: MediaRecorder | null = null
  let audioChunks: BlobPart[] = []
  let micActive = false
  let micStarting = false
  let transcribing = false
  let recordingStream: MediaStream | null = null
  let audioCtx: AudioContext | null = null
  let analyser: AnalyserNode | null = null
  let levelRaf = 0
  const micBars = Array.from(micMeter.children) as HTMLElement[]
  /**
   * Race-Schutz: das PTT-Ende (Alt+X loslassen) kann kommen, BEVOR der
   * asynchrone Start (getUserMedia, AudioContext) fertig ist — frueher wurde
   * das Stop dann verworfen und die Aufnahme lief ewig weiter. Der Wunsch
   * wird gemerkt und vom startenden Code sofort ausgefuehrt.
   */
  let stopRequested = false
  /** Sicherheitsnetz: hakt das keyUp (Alt-Tab, Fokus-Verlust), stoppt spätestens nach 60 s. */
  let maxDurTimer: ReturnType<typeof setTimeout> | null = null
  let recordingStartedAt = 0
  // Zeitpunkt des echten Drueckens. Das Mikrofon kann nach dem Druecken noch
  // kurz aufwachen; die Haltezeit darf dadurch nicht als versehentlicher Tap
  // fehlinterpretiert werden.
  let holdStartedAt = 0
  /** Counts up with every discarded recording: a transcript that comes later is dropped. */
  let discarded = 0

  /** The microphone row: getting ready, recording, transcribing. */
  function showMic(state: 'starting' | 'live' | 'transcribing', text: string) {
    micActive = state === 'live'
    micRow.dataset.state = state
    micStatus.textContent = text
    if (!micActive) stopLevelAnimation()
    showRow('mic')
  }

  /** Back to the field, with a word about what went wrong if there is one. */
  function endMic(message = '', ms?: number) {
    micActive = false
    stopLevelAnimation()
    if (row === 'mic') showRow('input')
    if (message) tell(message, ms)
  }

  /** Throw away what was said, whether it is still being recorded or already on its way. */
  function discardRecording() {
    discarded++
    transcribing = false
    if (micStarting || micActive) stopMicRecording()
    endMic()
  }
  micCancel.addEventListener('click', discardRecording)

  function startLevelAnimation() {
    if (!analyser || levelRaf) return
    const data = new Uint8Array(analyser.frequencyBinCount)
    const tick = () => {
      levelRaf = requestAnimationFrame(tick)
      analyser?.getByteFrequencyData(data)
      // Durchschnitt der oberen Bins als "Sprechpegel" (0..255), geglaettet auf 0..1
      let sum = 0
      const n = Math.min(data.length, 256)
      for (let i = 0; i < n; i += 4) sum += data[i] ?? 0
      const avg = sum / (n / 4)
      const level = Math.min(1, avg / 140)
      const barBins = [3, 7, 12, 20, 31]
      for (let i = 0; i < micBars.length; i++) {
        const raw = (data[barBins[i] ?? 3] ?? 0) / 170
        const shaped = Math.min(1, Math.max(level * 0.42, raw))
        micBars[i]!.style.height = `${Math.round(4 + shaped * 16)}px`
      }
    }
    levelRaf = requestAnimationFrame(tick)
  }

  function stopLevelAnimation() {
    if (levelRaf) cancelAnimationFrame(levelRaf)
    levelRaf = 0
    for (const el of micBars) el.style.height = ''
  }

  async function startMicRecording() {
    if (row === 'voice' || micActive || micStarting) return
    if (transcribing) return
    if (streaming) return tell('Wait for the reply, then talk')
    // He would hear himself.
    stopSpeech()
    stopRequested = false
    micStarting = true
    if (!holdStartedAt) holdStartedAt = Date.now()
    showMic('starting', 'Starting microphone, keep holding')
    const ready = await bridge.prepareSpeech?.().catch(() => null)
    if (ready && !ready.ok) {
      micStarting = false
      holdStartedAt = 0
      endMic(ready.error, 7000)
      return
    }
    let stream: MediaStream
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: { ideal: 1 },
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true
        }
      })
    } catch {
      micStarting = false
      holdStartedAt = 0
      endMic('Microphone blocked. Allow access in Windows.', 5000)
      return
    }
    // Stop-Kommando kam waehrend des async Starts (schneller Tap): Track
    // wieder freigeben und gar nicht erst aufnehmen.
    if (stopRequested) {
      micStarting = false
      holdStartedAt = 0
      stream.getTracks().forEach((t) => t.stop())
      return
    }
    recordingStream = stream
    audioChunks = []

    // Lautstaerke-Pegel fuer die Mikro-Animation
    try {
      audioCtx = new AudioContext()
      const source = audioCtx.createMediaStreamSource(stream)
      analyser = audioCtx.createAnalyser()
      analyser.fftSize = 512
      source.connect(analyser)
    } catch {
      analyser = null
    }

    const preferredMime = [
      'audio/webm;codecs=opus',
      'audio/ogg;codecs=opus',
      'audio/webm'
    ].find((candidate) => MediaRecorder.isTypeSupported(candidate))
    try {
      mediaRecorder = new MediaRecorder(stream, {
        ...(preferredMime ? { mimeType: preferredMime } : {}),
        audioBitsPerSecond: 64000
      })
    } catch {
      micStarting = false
      holdStartedAt = 0
      stopMicTracks()
      endMic('Recording is not available')
      return
    }
    mediaRecorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) audioChunks.push(e.data)
    }
    const take = discarded
    mediaRecorder.onstop = () => {
      const elapsed = Date.now() - recordingStartedAt
      const heldFor = Date.now() - (holdStartedAt || recordingStartedAt)
      holdStartedAt = 0
      const chunks = audioChunks
      audioChunks = []
      const type = mediaRecorder?.mimeType || 'audio/webm'
      stopMicTracks()
      if (take !== discarded) return
      // Akzeptiere eine bewusst gehaltene Eingabe auch dann, wenn das
      // getUserMedia-Startup einen Teil der Aufnahmezeit beansprucht hat.
      if (chunks.length === 0 || (elapsed < 250 && heldFor < 600)) {
        // Versehentlicher Tap: nichts an die AI schicken
        endMic('Too short, hold a bit longer')
        return
      }
      const blob = new Blob(chunks, { type })
      transcribing = true
      showMic('transcribing', 'Transcribing…')
      void sendTranscript(blob)
    }
    recordingStartedAt = Date.now()
    try {
      mediaRecorder.start(250)
    } catch {
      micStarting = false
      holdStartedAt = 0
      stopMicTracks()
      endMic('Recording could not start')
      return
    }
    micStarting = false
    showMic('live', 'Listening, release to send')
    startLevelAnimation()
    callbacks?.onListeningChange?.(true)
    // Sicherheitsnetz gegen ewige Aufnahmen (verlorenes keyUp)
    if (maxDurTimer) clearTimeout(maxDurTimer)
    maxDurTimer = setTimeout(() => {
      maxDurTimer = null
      stopMicRecording()
    }, 60000)
    // Falls das Stop-Kommando zwischen den Zeilen kam: sofort ausfuehren
    if (stopRequested) stopMicRecording()
  }

  function stopMicRecording() {
    if (maxDurTimer) {
      clearTimeout(maxDurTimer)
      maxDurTimer = null
    }
    if (micStarting) {
      // Start laeuft noch: Stop-Wunsch merken — startMicRecording fuehrt ihn aus.
      stopRequested = true
      endMic()
      return
    }
    if (!mediaRecorder || mediaRecorder.state === 'inactive') return
    // Loslassen wechselt ohne Flackern direkt von der Live-Welle zur Transkription.
    showMic('transcribing', 'Transcribing…')
    callbacks?.onListeningChange?.(false)
    mediaRecorder.stop()
  }

  function stopMicTracks() {
    try {
      audioCtx?.close?.()
    } catch { /* ignore */ }
    audioCtx = null
    analyser = null
    recordingStream?.getTracks().forEach((t) => t.stop())
    recordingStream = null
  }

  /** Browser-Recorder liefern meist WebM/Opus; Gemini-STT akzeptiert WAV offiziell. */
  async function recordingToWav(blob: Blob): Promise<Blob> {
    const decodeCtx = new AudioContext()
    let decoded: AudioBuffer
    try {
      decoded = await decodeCtx.decodeAudioData(await blob.arrayBuffer())
    } finally {
      void decodeCtx.close()
    }

    const sampleRate = 16000
    const frameCount = Math.max(1, Math.ceil(decoded.duration * sampleRate))
    const offline = new OfflineAudioContext(1, frameCount, sampleRate)
    const source = offline.createBufferSource()
    source.buffer = decoded
    source.connect(offline.destination)
    source.start()
    const mono = await offline.startRendering()
    const samples = mono.getChannelData(0)
    const wav = new ArrayBuffer(44 + samples.length * 2)
    const view = new DataView(wav)
    const writeAscii = (offset: number, value: string) => {
      for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i))
    }
    writeAscii(0, 'RIFF')
    view.setUint32(4, 36 + samples.length * 2, true)
    writeAscii(8, 'WAVE')
    writeAscii(12, 'fmt ')
    view.setUint32(16, 16, true)
    view.setUint16(20, 1, true)
    view.setUint16(22, 1, true)
    view.setUint32(24, sampleRate, true)
    view.setUint32(28, sampleRate * 2, true)
    view.setUint16(32, 2, true)
    view.setUint16(34, 16, true)
    writeAscii(36, 'data')
    view.setUint32(40, samples.length * 2, true)
    for (let i = 0; i < samples.length; i++) {
      const sample = Math.max(-1, Math.min(1, samples[i] ?? 0))
      view.setInt16(44 + i * 2, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true)
    }
    return new Blob([wav], { type: 'audio/wav' })
  }

  async function sendTranscript(blob: Blob) {
    const take = discarded
    const failed = (message: string) => {
      if (take !== discarded) return
      transcribing = false
      endMic(message, 5000)
    }
    if (!bridge.transcribeAudio) return failed('Transcription is not available')
    try {
      const wav = await recordingToWav(blob)
      const dataUrl = await blobToDataUrl(wav)
      const base64 = dataUrl.split(',')[1] ?? ''
      const res = await bridge.transcribeAudio({ mime: 'audio/wav', data: base64, source: 'voice-chat' })
      if (take !== discarded) return
      if (!res?.ok || !res.text.trim()) return failed(res?.error || 'Not heard. Try again.')
      transcribing = false
      endMic()
      send(res.text.trim())
    } catch (err) {
      failed(err instanceof Error ? err.message : String(err))
    }
  }

  function blobToDataUrl(blob: Blob): Promise<string> {
    return new Promise((resolve, reject) => {
      const r = new FileReader()
      r.onload = () => resolve(String(r.result))
      r.onerror = reject
      r.readAsDataURL(blob)
    })
  }

  /* --------------------------------------------- tts (antwort vorlesen) */

  let ttsCtx: AudioContext | null = null
  const ttsSources = new Set<AudioBufferSourceNode>()
  let ttsNextStart = 0
  let ttsRequestId = 0
  let activeSpeechStream = ''
  let speechStreamDone = false
  let speechChunkQueue = Promise.resolve()

  function updateAudioButton(state: 'idle' | 'loading' | 'playing', error?: string) {
    replyAudio.classList.toggle('loading', state === 'loading')
    replyAudio.classList.toggle('playing', state === 'playing')
    replyAudio.title = error || (state === 'loading'
      ? 'Preparing voice… click to cancel'
      : state === 'playing'
        ? 'Stop speaking'
        : 'Read answer aloud')
    replyAudio.setAttribute('aria-label', state === 'playing' ? 'Stop speaking' : 'Read answer aloud')
  }

  function releasePlayback() {
    for (const source of ttsSources) {
      try { source.stop() } catch { /* already stopped */ }
    }
    ttsSources.clear()
    ttsNextStart = 0
    speechStreamDone = false
  }

  function stopSpeech() {
    ttsRequestId++
    if (activeSpeechStream) void bridge.cancelSpeechStream?.(activeSpeechStream)
    activeSpeechStream = ''
    releasePlayback()
    updateAudioButton('idle')
  }

  function scheduleAudioBuffer(buffer: AudioBuffer, requestId: number) {
    if (!ttsCtx || requestId !== ttsRequestId) return
    const source = ttsCtx.createBufferSource()
    source.buffer = buffer
    source.connect(ttsCtx.destination)
    const startAt = Math.max(ttsCtx.currentTime + 0.055, ttsNextStart)
    ttsNextStart = startAt + buffer.duration
    ttsSources.add(source)
    source.onended = () => {
      ttsSources.delete(source)
      if (speechStreamDone && ttsSources.size === 0 && requestId === ttsRequestId) {
        activeSpeechStream = ''
        ttsNextStart = 0
        updateAudioButton('idle')
      }
    }
    source.start(startAt)
    updateAudioButton('playing')
  }

  async function scheduleSpeechChunk(base64: string, mime: string | undefined, requestId: number) {
    if (requestId !== ttsRequestId) return
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))
    ttsCtx = ttsCtx || new AudioContext()
    if (ttsCtx.state === 'suspended') await ttsCtx.resume()
    if (requestId !== ttsRequestId) return

    const rawMime = String(mime || '').toLowerCase()
    if (!rawMime.startsWith('audio/l16') && !rawMime.startsWith('audio/pcm')) {
      const decoded = await ttsCtx.decodeAudioData(bytes.buffer.slice(0))
      scheduleAudioBuffer(decoded, requestId)
      return
    }

    const sampleRate = Number(rawMime.match(/rate=(\d+)/)?.[1]) || 24000
    const channels = Number(rawMime.match(/channels=(\d+)/)?.[1]) || 1
    const frames = Math.floor(bytes.byteLength / (2 * channels))
    if (!frames) return
    const audio = ttsCtx.createBuffer(channels, frames, sampleRate)
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    for (let channel = 0; channel < channels; channel++) {
      const output = audio.getChannelData(channel)
      for (let frame = 0; frame < frames; frame++) {
        output[frame] = view.getInt16((frame * channels + channel) * 2, true) / 32768
      }
    }
    scheduleAudioBuffer(audio, requestId)
  }

  async function requestSpeech(text: string, force = false) {
    if (!text || !bridge.startSpeechStream || (!force && !voiceEnabled)) return
    stopSpeech()
    const requestId = ttsRequestId
    const clean = text
      .replace(/```[\s\S]*?```/g, ' ')
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/[#*_`>|~]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 6000)
    if (!clean) return
    updateAudioButton('loading')
    try {
      const res = await bridge.startSpeechStream(clean)
      if (requestId !== ttsRequestId) {
        if (res.requestId) void bridge.cancelSpeechStream?.(res.requestId)
        return
      }
      if (!res.ok || !res.requestId) return updateAudioButton('idle', res.error || 'Voice generation failed')
      activeSpeechStream = res.requestId
    } catch (err) {
      if (requestId === ttsRequestId) {
        updateAudioButton('idle', err instanceof Error ? err.message : 'Voice generation failed')
      }
    }
  }

  bridge.onSpeechStreamEvent?.((event) => {
    if (event.requestId !== activeSpeechStream) return
    const requestId = ttsRequestId
    if (event.type === 'chunk') {
      speechChunkQueue = speechChunkQueue
        .then(() => scheduleSpeechChunk(event.data, event.mime, requestId))
        .catch(() => {
          if (requestId === ttsRequestId) {
            stopSpeech()
            updateAudioButton('idle', 'Voice playback failed')
          }
        })
      return
    }
    if (event.type === 'error') {
      stopSpeech()
      updateAudioButton('idle', event.error || 'Voice stream failed')
      return
    }
    speechStreamDone = true
    if (ttsSources.size === 0) {
      activeSpeechStream = ''
      updateAudioButton('idle')
    }
  })

  /** Liest die Antwort vor, wenn "voiceEnabled" aktiv ist. */
  function speakReplyIfEnabled(text: string) {
    void requestSpeech(text)
  }

  replyAudio.addEventListener('click', (e) => {
    e.stopPropagation()
    if (replyAudio.classList.contains('loading') || replyAudio.classList.contains('playing')) {
      stopSpeech()
    } else {
      void requestSpeech(buffer, true)
    }
  })

  bridge.onPttStart?.(() => {
    void startMicRecording()
  })
  bridge.onPttEnd?.(() => {
    stopMicRecording()
  })

  const liveVoice = initLiveVoice(bar, {
    onActive: (active) => callbacks?.onListeningChange?.(active),
    onOpen: (open) => {
      if (open) stopSpeech()
      root.classList.toggle('voice-active', open)
      showRow(open ? 'voice' : 'input')
    }
  })
}
