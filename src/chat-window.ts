/**
 * Eigenstaendiges Chatfenster: Verlauf mehrerer Chats, Streaming-Antworten mit
 * sichtbaren Arbeitsschritten, Anhaenge (Knopf, Drag & Drop, Einfuegen),
 * verstaendliche Fehler mit "Retry" und eine Chat-Liste mit Suche.
 */
import { initDictation } from './dictation'
import { initModelSelector } from './model-selector'
import { getBridge, createSvgIcon, frozenPreview, whenVisible, type AttachChip, type ChatEvent, type ChatRecord, type ChatSummary } from './shared'
import { createMarkdownStream, type MarkdownStream } from './markdown-lite'
import { activityLabel, formatBytes, friendlyError, isSystemNote, userMessageView, workedFor } from './chat-format'
import { confirmDialog } from './ui/kit'
import { iconSwap, uiIcon } from './ui/icons'
import { attachMenu, closeMenu, openMenu, type MenuItem } from './ui/context-menu'
import { faded, leave, resize } from './ui/motion'
import './ui/keyboard'

/** Prompt, mit dem main.cjs einen Datei-Drop auf den Bloub selbst ausloest. */
const DROP_INSPECT_PROMPT = 'The user just dropped these files onto you. Inspect them and tell them what they are.'

const SUGGESTIONS: Array<{ label: string; prompt: string; send: boolean }> = [
  { label: 'What can you do?', prompt: 'What can you do? Give me a short overview of how you can help me.', send: true },
  { label: "What's on my screen?", prompt: 'Take a look at my screen and tell me what you see.', send: true },
  { label: 'Summarize a text', prompt: 'Summarize this in a few short bullet points:\n\n', send: false },
  { label: 'Surprise me with a new look', prompt: 'Surprise me: give yourself a new shape and color that fits my mood today!', send: true }
]

/** Abstand, in dem ein verstecktes Fenster eine laufende Antwort nachzieht. */
const HIDDEN_RENDER_MS = 250
/** Ist die Chat-Liste lang, wartet die Suche eine kurze Tipp-Pause ab, statt sie bei jeder Taste neu aufzubauen. */
const LONG_HISTORY = 100
const SEARCH_DELAY_MS = 120

interface RunState {
  generating: boolean
  /** Kein Text im aktuellen Segment — der Bloub denkt oder arbeitet mit Tools. */
  working: boolean
  text: string
  status: string
  steps: string[]
  startedAt: number
  /** The answer began before this window was there. What came before is only in the stored chat. */
  joined: boolean
  /** Sent in this window, and the main process has not confirmed it yet. */
  selfSent: boolean
}

interface LiveRow {
  row: HTMLElement
  content: HTMLElement
  markdown: MarkdownStream
  activity: HTMLDetailsElement
}

interface PendingAttachment {
  chip: AttachChip
  /** Object-URL fuer Bild-Vorschauen (nur wenn eine Datei vorlag) */
  preview?: string
  /** The chip in the tray, once it was rendered. */
  el?: HTMLElement
}

function $(id: string): HTMLElement {
  const el = document.getElementById(id)
  if (!el) throw new Error(`missing #${id}`)
  return el
}

function initStandaloneChat(): void {
  const bridge = getBridge()
  const historyDrawer = $('history-drawer')
  const drawerScrim = $('drawer-scrim')
  const toggleHistoryBtn = $('toggle-history-btn') as HTMLButtonElement
  const historySearchInput = $('history-search-input') as HTMLInputElement
  const historyList = $('history-list')
  const currentChatTitle = $('current-chat-title') as HTMLButtonElement
  const currentChatTitleText = currentChatTitle.querySelector<HTMLElement>('.chat-title-text')!
  const renameChatInput = $('rename-chat-input') as HTMLInputElement
  const emptyState = $('empty-state')
  const welcomeTitle = $('welcome-title')
  const welcomeAvatar = $('welcome-avatar')
  const welcomeSub = $('welcome-sub')
  const setupCallout = $('setup-callout')
  const suggestionsEl = $('suggestions')
  const recentBox = $('recent-chats-box')
  const recentChatsList = $('recent-chats-list')
  const messagesContainer = $('messages-container')
  const jumpLatest = $('jump-latest') as HTMLButtonElement
  const attachmentTray = $('attachment-tray')
  const hiddenFileInput = $('hidden-file-input') as HTMLInputElement
  const input = $('standalone-input') as HTMLTextAreaElement
  const composerMicBtn = $('composer-mic-btn') as HTMLButtonElement
  const sendBtn = $('standalone-send-btn') as HTMLButtonElement
  const sendIcon = $('send-icon')
  const stopIcon = $('stop-icon')
  const composerHint = $('composer-hint')
  const dropOverlay = $('drop-overlay')
  const toast = $('toast')
  initModelSelector(bridge)

  let activeChatId = 'default'
  const runs = new Map<string, RunState>()
  let live: LiveRow | null = null
  let pending: PendingAttachment[] = []
  let stickToBottom = true
  let renderQueued = false
  let hiddenRenderTimer: ReturnType<typeof setTimeout> | undefined
  let switchSerial = 0
  /** How many answers have ended, to notice one that ends while its chat is being loaded. */
  let ended = 0
  let dialogOpen = false

  const workingIndicator = document.createElement('div')
  workingIndicator.className = 'chat-working hidden'
  workingIndicator.setAttribute('role', 'status')
  workingIndicator.setAttribute('aria-live', 'polite')
  workingIndicator.innerHTML = '<span class="chat-working-dots" aria-hidden="true"><i></i><i></i><i></i></span><span class="chat-working-text">Thinking…</span>'
  const workingText = workingIndicator.querySelector<HTMLElement>('.chat-working-text')!

  function run(chatId = activeChatId): RunState | undefined {
    return runs.get(chatId)
  }

  function ensureRun(chatId: string): RunState {
    let r = runs.get(chatId)
    if (!r) {
      r = { generating: false, working: false, text: '', status: '', steps: [], startedAt: Date.now(), joined: false, selfSent: false }
      runs.set(chatId, r)
    }
    return r
  }

  const isGenerating = (chatId = activeChatId) => !!run(chatId)?.generating

  /* ------------------------------------------------------------ toast */

  let toastTimer: ReturnType<typeof setTimeout> | undefined
  function showToast(text: string, ms = 2600) {
    clearTimeout(toastTimer)
    toast.textContent = text
    toast.classList.remove('hidden')
    toastTimer = setTimeout(() => toast.classList.add('hidden'), ms)
  }

  /* --------------------------------------------------- window controls */

  $('win-min').addEventListener('click', () => bridge.minimizeChatWindow?.())
  $('win-max').addEventListener('click', () => bridge.maximizeChatWindow?.())
  $('win-close').addEventListener('click', () => bridge.closeChatWindow?.())
  $('setup-open-settings').addEventListener('click', () => bridge.openSettingsTab?.('connections'))

  /* --------------------------------------------------------- chat list, open and close */

  const drawerOpen = () => !historyDrawer.classList.contains('hidden')
  const listIcon = iconSwap('menu', 'close', 18)
  toggleHistoryBtn.append(listIcon.el)
  function openDrawer() {
    listIcon.show(true)
    historyDrawer.classList.remove('hidden')
    drawerScrim.classList.remove('hidden')
    toggleHistoryBtn.setAttribute('aria-expanded', 'true')
    void refreshHistory(historySearchInput.value)
    historySearchInput.focus()
  }
  function closeDrawer() {
    // The menu of a row goes with its row.
    closeMenu()
    // However the list was closed, one goes on writing.
    input.focus()
    listIcon.show(false)
    historyDrawer.classList.add('hidden')
    drawerScrim.classList.add('hidden')
    toggleHistoryBtn.setAttribute('aria-expanded', 'false')
  }
  toggleHistoryBtn.addEventListener('click', () => (drawerOpen() ? closeDrawer() : openDrawer()))
  drawerScrim.addEventListener('click', closeDrawer)
  $('btn-show-all-chats').addEventListener('click', () => openDrawer())
  let searchTimer: ReturnType<typeof setTimeout> | undefined
  function searchNow() {
    clearTimeout(searchTimer)
    return refreshHistory(historySearchInput.value)
  }
  historySearchInput.addEventListener('input', () => {
    clearTimeout(searchTimer)
    if (historyList.childElementCount < LONG_HISTORY) void searchNow()
    else searchTimer = setTimeout(() => void searchNow(), SEARCH_DELAY_MS)
  })
  historySearchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.stopPropagation()
      if (historySearchInput.value) {
        historySearchInput.value = ''
        void searchNow()
      } else closeDrawer()
    } else if (e.key === 'ArrowDown') {
      e.preventDefault()
      // Erst die Treffer zum aktuellen Suchwort laden, sonst landet der Fokus in der alten Liste.
      void searchNow().then(() => historyList.querySelector<HTMLElement>('.history-item-content')?.focus())
    } else if (e.key === 'Enter' && !e.isComposing && historySearchInput.value.trim()) {
      e.preventDefault()
      void searchNow().then(() => historyList.querySelector<HTMLElement>('.history-item-content')?.click())
    }
  })

  /* ------------------------------------------------------------ composer */

  // Measure the actual compact layout on every input, then apply the final
  // layout synchronously (no intermediate frame). Never measure a tall input
  // to decide whether it fits beside the tools; that makes the state oscillate.
  function refreshComposerLayout() {
    const pill = input.closest<HTMLElement>('.composer-pill')
    if (!pill || pill.classList.contains('dictating')) return
    const attach = pill.querySelector('#composer-attach-btn')
    const actions = pill.querySelector('.composer-actions')
    if (!attach || !actions) return
    const scrollTop = input.scrollTop
    // While the field is measured small the messages have more room and may move.
    const messagesTop = messagesContainer.scrollTop
    pill.classList.remove('composer-tall')
    input.before(attach)
    input.style.height = '30px'
    const stack = input.value.length > 0 && input.scrollHeight > input.clientHeight
    pill.classList.toggle('composer-tall', stack)
    if (stack) {
      actions.before(attach)
      // Measure height only AFTER the input has its final full-row width.
      input.style.height = '30px'
      input.style.height = `${Math.min(input.scrollHeight, 160)}px`
    }
    input.scrollTop = scrollTop
    if (messagesContainer.scrollTop !== messagesTop) messagesContainer.scrollTop = messagesTop
  }
  /** Without anything to send the button is dimmed. While an answer runs it stops it. */
  function updateSend() {
    const idle = !isGenerating() && !input.value.trim() && !pending.length
    // A button that is switched off loses the focus.
    if (idle && document.activeElement === sendBtn) input.focus()
    sendBtn.disabled = idle
  }

  input.addEventListener('input', () => { refreshComposerLayout(); updateSend() })
  window.addEventListener('resize', refreshComposerLayout)
  // The model button takes the room its name needs.
  new ResizeObserver(refreshComposerLayout).observe(input.closest('.composer-pill')!.querySelector('.composer-actions')!)
  refreshComposerLayout()
  updateSend()

  function setComposerText(text: string) {
    input.value = text
    refreshComposerLayout()
    updateSend()
    input.focus()
    input.setSelectionRange(text.length, text.length)
  }

  function updateComposerHint() {
    composerHint.textContent = isGenerating() ? 'Press Esc to stop' : ''
  }

  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault()
      // Enter darf eine laufende Antwort nie abbrechen — nur der Stop-Knopf/Esc.
      if (isGenerating()) {
        showToast('Bloub is still answering. Press Esc to stop it first.')
        return
      }
      void send()
    }
  })

  // The field keeps the focus, also when the button is dimmed after sending.
  sendBtn.parentElement!.addEventListener('mousedown', (e) => {
    if (e.target === e.currentTarget || sendBtn.contains(e.target as Node)) e.preventDefault()
  })
  sendBtn.addEventListener('click', () => {
    if (isGenerating()) stopGenerating()
    else void send()
  })

  /* ---------------------------------------------------------- anhaenge */

  $('composer-attach-btn').addEventListener('click', () => hiddenFileInput.click())
  hiddenFileInput.addEventListener('change', () => {
    void addFiles(Array.from(hiddenFileInput.files || []))
    hiddenFileInput.value = ''
  })

  input.addEventListener('paste', (e) => {
    const files = Array.from(e.clipboardData?.items ?? [])
      .filter((item) => item.kind === 'file')
      .map((item) => item.getAsFile())
      .filter((f): f is File => !!f)
    if (files.length === 0) return
    e.preventDefault()
    void addFiles(files)
  })

  // Drag & Drop ins ganze Fenster
  let dragDepth = 0
  const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes('Files')
  window.addEventListener('dragenter', (e) => {
    if (!hasFiles(e)) return
    e.preventDefault()
    dragDepth++
    dropOverlay.classList.remove('hidden')
  })
  window.addEventListener('dragover', (e) => {
    if (!hasFiles(e)) return
    e.preventDefault()
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'
  })
  window.addEventListener('dragleave', (e) => {
    if (!hasFiles(e)) return
    dragDepth = Math.max(0, dragDepth - 1)
    if (dragDepth === 0) dropOverlay.classList.add('hidden')
  })
  window.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return
    e.preventDefault()
    dragDepth = 0
    dropOverlay.classList.add('hidden')
    void addFiles(Array.from(e.dataTransfer?.files ?? []))
  })

  function fileToBase64(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
      const r = new FileReader()
      r.onload = () => resolve(String(r.result).split(',')[1] ?? '')
      r.onerror = () => reject(r.error)
      r.readAsDataURL(file)
    })
  }

  async function addFiles(files: File[]) {
    for (const file of files) {
      try {
        const path = bridge.pathForFile?.(file) || ''
        const preview = file.type.startsWith('image/') ? URL.createObjectURL(file) : undefined
        let chips: AttachChip[] = []
        if (path) {
          chips = (await bridge.attachPaths?.([path], { inspect: false }))?.chips ?? []
        } else if (file.type.startsWith('image/')) {
          const res = await bridge.attachData?.({ name: file.name, mime: file.type, data: await fileToBase64(file) })
          if (res?.ok && res.chip) chips = [res.chip]
          else showToast(res?.error || 'Could not attach the pasted image.')
        } else {
          showToast(`“${file.name || 'This item'}” can't be attached. Save it as a file first.`)
        }
        for (const chip of chips) {
          if (chip.kind === 'grant') {
            showToast(`Bloub can now access the folder “${chip.name}”.`, 3600)
          } else if (!chip.id) {
            showToast(`“${chip.name}” can't be attached: ${chip.note || 'unsupported file type'}.`, 3600)
          } else if (!pending.some((p) => p.chip.id === chip.id)) {
            pending.push({ chip, preview: chip.kind === 'image' ? preview : undefined })
          }
        }
      } catch (err) {
        showToast(`Could not attach “${file.name}”: ${err instanceof Error ? err.message : String(err)}`)
      }
    }
    renderAttachmentTray()
    input.focus()
  }

  function attachmentChip(chip: AttachChip, preview?: string, onRemove?: () => void): HTMLElement {
    const el = document.createElement('span')
    el.className = `attach-chip${chip.note ? ' has-note' : ''}`
    el.title = chip.note ? `${chip.name}: ${chip.note}` : chip.name
    if (preview) {
      const img = document.createElement('img')
      img.src = preview
      img.alt = ''
      img.className = 'attach-thumb'
      el.append(img)
    } else {
      el.append(createSvgIcon(chip.kind === 'image' ? 'image' : chip.kind === 'folder' || chip.kind === 'grant' ? 'folder' : 'text', 14))
    }
    const copy = document.createElement('span')
    copy.className = 'attach-copy'
    const name = document.createElement('span')
    name.className = 'attach-name'
    name.textContent = chip.name
    copy.append(name)
    const meta = chip.note || formatBytes(chip.size)
    if (meta) {
      const small = document.createElement('small')
      small.textContent = meta
      copy.append(small)
    }
    el.append(copy)
    if (onRemove) {
      const rm = document.createElement('button')
      rm.type = 'button'
      rm.className = 'attach-remove'
      rm.title = `Remove ${chip.name}`
      rm.setAttribute('aria-label', `Remove ${chip.name}`)
      rm.append(uiIcon('close', 12))
      rm.addEventListener('click', onRemove)
      attachMenu(el, () => [{ label: 'Remove', icon: 'close', run: onRemove }])
      el.append(rm)
    }
    return el
  }

  /** Add what is new and fade out what is gone. The other chips stay untouched. */
  function renderAttachmentTray() {
    updateSend()
    const added = pending.some((p) => !p.el)
    for (const p of pending) {
      if (p.el) continue
      p.el = attachmentChip(p.chip, p.preview, () => {
        pending = pending.filter((x) => x !== p)
        renderAttachmentTray()
        input.focus()
      })
      attachmentTray.append(p.el)
    }
    const shown = new Set(pending.map((p) => p.el))
    const gone = Array.from(attachmentTray.querySelectorAll<HTMLElement>('.attach-chip')).filter((el) => !shown.has(el))
    attachmentTray.classList.toggle('hidden', pending.length === 0)
    if (added) attachmentTray.scrollTop = attachmentTray.scrollHeight
    if (pending.length) gone.forEach(leave)
    // An empty tray fades as a whole, with its last chips still in it.
    else void faded(attachmentTray).then(() => gone.forEach((el) => el.remove()))
  }

  /* ------------------------------------------------------------ scrolling */

  const nearBottom = () => messagesContainer.scrollHeight - messagesContainer.scrollTop - messagesContainer.clientHeight < 80
  const showJump = () => jumpLatest.classList.toggle('hidden', stickToBottom || nearBottom())
  const messagesSize = () => `${messagesContainer.clientWidth}x${messagesContainer.clientHeight}`
  let lastTop = 0
  let lastSize = ''
  // The chat follows its end until someone goes up, from the first pixel on.
  messagesContainer.addEventListener('scroll', () => {
    // A new size breaks the lines anew and moves the text. The observer below puts that right.
    if (lastSize && lastSize !== messagesSize()) return
    const top = messagesContainer.scrollTop
    if (top < lastTop) {
      // When steps fold away the text gets shorter, and its end comes up by itself.
      if (messagesContainer.scrollHeight - top - messagesContainer.clientHeight > 1) stickToBottom = false
    } else if (top > lastTop && nearBottom()) stickToBottom = true
    lastTop = top
    showJump()
  }, { passive: true })
  // The wheel says so before the next word can pull the text down again.
  messagesContainer.addEventListener('wheel', (e) => { if (e.deltaY < 0 && messagesContainer.scrollTop > 0) stickToBottom = false }, { passive: true })
  jumpLatest.addEventListener('click', () => {
    stickToBottom = true
    messagesContainer.scrollTo({ top: messagesContainer.scrollHeight, behavior: 'smooth' })
    jumpLatest.classList.add('hidden')
  })

  function scrollToBottom(force = false) {
    if (force) stickToBottom = true
    if (stickToBottom) {
      messagesContainer.scrollTop = messagesContainer.scrollHeight
      lastTop = messagesContainer.scrollTop
    }
    showJump()
  }
  // A growing draft, new files and a smaller window take room from the messages. The last one stays in sight.
  // With its padding, because the column inside keeps its width in a wide window.
  new ResizeObserver(() => {
    lastSize = messagesSize()
    lastTop = messagesContainer.scrollTop
    scrollToBottom()
  }).observe(messagesContainer, { box: 'border-box' })

  /* -------------------------------------------------------- empty state */

  function showConversation(show: boolean) {
    emptyState.classList.toggle('hidden', show)
    messagesContainer.classList.toggle('hidden', !show)
    if (!show) jumpLatest.classList.add('hidden')
  }

  function greeting(): string {
    const h = new Date().getHours()
    if (h < 5) return 'Up late? I\'m here.'
    if (h < 12) return 'Good morning!'
    if (h < 18) return 'Good afternoon!'
    return 'Good evening!'
  }

  function renderSuggestions() {
    suggestionsEl.replaceChildren(
      ...SUGGESTIONS.map((s) => {
        const b = document.createElement('button')
        b.type = 'button'
        b.className = 'suggestion'
        b.textContent = s.label
        b.title = s.send ? s.prompt : 'Fill in the message box'
        b.addEventListener('click', () => {
          setComposerText(s.prompt)
          if (s.send) void send()
        })
        return b
      })
    )
  }
  renderSuggestions()

  /** Without an AI there is one thing to do, so nothing else is offered. */
  function askForAi(missing: boolean) {
    setupCallout.classList.toggle('hidden', !missing)
    for (const el of [welcomeSub, suggestionsEl]) el.classList.toggle('hidden', missing)
  }

  async function refreshWelcome() {
    welcomeTitle.textContent = greeting()
    try {
      const cfg = await bridge.getConfig()
      welcomeAvatar.replaceChildren(frozenPreview(64, { shapeId: cfg.shape, colorId: cfg.color, expressionId: cfg.expression }))
      const baseUrl = cfg.chat?.baseUrl || ''
      const local = /\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(:|\/|$)/i.test(baseUrl)
      const keyStatus = await bridge.getApiKeyStatus?.()
      const opencode = cfg.chat?.backend === 'opencode' ? await bridge.getOpencodeStatus?.() : undefined
      const missing = opencode ? !opencode.installed : !cfg.chat?.model || (!local && keyStatus?.hasKey === false)
      document.getElementById('setup-text')!.textContent = opencode
        ? opencode.error || 'opencode was not found on this PC. Install it or choose another service.'
        : 'Use opencode without a key, or add your own.'
      askForAi(missing)
    } catch {
      askForAi(false)
    }
  }
  bridge.onConfigChanged(whenVisible(() => void refreshWelcome()))

  const markFocus = () => document.body.classList.toggle('window-blurred', !document.hasFocus())
  window.addEventListener('focus', markFocus)
  window.addEventListener('blur', markFocus)
  markFocus()

  /* ------------------------------------------------------- message rows */

  function addCopyButton(actions: HTMLElement, source: HTMLElement) {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'message-copy'
    button.title = 'Copy message'
    button.setAttribute('aria-label', 'Copy message')
    const mark = iconSwap('copy', 'check')
    button.append(mark.el)
    const label = document.createElement('span')
    label.textContent = 'Copy'
    label.setAttribute('aria-live', 'polite')
    button.append(label)
    let reset: ReturnType<typeof setTimeout> | undefined
    button.addEventListener('click', async () => {
      // Read at click time so streaming messages copy their latest text.
      const text = source.innerText
      if (!text.trim()) return
      clearTimeout(reset)
      try {
        await navigator.clipboard.writeText(text)
        label.textContent = 'Copied'
        mark.show(true)
      } catch {
        label.textContent = 'Failed'
      }
      reset = setTimeout(() => { label.textContent = 'Copy'; mark.show(false) }, 1800)
    })
    actions.append(button)
  }

  function addRetryButton(actions: HTMLElement, label: string) {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'message-action message-retry'
    button.title = label === 'Retry' ? 'Send the last message again' : 'Ask Bloub to answer the last message again'
    button.append(uiIcon('retry', 14))
    const span = document.createElement('span')
    span.textContent = label
    button.append(span)
    button.addEventListener('click', () => void retryLast())
    actions.append(button)
  }

  function appendUserRow(view: { text: string; files: string[]; images: string[]; label?: string }): HTMLElement {
    const row = document.createElement('div')
    row.className = 'message-row user'
    if (view.images.length || view.files.length) {
      const atts = document.createElement('div')
      atts.className = 'user-attachments'
      for (const src of view.images) {
        const img = document.createElement('img')
        img.className = 'user-image'
        img.src = src
        img.alt = 'Attached image'
        atts.append(img)
      }
      for (const name of view.files) atts.append(attachmentChip({ kind: 'text', name }))
      row.append(atts)
    }
    if (view.label) {
      const note = document.createElement('div')
      note.className = 'user-event'
      note.textContent = view.label
      row.append(note)
    }
    if (view.text) {
      const bubble = document.createElement('div')
      bubble.className = 'user-bubble'
      bubble.textContent = view.text
      row.append(bubble)
      const actions = document.createElement('div')
      actions.className = 'message-actions'
      addCopyButton(actions, bubble)
      row.append(actions)
    }
    messagesContainer.append(row)
    return row
  }

  function buildActivity(steps: string[], open: boolean, time?: number): HTMLDetailsElement {
    const details = document.createElement('details')
    details.className = 'activity'
    details.open = open
    const summary = document.createElement('summary')
    summary.append(uiIcon('chevron-right', 14))
    const label = document.createElement('span')
    label.className = 'activity-summary'
    summary.append(label)
    const list = document.createElement('ol')
    list.className = 'activity-list'
    details.append(summary, list)
    for (const step of steps) appendStep(details, step)
    updateActivitySummary(details, open, time)
    return details
  }

  function appendStep(details: HTMLDetailsElement, text: string) {
    const li = document.createElement('li')
    if (text.startsWith('⚠')) li.className = 'warn'
    li.textContent = text.replace(/^⚠\s*/, '')
    details.querySelector('.activity-list')!.append(li)
    details.classList.remove('hidden')
  }

  /** `time` is how long the answer took, once it is there. */
  function updateActivitySummary(details: HTMLDetailsElement, running: boolean, time?: number) {
    const n = details.querySelectorAll('.activity-list li').length
    details.classList.toggle('hidden', n === 0)
    details.classList.toggle('running', running)
    details.querySelector('.activity-summary')!.textContent = running
      ? 'Working on it…'
      : time === undefined ? 'What Bloub did' : workedFor(time)
  }

  function appendAssistantRow(text: string, steps: string[], opts: { running?: boolean; truncated?: boolean; time?: number } = {}): LiveRow {
    const row = document.createElement('div')
    row.className = 'message-row assistant'
    const activity = buildActivity(steps, !!opts.running, opts.time)
    const content = document.createElement('div')
    content.className = 'assistant-content'
    const markdown = createMarkdownStream()
    if (text) {
      markdown.update(text)
      content.append(markdown.root)
    }
    row.append(activity, content)
    if (opts.truncated) appendStopped(row)
    const actions = document.createElement('div')
    actions.className = 'message-actions'
    addCopyButton(actions, content)
    row.append(actions)
    row.classList.toggle('is-empty', !text)
    messagesContainer.append(row)
    return { row, content, markdown, activity }
  }

  function appendStopped(row: HTMLElement) {
    if (row.querySelector('.message-stopped')) return
    const note = document.createElement('div')
    note.className = 'message-stopped'
    note.textContent = 'Stopped. Part of this answer may be missing.'
    const actions = row.querySelector('.message-actions')
    if (actions) actions.before(note)
    else row.append(note)
  }

  function errorCard(message: string, retry: boolean): HTMLElement {
    const info = friendlyError(message)
    const card = document.createElement('div')
    card.className = 'error-notice'
    card.setAttribute('role', 'alert')
    const title = document.createElement('strong')
    title.textContent = info.title
    const hint = document.createElement('p')
    hint.textContent = info.hint
    card.append(title, hint)
    if (info.detail) {
      const detail = document.createElement('details')
      detail.className = 'error-detail'
      const summary = document.createElement('summary')
      summary.append(uiIcon('chevron-right', 14), 'Details')
      const pre = document.createElement('code')
      pre.textContent = info.detail
      detail.append(summary, pre)
      // Kurze Meldungen direkt zeigen — nur lange Texte einklappen.
      detail.open = info.detail.length <= 160
      card.append(detail)
    }
    const buttons = document.createElement('div')
    buttons.className = 'error-actions'
    if (retry) {
      const b = document.createElement('button')
      b.type = 'button'
      b.className = 'error-btn primary'
      b.textContent = 'Retry'
      b.addEventListener('click', () => void retryLast())
      buttons.append(b)
    }
    if (info.fixInSettings) {
      const b = document.createElement('button')
      b.type = 'button'
      b.className = 'error-btn'
      b.textContent = 'Open settings'
      b.addEventListener('click', () => bridge.openSettingsTab?.('connections'))
      buttons.append(b)
    }
    if (buttons.childElementCount) card.append(buttons)
    return card
  }

  /** Nur die letzte Antwort bekommt "Regenerate"/"Retry". */
  function refreshLastTurnActions() {
    messagesContainer.querySelectorAll('.message-retry').forEach((b) => b.remove())
    const rows = messagesContainer.querySelectorAll<HTMLElement>('.message-row')
    const last = rows[rows.length - 1]
    rows.forEach((r) => r.classList.toggle('is-last', r === last))
    if (isGenerating()) return
    if (!last?.classList.contains('assistant') || last.querySelector('.error-notice')) return
    const actions = last.querySelector<HTMLElement>('.message-actions')
    if (actions) addRetryButton(actions, last.classList.contains('is-empty') ? 'Retry' : 'Regenerate')
  }

  /** Right click on a message: the same actions as the buttons below it. */
  attachMenu(messagesContainer, (hit) => {
    const row = hit.closest<HTMLElement>('.message-row')
    if (!row) return null
    const items: MenuItem[] = []
    const selection = window.getSelection()
    const picked = selection && !selection.isCollapsed && row.contains(selection.anchorNode) ? selection.toString() : ''
    if (picked.trim()) {
      items.push({
        label: 'Copy selection',
        icon: 'copy',
        run: () => void navigator.clipboard.writeText(picked).then(() => showToast('Copied.'), () => showToast('Copy failed.'))
      })
    }
    const copy = row.querySelector<HTMLButtonElement>('.message-copy')
    if (copy && !row.classList.contains('is-empty')) items.push({ label: 'Copy message', icon: 'copy', run: () => copy.click() })
    const retry = row.querySelector<HTMLButtonElement>('.message-retry')
    if (retry) items.push({ label: retry.textContent || 'Regenerate', icon: 'retry', run: () => retry.click() })
    return items
  }, 'Message')

  /* -------------------------------------------------- history -> dom */

  function stepsFromRecords(records: ChatRecord[], toolErrors: Set<string>): string[] {
    const steps: string[] = []
    for (const rec of records) {
      for (const tc of rec.toolCalls ?? []) {
        const label = activityLabel(tc.name, tc.argsJson)
        steps.push(tc.id && toolErrors.has(tc.id) ? `⚠ ${label}` : label)
      }
    }
    return steps
  }

  /**
   * Gespeicherte Records als Gespraech rendern: User-Nachricht, gesammelte
   * Arbeitsschritte aus Tool-Calls, finale Antwort. System-Hinweise und
   * Zwischen-Text vor Tool-Calls bleiben unsichtbar (wie im Live-Stream).
   */
  function renderHistory(records: ChatRecord[], liveTail: RunState | undefined) {
    const toolErrors = new Set<string>()
    for (const rec of records) {
      if (rec.role === 'tool' && rec.isError && rec.toolCallId) toolErrors.add(rec.toolCallId)
    }
    let turn: ChatRecord[] = []
    let open = false
    let askedAt = 0
    const flushTurn = (isLast: boolean) => {
      if (!open) return
      const final = turn.find((r) => r.role === 'assistant' && !r.toolCalls?.length)
      const steps = stepsFromRecords(turn, toolErrors)
      const answeredAt = turn.at(-1)?.ts
      const time = askedAt && answeredAt ? answeredAt - askedAt : undefined
      if (isLast && liveTail?.generating) {
        live = appendAssistantRow(liveTail.text, liveTail.steps.length && !liveTail.joined ? liveTail.steps : steps, { running: true })
      } else if (final && (final.content?.trim() || final.truncated)) {
        appendAssistantRow(final.content ?? '', steps, { truncated: !!final.truncated, time })
      } else {
        const row = appendAssistantRow('', steps, { time })
        const missing = document.createElement('div')
        missing.className = 'message-missing'
        missing.textContent = final ? 'Bloub finished without writing an answer.' : 'No answer was received for this message.'
        row.row.querySelector('.message-actions')?.before(missing)
      }
      turn = []
      open = false
    }
    for (const rec of records) {
      if (rec.role === 'user' && !isSystemNote(rec)) {
        flushTurn(false)
        const view = userMessageView(rec)
        const dropped = view.text === DROP_INSPECT_PROMPT
        appendUserRow({
          text: dropped ? '' : view.text,
          files: view.files,
          images: view.images.map((img) => `data:${img.mime};base64,${img.data}`),
          label: dropped ? 'Dropped onto Bloub' : undefined
        })
        open = true
        askedAt = rec.ts ?? 0
      } else if (open) {
        turn.push(rec)
      }
    }
    flushTurn(true)
  }

  /* ------------------------------------------------------------- chats */

  async function switchToChat(chatId: string) {
    const serial = ++switchSerial
    activeChatId = chatId
    await bridge.selectChat?.(chatId)
    const endedBefore = ended
    const chat = await bridge.getChat?.(chatId)
    if (serial !== switchSerial) return
    if (chat?.busy && ended === endedBefore && (!isGenerating(chatId) || run(chatId)?.joined)) {
      const question = chat.records.filter((r) => r.role === 'user' && !isSystemNote(r)).at(-1)
      Object.assign(ensureRun(chatId), { generating: true, working: true, joined: true, startedAt: question?.ts ?? Date.now() })
    }
    currentChatTitleText.textContent = chatName({ title: chat?.title || 'New Chat' })
    cancelRename()
    live = null
    messagesContainer.replaceChildren()
    const r = run(chatId)
    renderHistory(chat?.records ?? [], r)
    if (r?.generating && !live) {
      // Turn laeuft, aber der User-Record ist noch nicht gespeichert
      live = appendAssistantRow(r.text, r.steps, { running: true })
    }
    showConversation(messagesContainer.childElementCount > 0)
    stickToBottom = true
    setGenerating(isGenerating(chatId))
    refreshLastTurnActions()
    scrollToBottom(true)
    void refreshHistory(historySearchInput.value)
    void refreshWelcome()
  }

  async function startNewChat() {
    const session = await bridge.newChat?.()
    if (session) {
      await switchToChat(session.id)
      closeDrawer()
      input.focus()
    }
  }
  $('new-chat-btn').addEventListener('click', () => void startNewChat())

  /* ------------------------------------------------------------- rename */

  function beginRename() {
    currentChatTitle.classList.add('hidden')
    renameChatInput.classList.remove('hidden')
    // A chat without a title shows its first message, which can be longer than a name.
    renameChatInput.value = renameChatInput.defaultValue = (currentChatTitleText.textContent ?? '').slice(0, renameChatInput.maxLength).trim()
    renameChatInput.focus()
    renameChatInput.select()
  }
  function cancelRename() {
    renameChatInput.classList.add('hidden')
    currentChatTitle.classList.remove('hidden')
  }
  currentChatTitle.addEventListener('click', beginRename)
  renameChatInput.addEventListener('blur', () => {
    if (renameChatInput.classList.contains('hidden')) return
    const title = renameChatInput.value.trim()
    cancelRename()
    if (title && title !== renameChatInput.defaultValue) {
      currentChatTitleText.textContent = title
      void bridge.renameChat?.(activeChatId, title)?.then(() => refreshHistory(historySearchInput.value))
    }
  })
  renameChatInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      renameChatInput.blur()
    } else if (e.key === 'Escape') {
      e.stopPropagation()
      cancelRename()
      currentChatTitle.focus()
    }
  })

  /* ------------------------------------------------------- chat list */

  function dateGroup(ts: number): string {
    const d = new Date(ts)
    const today = new Date()
    const startOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime()
    const day = 24 * 60 * 60 * 1000
    if (ts >= startOfToday) return 'Today'
    if (ts >= startOfToday - day) return 'Yesterday'
    if (ts >= startOfToday - 7 * day) return 'Previous 7 days'
    if (ts >= startOfToday - 30 * day) return 'Previous 30 days'
    return d.toLocaleDateString('en-US', { month: 'long', year: 'numeric' })
  }

  const timeOfDay = (ts: number) => new Date(ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })

  /** A chat without a title goes by what it began with. */
  function chatName(chat: { title: string; firstMessage?: string }): string {
    if (chat.title !== 'New Chat') return chat.title
    if (!chat.firstMessage) return 'New chat'
    // The app hands over the first 100 letters. From there on it is only the beginning.
    const text = chat.firstMessage.replace(/\s+/g, ' ').trim()
    return chat.firstMessage.length < 100 ? text : `${text.slice(0, 99).trimEnd()}…`
  }

  function shortDate(ts: number): string {
    const group = dateGroup(ts)
    if (group === 'Today') return timeOfDay(ts)
    if (group === 'Yesterday') return 'Yesterday'
    return new Date(ts).toLocaleDateString('en-US', { day: 'numeric', month: 'short' })
  }

  let historyRefreshSerial = 0
  /** Someone is typing a new name into the list. It must not be built anew meanwhile. */
  let renamingInList = false
  async function refreshHistory(filter = '') {
    if (!bridge.listChats) return
    const serial = ++historyRefreshSerial
    const query = filter.trim()
    const allChats = await bridge.listChats()
    const items = query && bridge.searchChats ? await bridge.searchChats(query) : allChats
    if (serial !== historyRefreshSerial) return
    renderRecents(allChats)
    const current = allChats.find((c) => c.id === activeChatId)
    if (current && currentChatTitleText.textContent !== chatName(current)) currentChatTitleText.textContent = chatName(current)
    // Zugeklappt sieht niemand die Liste; openDrawer() laedt sie frisch.
    if (!drawerOpen() || renamingInList) return

    const nodes: HTMLElement[] = []
    if (items.length === 0) {
      const empty = document.createElement('p')
      empty.className = 'history-empty'
      empty.textContent = query ? `No chats match “${query}”.` : 'No chats yet. Your conversations will show up here.'
      nodes.push(empty)
    }
    let group = ''
    for (const chat of items) {
      const ts = chat.updatedAt || chat.createdAt || 0
      const g = query ? 'Results' : dateGroup(ts)
      if (g !== group) {
        group = g
        const h = document.createElement('div')
        h.className = 'history-group'
        h.textContent = g
        nodes.push(h)
      }
      const name = chatName(chat)
      // Where the words were found, unless the name shows them. A row has room for about 28 letters.
      const line = ('snippet' in chat && chat.snippet) || ''
      const at = name.toLowerCase().indexOf(query.toLowerCase())
      const inName = at >= 0 && (at + query.length <= 28 || line.startsWith('Title: '))
      nodes.push(historyItem(chat.id, name, inName ? '' : line.replace(/^Title: /, ''), g === 'Yesterday' ? timeOfDay(ts) : shortDate(ts)))
    }
    // An open menu belongs to a row that is about to go.
    closeMenu()
    resize(historyDrawer, () => historyList.replaceChildren(...nodes))
  }

  function historyItem(id: string, title: string, found: string, when: string): HTMLElement {
    const item = document.createElement('div')
    item.className = `history-item${id === activeChatId ? ' active' : ''}`
    const content = document.createElement('div')
    content.className = 'history-item-content'
    content.tabIndex = 0
    content.setAttribute('role', 'button')
    content.setAttribute('aria-label', title)
    const titleEl = document.createElement('span')
    titleEl.className = 'history-item-title'
    titleEl.textContent = title
    content.append(titleEl)
    if (found) {
      const meta = document.createElement('span')
      meta.className = 'history-item-meta'
      meta.textContent = found.replace(/\s+/g, ' ')
      content.append(meta)
    }
    const open = () => {
      void switchToChat(id)
      closeDrawer()
    }
    // Ganze Zeile klickbar — ausser Menue und Umbenennen-Feld
    item.addEventListener('click', (e) => {
      if (!(e.target as Element).closest('.more, .history-rename')) open()
    })
    content.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open() }
      else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        const all = Array.from(historyList.querySelectorAll<HTMLElement>('.history-item-content'))
        const next = all[all.indexOf(content) + (e.key === 'ArrowDown' ? 1 : -1)]
        if (next) next.focus()
        else if (e.key === 'ArrowUp') historySearchInput.focus()
      }
    })

    const side = document.createElement('div')
    side.className = 'history-item-side'
    const time = document.createElement('span')
    time.className = 'history-item-time'
    time.textContent = when
    const more = document.createElement('button')
    more.type = 'button'
    more.className = 'item-action-btn more'
    more.title = 'Manage chat'
    more.setAttribute('aria-label', `Manage chat “${title}”`)
    more.setAttribute('aria-expanded', 'false')
    more.setAttribute('aria-haspopup', 'menu')
    more.append(uiIcon('more'))
    const items = () => chatMenu(id, title, { open, rename: () => renameInList(item, titleEl, id, title) })
    more.addEventListener('click', (e) => {
      e.stopPropagation()
      openMenu(items(), more, 'Chat', item)
    })
    attachMenu(item, (hit) => (hit.closest('.history-rename') ? null : items()), 'Chat')
    side.append(time, more)
    item.append(content, side)
    return item
  }

  /** Everything you can do with a chat. Used by the list, the recent chats and the title. */
  function chatMenu(id: string, title: string, on: { open?: () => void; rename: () => void }): MenuItem[] {
    const items: MenuItem[] = []
    if (on.open && id !== activeChatId) items.push({ label: 'Open', icon: 'open', id: 'open', run: on.open })
    items.push(
      { label: 'Rename', icon: 'edit', id: 'rename', run: on.rename },
      { label: 'Regenerate title', icon: 'sparkle', id: 'regen-title', run: () => void regenerateTitle(id) },
      { label: 'Archive', icon: 'archive', id: 'archive', run: () => void archiveChat(id) },
      { label: 'Delete…', icon: 'trash', id: 'delete', danger: true, run: () => void deleteChat(id, title) }
    )
    return items
  }

  async function regenerateTitle(id: string) {
    const fresh = await bridge.regenerateChatTitle?.(id)
    if (fresh && id === activeChatId) currentChatTitleText.textContent = fresh
    void refreshHistory(historySearchInput.value)
  }

  async function archiveChat(id: string) {
    await bridge.archiveChat?.(id)
    showToast('Chat archived.')
    if (id === activeChatId) await startNewChat()
    else void refreshHistory(historySearchInput.value)
  }

  async function deleteChat(id: string, title: string) {
    dialogOpen = true
    const yes = await confirmDialog({
      title: 'Delete this chat?',
      message: `“${title}” will be deleted permanently. This can't be undone.`,
      okLabel: 'Delete',
      danger: true
    })
    // The Esc or Enter that closes the dialog must not reach the drawer or a running answer.
    setTimeout(() => { dialogOpen = false })
    if (!yes) return
    if (isGenerating(id)) bridge.abortChat?.(id)
    await bridge.deleteChat?.(id)
    runs.delete(id)
    showToast('Chat deleted.')
    if (id === activeChatId) await switchToChat((await bridge.getActiveChat?.()) || 'default')
    else void refreshHistory(historySearchInput.value)
  }

  // The title belongs to the open chat, so it offers the same actions.
  attachMenu(currentChatTitle, () => chatMenu(activeChatId, currentChatTitleText.textContent ?? '', { rename: beginRename }), 'Chat')

  function renameInList(item: HTMLElement, titleEl: HTMLElement, id: string, title: string) {
    const field = document.createElement('input')
    field.type = 'text'
    field.className = 'history-rename'
    field.maxLength = 60
    field.value = field.defaultValue = title.slice(0, 60).trim()
    field.spellcheck = false
    field.setAttribute('aria-label', 'Chat name')
    titleEl.replaceWith(field)
    field.focus()
    field.select()
    let done = false
    const finish = async (save: boolean) => {
      if (done) return
      done = true
      renamingInList = false
      const next = field.value.trim()
      if (save && next && next !== field.defaultValue) {
        await bridge.renameChat?.(id, next)
        if (id === activeChatId) currentChatTitleText.textContent = next
      }
      void refreshHistory(historySearchInput.value)
    }
    field.addEventListener('click', (e) => e.stopPropagation())
    field.addEventListener('keydown', (e) => {
      e.stopPropagation()
      if (e.key === 'Enter') { e.preventDefault(); void finish(true) }
      else if (e.key === 'Escape') void finish(false)
    })
    field.addEventListener('blur', () => void finish(true))
    item.classList.add('renaming')
    // Without the focus the field would never be left, and the list would wait for ever.
    renamingInList = document.activeElement === field
  }

  function renderRecents(allChats: ChatSummary[]) {
    const recents = allChats.filter((c) => c.id !== activeChatId).slice(0, 3)
    recentBox.classList.toggle('hidden', recents.length === 0)
    recentChatsList.replaceChildren(
      ...recents.map((c) => {
        const chip = document.createElement('button')
        chip.type = 'button'
        chip.className = 'recent-chat-chip'
        const title = document.createElement('div')
        title.className = 'recent-chat-chip-title'
        title.textContent = chatName(c)
        const date = document.createElement('span')
        date.className = 'recent-chat-chip-date'
        date.textContent = shortDate(c.updatedAt || c.createdAt || 0)
        chip.append(title, date)
        const open = () => void switchToChat(c.id)
        chip.addEventListener('click', open)
        const rename = () => void switchToChat(c.id).then(beginRename)
        attachMenu(chip, () => chatMenu(c.id, chatName(c), { open, rename }), 'Chat')
        return chip
      })
    )
  }

  /* ------------------------------------------------------ generating */

  function renderWorkingIndicator() {
    const r = run()
    const visible = !!r?.generating && !!r.working
    workingIndicator.classList.toggle('hidden', !visible)
    const label = r?.status || r?.steps[r.steps.length - 1]?.replace(/^⚠\s*/, '') || 'Thinking…'
    // Laeuft bei jedem Token mit: nur anfassen, was sich wirklich aendert.
    if (workingText.textContent !== label) workingText.textContent = label
    // Appending it again would restart its fade.
    if (messagesContainer.lastElementChild !== workingIndicator) messagesContainer.append(workingIndicator)
    if (visible) {
      showConversation(true)
      scrollToBottom()
    }
  }

  function setGenerating(generating: boolean) {
    renderWorkingIndicator()
    sendIcon.classList.toggle('hidden', generating)
    stopIcon.classList.toggle('hidden', !generating)
    sendBtn.classList.toggle('stop', generating)
    sendBtn.title = generating ? 'Stop generating' : 'Send'
    sendBtn.setAttribute('aria-label', sendBtn.title)
    updateSend()
    updateComposerHint()
  }

  /** Laufende Antwort auf den Stand von `text` bringen. */
  function setLiveText(row: LiveRow, text: string) {
    if (!text) {
      row.content.replaceChildren()
      return
    }
    if (row.markdown.root.parentNode !== row.content) row.content.replaceChildren(row.markdown.root)
    row.markdown.update(text)
  }

  function renderLiveText() {
    renderQueued = false
    clearTimeout(hiddenRenderTimer)
    hiddenRenderTimer = undefined
    const r = run()
    if (!live || !r) return
    setLiveText(live, r.text)
    live.row.classList.toggle('is-empty', !r.text)
    scrollToBottom()
  }

  function scheduleLiveRender() {
    // Erstes Token sofort zeigen.
    if (!live?.content.childElementCount) return renderLiveText()
    if (document.visibilityState === 'hidden') {
      // Versteckte Fenster bekommen keine Animation-Frames: ab und zu per Timer nachziehen.
      hiddenRenderTimer ??= setTimeout(renderLiveText, HIDDEN_RENDER_MS)
      return
    }
    if (renderQueued) return
    renderQueued = true
    requestAnimationFrame(renderLiveText)
  }

  function finishLiveRow(opts: { truncated?: boolean; error?: string }) {
    if (!live) return
    const r = run()
    if (r) setLiveText(live, r.text)
    live.row.classList.toggle('is-empty', !live.content.textContent?.trim())
    updateActivitySummary(live.activity, false, r && Date.now() - r.startedAt)
    live.activity.open = false
    if (opts.truncated) appendStopped(live.row)
    if (opts.error !== undefined) live.row.querySelector('.message-actions')?.before(errorCard(opts.error, true))
    live = null
  }

  function startLiveTurn(chatId: string, selfSent: boolean, joined = false) {
    const r = ensureRun(chatId)
    Object.assign(r, { generating: true, working: true, text: '', status: '', steps: [], startedAt: Date.now(), joined, selfSent })
    if (chatId === activeChatId) {
      live = appendAssistantRow('', [], { running: true })
      showConversation(true)
      setGenerating(true)
      refreshLastTurnActions()
      scrollToBottom(true)
    }
  }

  function stopGenerating() {
    const chatId = activeChatId
    if (!isGenerating(chatId)) return
    bridge.abortChat?.(chatId)
    const r = ensureRun(chatId)
    r.generating = false
    finishLiveRow({ truncated: true })
    setGenerating(false)
    scrollToBottom()
  }

  async function send() {
    if (input.closest('.composer-pill')?.classList.contains('dictating')) return
    if (isGenerating()) return
    const text = input.value.trim()
    if (!text && pending.length === 0) return

    const attachments = pending
    pending = []
    renderAttachmentTray()
    input.value = ''
    refreshComposerLayout()

    appendUserRow({
      text,
      files: attachments.filter((a) => !a.preview).map((a) => a.chip.name),
      images: attachments.filter((a) => a.preview).map((a) => a.preview!)
    })
    const chatId = activeChatId
    startLiveTurn(chatId, true)
    try {
      await bridge.sendChat?.({
        text,
        attachmentIds: attachments.map((a) => a.chip.id).filter((id): id is string => !!id),
        chatId
      })
    } catch (err) {
      handleError(chatId, `Failed to send: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  async function retryLast() {
    const chatId = activeChatId
    if (isGenerating(chatId)) return
    // Alles nach der letzten User-Nachricht verwerfen; die Nachricht selbst bleibt stehen.
    const rows = Array.from(messagesContainer.querySelectorAll<HTMLElement>('.message-row'))
    const lastUser = rows.map((r) => r.classList.contains('user')).lastIndexOf(true)
    if (lastUser < 0) return
    rows.slice(lastUser + 1).forEach((r) => r.remove())
    startLiveTurn(chatId, true)
    try {
      const ok = await bridge.retryChat?.(chatId)
      if (!ok && isGenerating(chatId)) handleError(chatId, 'Could not retry this message.')
    } catch (err) {
      handleError(chatId, err instanceof Error ? err.message : String(err))
    }
  }

  function handleError(chatId: string, message: string) {
    const r = ensureRun(chatId)
    r.generating = false
    ended++
    r.selfSent = false
    if (chatId !== activeChatId) return
    if (!live) live = appendAssistantRow('', [], { running: false })
    finishLiveRow({ error: message })
    setGenerating(false)
    scrollToBottom()
  }

  /* -------------------------------------------------------- dictation */

  const dictation = initDictation(bridge, input, composerMicBtn, send, () => activeChatId)
  bridge.onPttStart?.(() => {
    if (document.hasFocus()) void dictation.start()
  })
  bridge.onPttEnd?.(() => {
    if (dictation.isRecording) dictation.stop()
  })

  /* ---------------------------------------------------------- shortcuts */

  document.addEventListener('keydown', (e) => {
    const mod = e.ctrlKey || e.metaKey
    if (mod && !e.shiftKey && e.key.toLowerCase() === 'n') {
      e.preventDefault()
      void startNewChat()
    } else if (mod && !e.shiftKey && e.key.toLowerCase() === 'k') {
      e.preventDefault()
      if (drawerOpen() && document.activeElement === historySearchInput) closeDrawer()
      else openDrawer()
    } else if (e.key === 'Escape' && !e.defaultPrevented) {
      // Esc in Menues, Umbenennen oder Dialogen schliesst nur diese selbst.
      if (dialogOpen || document.querySelector('.k-overlay:not(.leaving)')) return
      if ((e.target as Element | null)?.closest?.('.model-selector, .history-rename, #rename-chat-input')) return
      if (drawerOpen()) {
        closeDrawer()
      } else if (isGenerating()) {
        stopGenerating()
      }
    }
  })

  /* ------------------------------------------------------- ipc events */

  bridge.onChatEvent?.((ev: ChatEvent) => {
    const chatId = ev.chatId || activeChatId
    const active = chatId === activeChatId

    switch (ev.type) {
      case 'accepted': {
        const r = ensureRun(chatId)
        if (!r.selfSent) {
          // From elsewhere: the bar under Bloub, dropped files or a check-in. It replaces what runs here.
          if (active) {
            if (r.generating) finishLiveRow({ truncated: true })
            if (ev.chipText) appendUserRow({ text: ev.chipText, files: [], images: [] })
            else if (ev.attachments?.length) appendUserRow({ text: '', files: [], images: [], label: 'Dropped onto Bloub' })
            else appendUserRow({ text: '', files: [], images: [], label: 'Bloub checked in on its own' })
          }
          startLiveTurn(chatId, false)
        } else {
          // The echo of a message sent here. The next one may come from elsewhere.
          r.selfSent = false
          r.generating = true
          r.working = true
          if (active) setGenerating(true)
        }
        break
      }
      case 'status':
      case 'tools': {
        const r = ensureRun(chatId)
        if (!r.generating) startLiveTurn(chatId, false, true)
        r.working = true
        r.status = ev.type === 'status' ? ev.text : ''
        if (active) setGenerating(true)
        break
      }
      case 'note': {
        const r = ensureRun(chatId)
        r.steps.push(ev.text)
        r.status = ''
        if (active && live) {
          appendStep(live.activity, ev.text)
          updateActivitySummary(live.activity, true)
          renderWorkingIndicator()
        }
        break
      }
      case 'clear': {
        const r = ensureRun(chatId)
        r.text = ''
        r.working = true
        if (active) {
          if (live) {
            live.content.replaceChildren()
            live.row.classList.add('is-empty')
          }
          renderWorkingIndicator()
        }
        break
      }
      case 'token': {
        const r = ensureRun(chatId)
        if (!r.generating) startLiveTurn(chatId, false, true)
        r.working = false
        r.status = ''
        r.text += ev.text
        if (active) {
          // Tokens koennen vor dem accepted-Echo ankommen: Platzhalter bei Bedarf anlegen.
          if (!live) live = appendAssistantRow('', r.steps, { running: true })
          renderWorkingIndicator()
          scheduleLiveRender()
        }
        break
      }
      case 'title':
        if (ev.title) {
          if (active) currentChatTitleText.textContent = ev.title
          void refreshHistory(historySearchInput.value)
        }
        break
      case 'done': {
        const r = ensureRun(chatId)
        const wasGenerating = r.generating
        r.generating = false
        r.selfSent = false
        ended++
        const finish = () => {
          if (chatId === activeChatId) {
            if (wasGenerating) finishLiveRow({ truncated: ev.truncated })
            setGenerating(false)
            refreshLastTurnActions()
            scrollToBottom()
            void refreshHistory(historySearchInput.value)
          }
          runs.delete(chatId)
        }
        if (active && r.joined && bridge.getChat) {
          void bridge.getChat(chatId).then((chat) => {
            r.text = chat?.records.at(-1)?.content || r.text
          }).finally(finish)
        } else finish()
        break
      }
      case 'error':
        handleError(chatId, ev.message)
        if (active) refreshLastTurnActions()
        break
      case 'archived':
        // Settings "Archive current chat": den frischen aktiven Chat zeigen
        runs.delete(activeChatId)
        void bridge.getActiveChat?.().then((id) => switchToChat(id || 'default'))
        break
      default:
        // 'attachments' belongs to the bar under Bloub
        break
    }
  })

  // Start with active chat
  void bridge.getActiveChat?.()
    .then((id) => switchToChat(id || 'default'))
    .catch(() => switchToChat('default'))
    .then(() => bridge.chatReady?.())
  updateComposerHint()
  input.focus()
}

if (typeof document !== 'undefined' && document.getElementById('standalone-chat')) {
  initStandaloneChat()
}
