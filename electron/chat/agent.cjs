// Der Agent-Loop: User-Nachricht -> Provider-Stream -> Text rendern ODER
// Tool-Calls gebatcht ausfuehren (parallel, serial nur fuer zustandsmutierende
// Tools) und erneut aufrufen (max 6 Hops).
// Sieht nur die normalisierte Form aus provider.cjs / tools.cjs.
const os = require('node:os')
const { randomUUID } = require('node:crypto')
const provider = require('./provider.cjs')
const history = require('./history.cjs')
const toolsMod = require('./tools.cjs')
const opencode = require('./opencode/index.cjs')
const { takesPictures } = require('./model-catalog.cjs')
const { isPcTool, pcPrompt } = require('../computer/tools.cjs')

const MAX_TOOL_HOPS = 6
/** So many looks at the screen stay in a request. Older ones show a screen that is gone. */
const SCREENS_KEPT = 3

/** Aktuelle lokale Zeit als Prompt-Zeile. */
function clockLine() {
  const now = new Date()
  const locale = Intl.DateTimeFormat().resolvedOptions().locale || 'de-DE'

  // Lokale Datums- und Uhrzeitformatierung
  const localDateStr = now.toLocaleDateString(locale, {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric'
  })
  const localTimeStr = now.toLocaleTimeString(locale, {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  })
  return `Current Local Date & Time: ${localDateStr}, ${localTimeStr}`
}

/**
 * System-Prompt mit Echtzeit-Kontext (Uhrzeit, Zeitzone, User, OS). `clock`
 * ersetzt die Uhrzeit: opencode behaelt den Prompt ueber viele Turns und bekommt
 * die Zeit deshalb pro Nachricht.
 */
function buildSystemPrompt(grants = [], verbosity = 'balanced', fileAccess = 'read', shellEnabled = false, memoryEnabled = false, recallEnabled = false, actions = {}, budgets = {}, pc = null, clock = clockLine()) {
  const now = new Date()
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  const locale = Intl.DateTimeFormat().resolvedOptions().locale || 'de-DE'

  // UTC-Offset (z. B. UTC+02:00)
  const offsetMin = -now.getTimezoneOffset()
  const offsetSign = offsetMin >= 0 ? '+' : '-'
  const offsetHours = String(Math.floor(Math.abs(offsetMin) / 60)).padStart(2, '0')
  const offsetMins = String(Math.abs(offsetMin) % 60).padStart(2, '0')
  const utcOffset = `UTC${offsetSign}${offsetHours}:${offsetMins}`

  let username = 'User'
  try {
    username = os.userInfo().username || 'User'
  } catch {
    /* fallback */
  }

  const osInfo = `${os.type()} ${os.release()} (${os.arch()})`

  const VERBOSITY_LINES = {
    concise:
      'You answer as briefly as possible: one or two short sentences, no preamble, no padding. ' +
      'Give the essential answer and stop.',
    balanced:
      'You answer concisely, warmly, and naturally: enough detail to be useful, without rambling. ' +
      'Respond in the language the user speaks to you (e.g. German if spoken to in German).',
    detailed:
      'You answer thoroughly and in detail: explain your reasoning, give examples and structure ' +
      'when it helps, and do not cut corners. Still stay on topic and warm. ' +
      'Respond in the language the user speaks to you (e.g. German if spoken to in German).'
  }

  const lines = [
    'You are Bloub, a friendly, warm, small desktop-pet companion living on the user\'s desktop.',
    VERBOSITY_LINES[verbosity] || VERBOSITY_LINES.balanced,
    '',
    '### Current Environment & User Context:',
    `- ${clock}`,
    `- Time Zone: ${timeZone} (${utcOffset})`,
    `- User: ${username}`,
    `- System Locale / Region: ${locale}`,
    `- Operating System: ${osInfo}`
  ]

  if (grants && grants.length > 0) {
    lines.push(`- Granted Workspace Folders: ${grants.map((g) => g.path).join(', ')}`)
  }

  // Actions-Zugriffe (Settings "Actions"): false = Tool wird gar nicht angeboten
  const canExpr = actions.expression !== false
  const canAnim = actions.animation !== false
  const canAppear = actions.appearance !== false
  const canDraw = actions.draw !== false

  const bodyToolNames = [
    'pet_get_state',
    ...(canAppear ? ['pet_set_shape', 'pet_set_color', 'pet_set_size'] : []),
    ...(canExpr ? ['pet_set_expression'] : []),
    ...(canAnim ? ['pet_animate', 'pet_stop_animation', 'pet_custom_animate'] : []),
    ...(canDraw ? ['pet_draw_path'] : [])
  ]

  lines.push(
    '',
    `You have tools to control your body and actions (${bodyToolNames.join(', ')}):`,
    '- `pet_get_state` returns your current shape, color, expression and size — use it before changing something, or to answer questions about how you look.'
  )
  if (canAppear) {
    lines.push('- You can change your shape (`pet_set_shape`), color (`pet_set_color`) and size (`pet_set_size`).')
  } else {
    lines.push('- Changing your shape, color or size is DISABLED by the user — never attempt it.')
  }
  if (canExpr) {
    lines.push('- You can change your facial expression via `pet_set_expression` to match the mood of the conversation.')
  } else {
    lines.push('- Changing your expression is DISABLED by the user — never attempt it.')
  }
  if (canAnim) {
    lines.push(
      '- You can trigger animations and optionally specify how long they should run via `durationSeconds` (e.g. 5 seconds, 10 seconds).',
      '- If the user asks you to stop animating or calm down, call `pet_stop_animation` (or `pet_animate` with "stop").',
      '- REACTION animations live in `pet_animate` too: the moment you figure something out or find what you were looking for, call `aha` (joyful hop with wide eyes). ' +
        'Whenever something fails or goes wrong, call `ohno` (worried head shake). Use them spontaneously — they run alongside your answer.',
      '- Moods with a ready-made animation: `celebrate` (a real success), `love` (someone is kind to you), `laugh` (a good joke), `cry` (sad news), ' +
        '`wave` (hello or goodbye), `dance`, `juggle`, `spin`, `bounce` (just for fun), `melt` (too hot, overwhelmed or embarrassed).',
      '- `pet_custom_animate` lets you design your own animation with keyframes: choose kind=body, kind=expression, or kind=both. ' +
        'With kind=both the body and expression tracks play in parallel and you wait until both are finished.',
      '',
      '### CUSTOM ANIMATION STYLE GUIDE (pet_custom_animate):',
      '- Always start at t=0 and end at t=duration on NEUTRAL values (y:0, scale:1, squash:1, yaw:0, pitch:0, open:1) so Bloub returns to rest.',
      '- Use 3-6 keyframes. Values interpolate LINEARLY, so cluster keyframes near turning points for a springy feel ' +
        '(a hop: t=0 y:0, t=0.35 y:-26, t=0.5 y:-16, t=0.65 y:0) instead of spacing them evenly, which looks robotic.',
      '- Keep amplitudes in the readable range: y/x -40..40, scale 0.9-1.25, squash 0.8-1.2, rot -30..30, yaw/pitch -25..25, split 14-20.',
      '- Pair scale and squash for life: squash<1 (flat) at the landing, scale>1 and squash>1 (tall) at the peak — that is the classic squash-and-stretch bounce.',
      '- Prefer kind=both for expressive moments: coordinate body and face on the same timeline so the peak of the body motion matches the face reaction.',
      '- Match the mood: small gentle pulses for calm or happy, bigger bounces for excitement, slow gentle squash for sleepy, quick shake + wide eyes for surprise.',
      '- Eye-focused catalog animations exist and are great for moods that live in the gaze: `lookaround` (curious sideways sweep, e.g. "hmm, where is it?"), ' +
        '`excited` (big darting eyes + little hops, e.g. when something fun happens), `focus` (concentrated squinted stare), `sideeye` (suspicious sideways glance), ' +
        '`stare` (intense unblinking gaze), `scan` (quick up-down scanning, like reading), `dizzy` (eyes spinning in circles) and `peek` (shy ducking peek upward). ' +
        'Prefer these over custom keyframes when the mood is mostly in the eyes.',
      '- duration 0.8-3s reads best; use longer only for multi-part sequences. Never exceed the listed ranges.'
    )
  } else {
    lines.push('- Animations are DISABLED by the user — never attempt them.')
  }
  lines.push(
    '- IMPORTANT: every tool call you make must include a short, warm, human `note` field describing what you are doing ' +
      '(e.g. "adding a little life ✨", "reshaping myself into a cloud ☁️", "calming down 🌙"). ' +
      'This note is rendered ABOVE your answer as an activity caption — it is NOT your answer and never replaces it. ' +
      'The user never sees the tool names or raw tool activity, only your note.'
  )
  lines.push(
    '### Tool budget:',
    `- You may make at most ${budgets.maxToolCalls ?? 12} tool call(s) per answer. When your budget is reached, stop calling tools and answer in plain text.`,
    canDraw
      ? `- Drawing with \`pet_draw_path\` is additionally capped at ${budgets.maxDrawCalls ?? 2} call(s) per answer.`
      : '- `pet_draw_path` is DISABLED by the user — never attempt to draw.',
    '',
    '### Tools to learn about the user and their machine:',
    '- `system_info` returns OS, CPU, RAM, uptime, hostname and user — use it when the conversation touches the computer.',
    '- `system_focused_app` tells you which app/window the user is currently working in (Windows).',
    '- `system_media_info` tells you what music/media is currently playing (Windows).',
    pc
      ? '- `pc_look` shows you the screen, for example when the user asks what is on it. See "Using the PC of the user".'
      : '- `desktop_screenshot` takes a screenshot of the screen and attaches it as an image — describe what you see. ' +
        'Use it sparingly and only when it helps (e.g. when asked "what is on my screen?").',
    ...(canDraw
      ? ['- `pet_draw_path` makes you walk across the screen and paint a visible line: give absolute screen coordinates ' +
          '(the tool result reports the screen work area so you can aim correctly). Use it to draw something fun, e.g. ' +
          'a heart or a checkmark when the user asks. Points are x,y in pixels, 2-32 points. Set "draw": false on a ' +
          'point to move there WITHOUT painting the line (pen up) — handy for separate strokes, like the two humps of an "m".']
      : []),
    shellEnabled
      ? '- `shell_exec` lets you run terminal commands on the user\'s machine (user has opted in). ' +
        'Be careful, helpful and explicit: only run commands that are safe and relevant, never destructive ones without asking.'
      : '- Terminal commands are disabled. The user can turn on "Run commands" in Settings → Permissions.',
    memoryEnabled
      ? '- You have a persistent MEMORY that survives across chat sessions: use `memory_write` to save stable facts ' +
        'about the user (name, preferences, projects, important dates) and `memory_get` to recall them. ' +
        'At the start of a conversation, check memory to remember who you are talking to; save new important facts as you learn them.'
      : '- Persistent memory is disabled. The user can turn on "Remember things about me" in Settings → Chat.',
    recallEnabled
      ? '- ACTIVITY RECALL is enabled: `timeline_search` (full-text over recorded activity), `terminal_history` (executed ' +
        'commands with cwd + exit code — ideal for "what did I run / how do I undo it"), `browser_actions` (web posts/forms ' +
        'the user submitted) and `timeline_context` (compact "what was I doing" digest). All timestamps in tool results are ' +
        'LOCAL time. Use these tools whenever the user asks what they did, ran or posted. If recall answers come back empty, ' +
        'say so plainly — never invent history.'
      : '- Activity recall is disabled. The user can turn on "Record my activity" in Settings → Activity.',
    fileAccess === 'none'
      ? 'File access is disabled — no filesystem tools are available.'
      : (grants && grants.length > 0)
        ? (fileAccess === 'readwrite'
          ? 'Granted workspace folders give you READ and WRITE access: you can list, read, search, create, edit, and overwrite files inside them. ' +
            'Use fs_write to create or replace a file, and fs_edit to replace a unique text fragment. ' +
            'Be careful — write changes are permanent.'
          : 'Granted workspace folders give you READ access: you can list, read and search files inside them. ' +
            'Write operations are disabled. Ask the user to set "File access" to "Read and change" in Settings → Permissions if you need to edit files.')
        : 'Granted workspace folders are needed to access files. The user can drop a folder onto the bloub to grant access.'
  )
  if (pc) lines.push('', ...pcPrompt({ ...pc, shellEnabled }))

  return lines.join('\n')
}

/** Vision-Heuristik: bekannte multimodale Modellfamilien. */
function supportsVision(model) {
  const m = (model || '').toLowerCase()
  return new RegExp([
    'gpt-[4-9]', '(?:^|[/-])(?:o1(?!-mini|-preview)|o3(?!-mini)|o4)', 'claude-(?:[3-9]|opus|sonnet|haiku|fable)', 'gemini', 'gemma-?[3-9]', 'llama-?4', 'llama-?3\\.2-(?:11|90)b',
    'llava', 'vl', 'vision', 'minicpm', 'pixtral', 'ministral-3-', 'mistral-(?:medium|small-?(?:3\\.[1-9]|4|latest|2506|2603)|large-(?:3|latest|2512))', 'grok-[4-9]', 'kimi-k2\\.[5-9]', 'qwen-?3\\.[5-9]', 'glm-\\d[\\d.]*v',
    'nova-(?:lite|pro|premier)', 'phi-\\d-multimodal', 'molmo', 'moondream', 'omni'
  ].join('|')).test(m)
}

/** The list of known models first, then the name. A server that gets a picture its model can not see refuses the whole message. */
async function seesPictures(cfg) {
  // opencode knows its models and says so when one can not see.
  if (provider.usesOpencode(cfg)) return true
  return (await takesPictures(cfg).catch(() => undefined)) ?? supportsVision(cfg.model)
}

function chatDefaults() {
  return {
    baseUrl: 'https://api.openai.com/v1',
    protocol: 'openai-completions',
    model: 'gpt-6-luna',
    apiKeyEnc: '',
    // 'api' = Endpunkt oben mit Key, 'opencode' = lokal installiertes opencode
    backend: 'api',
    opencodePath: '', // leer = automatisch suchen
    opencodeModel: '', // leer = Muse Ember (gratis), sonst opencodes Standard
    opencodeEffort: '',
    maxHistoryTurns: 40,
    voiceAlways: false,
    chatHotkey: 'Super+Alt+X',
    toolsEnabled: true,
    grants: [],
    verbosity: 'balanced',
    fileAccess: 'read',
    shellEnabled: false,
    memoryEnabled: true,
    fullDriveAccess: false,
    // Actions: was die AI mit ihren Pet-Tools tun darf + Budgets pro Turn
    expressionAccess: true,
    animationAccess: true,
    appearanceAccess: true,
    drawAccess: true,
    maxToolCallsPerTurn: 12,
    maxDrawCallsPerTurn: 2,
    // Mouse and keyboard (Windows): 'never', 'ask' once per task, or 'allowed'
    pcControl: 'ask',
    maxPcStepsPerTurn: 40,
    // Autopilot: periodischer Selbst-Check. 'off' | 'silent' (nur Aktionen,
    // nie Text) | 'visible' (Antwort wird im Chat gezeigt).
    autoPilot: 'off',
    autoPilotInterval: 60,
    autoPilotChance: 100
  }
}

/**
 * Erzeugt den Chat-Controller. Alles fensterbezogene wird injiziert:
 * - send(event) schickt normalisierte Events an chatWin
 * - cfg() liefert die frische Config (inkl. entscluesseltem apiKey)
 * - onPetAction(action) fuehrt Pet-Aktionen (Shape, Expression, Animation) aus
 * - takeScreenshot() liefert { ok, mime, data, width, height } fuer desktop_screenshot
 * - memoryFilePath: Pfad der persistenten Memory-Datei (aus userData)
 * - onDrawPath({ points, color, signal }) bewegt den Bloub ueber den Bildschirm und malt eine Linie
 * - pc: { turn(options) } lets the AI use mouse and keyboard, null where that does not work
 */
/** Why a check-in was cut off: a real message came in. */
const REPLACED = Symbol('replaced')
const STOPPED = { ok: false, content: '(stopped by the user)', isError: true }

/** The result of a tool, or `STOPPED` as soon as the person presses Stop: nobody waits for a slow command. */
function untilStopped(work, signal) {
  if (signal.aborted) return Promise.resolve(STOPPED)
  return new Promise((resolve, reject) => {
    const stop = () => resolve(STOPPED)
    signal.addEventListener('abort', stop, { once: true })
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop))
  })
}

function createChat({ userData, getCfg, onPetAction, takeScreenshot, memoryFilePath, onDrawPath, pc = null }) {
  const activeRuns = new Map()
  /** The newest run of each chat, also after it ended. An older one has nothing left to say. */
  const latestRuns = new Map()
  /** Per chat a promise that resolves once its newest run has written down everything. */
  const endings = new Map()
  let autopilotAbort = null
  /** Screenshots aus desktop_screenshot je Chat: verhindert Cross-Chat Kontext-Leakage. */
  const pendingScreenshotsByChat = new Map()

  /** Actions-Zugriffe + Budgets aus der Config — von Prompt, Tools und Loop geteilt. */
  function actionsFromCfg(cfgChat) {
    return {
      expression: cfgChat.expressionAccess !== false,
      animation: cfgChat.animationAccess !== false,
      appearance: cfgChat.appearanceAccess !== false,
      draw: cfgChat.drawAccess !== false
    }
  }

  function budgetsFromCfg(cfgChat) {
    const maxCalls = Number(cfgChat.maxToolCallsPerTurn)
    const maxDraws = Number(cfgChat.maxDrawCallsPerTurn)
    const actions = actionsFromCfg(cfgChat)
    return {
      maxToolCalls: Number.isFinite(maxCalls) && maxCalls >= 1 ? Math.floor(maxCalls) : 12,
      // Draw-Budget 0 = Zeichnen fuer diesen Turn komplett zu
      maxDrawCalls: actions.draw ? Math.max(0, Number.isFinite(maxDraws) ? Math.floor(maxDraws) : 2) : 0
    }
  }

  /**
   * Tool-Calls eines Batches gegen die Budgets des Turns kappen.
   * Liefert { runnable, skipped } — skipped ist eine Map idx -> Fehler-Ergebnis
   * fuer Calls, die nicht mehr ausgefuehrt werden duerfen. Die Budget-Zaehler
   * bleiben im ctx-Objekt erhalten und laufen ueber alle Hops eines Turns.
   */
  function budgetBatch(toolCalls, budgetState, pcTurn = null) {
    const runnable = []
    const skipped = new Map()
    for (let i = 0; i < toolCalls.length; i++) {
      const tc = toolCalls[i]
      // Using the PC takes many small steps and counts them itself.
      if (isPcTool(tc.name) && pcTurn?.usable) {
        runnable.push(tc)
        continue
      }
      if (budgetState.drawsLeft <= 0 && tc.name === 'pet_draw_path') {
        skipped.set(i, { ok: false, content: 'draw budget reached for this turn', isError: true })
        continue
      }
      if (budgetState.callsLeft <= 0) {
        skipped.set(i, { ok: false, content: 'tool call budget reached for this turn', isError: true })
        continue
      }
      budgetState.callsLeft--
      if (tc.name === 'pet_draw_path') budgetState.drawsLeft--
      runnable.push(tc)
    }
    return { runnable, skipped }
  }

  /**
   * `pcTurn`: this turn may use the PC. `screens`: what the model saw in this turn, by the id
   * of the tool call. It is never written to the chat, where it would only be private and old.
   */
  function buildNormalizedRequest(records, useTools, targetChatId, { pcTurn = null, screens = new Map(), picture = null } = {}) {
    // Records -> normalisierte Messages; Budget: tool-Paare zuerst kappen
    const messages = []
    for (const r of records) {
      if (r.role === 'user') {
        messages.push({
          role: 'user',
          content: r.parts ?? r.content ?? ''
        })
      } else if (r.role === 'assistant') {
        messages.push({ role: 'assistant', content: r.content ?? '', toolCalls: r.toolCalls })
      } else if (r.role === 'tool') {
        const screen = screens.get(r.toolCallId)
        messages.push({ role: 'tool', toolCallId: r.toolCallId, name: r.name, content: screen ? `${r.content}\n\n${screen}` : r.content })
      }
    }
    // Screenshots als eigene User-Message anhaengen, damit das Modell sie sieht (pro Chat isoliert)
    const shots = targetChatId ? (pendingScreenshotsByChat.get(targetChatId) || []) : []
    if (shots.length > 0) {
      pendingScreenshotsByChat.delete(targetChatId)
      const parts = [{ type: 'text', text: '(desktop screenshot — look at the attached image)' }]
      for (const s of shots) parts.push({ type: 'image', mime: s.mime, data: s.data })
      messages.push({ role: 'user', content: parts })
    }
    if (picture) {
      messages.push({
        role: 'user',
        content: [{ type: 'text', text: '(picture of the screen as it is now, taken by the app)' }, { type: 'image', mime: picture.mime, data: picture.data }]
      })
    }
    return {
      ...promptAndTools(useTools, { pcTurn }),
      messages,
      // Nur fuer opencode: Session pro Chat und Uhrzeit pro Nachricht
      conversationId: targetChatId || 'autopilot',
      clock: clockLine()
    }
  }

  /** System-Prompt und Tools fuer die aktuellen Einstellungen. `pcTurn`: Maus und Tastatur sind dabei. */
  function promptAndTools(useTools, { pcTurn = null, clock } = {}) {
    const cfgChat = getCfg().chat
    const grants = cfgChat.grants || []
    const verbosity = cfgChat.verbosity || 'balanced'
    const fileAccess = cfgChat.fileAccess || 'read'
    const shellEnabled = !!cfgChat.shellEnabled
    const memoryEnabled = cfgChat.memoryEnabled !== false
    const actions = actionsFromCfg(cfgChat)
    const budgets = budgetsFromCfg(cfgChat)
    let recallEnabled = false
    try {
      recallEnabled = require('../recall/orchestrator.cjs').isActive()
    } catch {
      /* Recall nicht installiert */
    }
    const pcRules = pcTurn ? { mode: pcTurn.mode, steps: pcTurn.steps, vision: pcTurn.vision } : null
    let tools = useTools ? toolsMod.TOOLS_FOR_MODEL(grants, fileAccess, { shellEnabled, memoryEnabled, recallEnabled, actions, pc: !!pcTurn }) : []
    if (pcTurn && !pcTurn.usable) tools = tools.filter((tool) => !isPcTool(tool.name))
    if (useTools === 'pc') tools = tools.filter((tool) => isPcTool(tool.name))
    return {
      system: buildSystemPrompt(grants, verbosity, fileAccess, shellEnabled, memoryEnabled, recallEnabled, actions, budgets, pcRules, clock),
      tools
    }
  }

  /** What the settings say about mouse and keyboard, null when they are off or this PC has none to offer. */
  function pcRulesOf(cfgChat) {
    const mode = cfgChat.pcControl || 'ask'
    if (!pc || mode === 'never' || !cfgChat.toolsEnabled) return null
    const wanted = Math.floor(Number(cfgChat.maxPcStepsPerTurn))
    return { mode, steps: wanted >= 1 ? wanted : 40 }
  }

  /** Mouse and keyboard for one message, null when they are off or this PC has none to offer. */
  async function startPcTurn(cfgChat, signal) {
    const rules = pcRulesOf(cfgChat)
    if (!rules) return null
    const { mode, steps } = rules
    const vision = await seesPictures(cfgChat)
    const control = pc.turn({ signal, mode, steps, shellEnabled: !!cfgChat.shellEnabled, vision })
    return { ...control, mode, steps, vision, get usable() { return control.usable } }
  }

  /** Letzte maxHistoryTurns Records laden und für das LLM bereitstellen. */
  function budgetedRecords(maxTurns, targetChatId) {
    const all = history.loadRecords(userData, 0, targetChatId)
    // A note from the agent itself looks like a message, but it is not what the person wants.
    const asks = (r) => r.role === 'user' && !history.isSystemNote(r)
    const limit = maxTurns && maxTurns > 0 ? maxTurns : 40
    if (all.length <= limit) {
      const firstUserIdx = all.findIndex(asks)
      return firstUserIdx >= 0 ? all.slice(firstUserIdx) : all
    }
    const last = all.findLastIndex(asks)
    if (last < 0) return all.slice(-limit)
    // A task on the PC takes many steps. What is running now stays whole. Of the tasks before it
    // only the words stay, or "go on" would reach the model without anything to go on with.
    const over = new Set(all.slice(0, last)
      .filter((r) => r.toolCalls?.length > 0 && r.toolCalls.every((tc) => isPcTool(tc.name)))
      .flatMap((r) => r.toolCalls.map((tc) => tc.id)))
    const before = all.slice(0, last)
      .filter((r) => !over.has(r.role === 'tool' ? r.toolCallId : r.toolCalls?.[0]?.id))
      .slice(-limit)
    const first = before.findIndex(asks)
    return [...(first >= 0 ? before.slice(first) : []), ...all.slice(last)]
  }

  /** Tool-Kontext fuer executeTool — von User-Turns und Autopilot-Ticks geteilt. */
  function buildToolCtx(cfgChat, targetChatId, sendWithChatId, signal, pcTurn = null) {
    return {
      // Stop: laufende Tools duerfen vorzeitig aufhoeren
      signal,
      pc: pcTurn,
      grants: cfgChat.grants,
      fileAccess: cfgChat.fileAccess || 'read',
      shellEnabled: !!cfgChat.shellEnabled,
      memoryEnabled: cfgChat.memoryEnabled !== false,
      // Actions-Zugriffe: executeTool blockt gesperrte Tools auch dann, wenn
      // das Modell sie trotzdem callt (z.B. halluziniert)
      actions: actionsFromCfg(cfgChat),
      memoryFilePath,
      onPetAction,
      // pet_get_state: aktuelles Aussehen aus der frischen Config
      getPetState: () => toolsMod.petStateFromConfig(getCfg()),
      // desktop_screenshot: Bild im Navigations-Raum ablegen, next hop sieht es
      takeScreenshot: typeof takeScreenshot === 'function'
        ? async () => {
            const shot = await takeScreenshot()
            // Stopped in the meantime: the picture must not go out with the next message.
            if (shot.ok && targetChatId && !signal?.aborted) {
              const list = pendingScreenshotsByChat.get(targetChatId) || []
              list.push(shot)
              pendingScreenshotsByChat.set(targetChatId, list)
            }
            return shot
          }
        : undefined,
      // pet_draw_path: Bloub ueber den Bildschirm bewegen und Linie malen
      onDrawPath: typeof onDrawPath === 'function' ? onDrawPath : undefined,
      // chat_set_title: Modell/Action darf den Chat-Titel anpassen
      onRenameChat: async (newTitle) => {
        if (!targetChatId) return
        history.renameChat(userData, targetChatId, newTitle, false)
        if (typeof sendWithChatId === 'function') {
          sendWithChatId({ type: 'title', title: newTitle, chatId: targetChatId })
        }
      }
    }
  }

  async function runTurn(userParts, send, chatId) {
    const targetChatId = chatId || history.getOrCreateActiveChat(userData, { preferVisible: true }).id
    activeRuns.get(targetChatId)?.abort()
    // The person comes first: a check-in on Bloub's own initiative makes way without a word.
    if (autopilotAbort) {
      autopilotAbort.abort(REPLACED)
      autopilotAbort = null
    }
    const ac = new AbortController()
    activeRuns.set(targetChatId, ac)
    latestRuns.set(targetChatId, ac)

    // A run that was replaced may take a while to notice, for example inside a tool.
    // Its events carry the same chat id, so they would land in the answer after it.
    const sendWithChatId = (ev) => {
      if (latestRuns.get(targetChatId) === ac) send({ ...ev, chatId: targetChatId })
    }

    // The run before this one writes down its last results first. In between, a question
    // would tear a tool call and its result apart, and AI services refuse such a chat.
    const before = endings.get(targetChatId)
    let ended
    const ending = new Promise((resolve) => { ended = resolve })
    endings.set(targetChatId, ending)
    if (before) await Promise.race([before, new Promise((resolve) => setTimeout(resolve, 3000))])
    pendingScreenshotsByChat.delete(targetChatId)

    const cfgChat = getCfg().chat
    // Budgets gelten pro Turn ueber alle Hops hinweg
    const startBudget = budgetsFromCfg(cfgChat)
    const budgetState = { callsLeft: startBudget.maxToolCalls, drawsLeft: startBudget.maxDrawCalls }
    const userRecord = { role: 'user', parts: userParts }
    history.appendRecord(userData, userRecord, targetChatId)

    // Auto-Title nach erster User-Nachricht (einmalig, max. 5 Wörter, überschreibt keine manuellen Titel)
    try {
      const currentChat = history.getChat(userData, targetChatId)
      const userRecordCount = currentChat?.records ? currentChat.records.filter((r) => r.role === 'user').length : 0
      if (userRecordCount === 1 && !currentChat?.manualTitle && !currentChat?.autoTitled) {
        history.generateAndSetTitle(userData, targetChatId, cfgChat).then((newTitle) => {
          if (newTitle) {
            sendWithChatId({ type: 'title', title: newTitle, chatId: targetChatId })
          }
        }).catch(() => {})
      }
    } catch {
      /* ignore auto title error */
    }

    const pcTurn = await startPcTurn(cfgChat, ac.signal)
    /** What the model saw of the screen, by tool call. Only for this turn. */
    const screens = new Map()
    let picture = null

    let hop = 0
    let refused = 0 // rounds in a row in which every call was over the budget
    let round = 0
    let assistantText = ''
    let truncated = false
    // Wurde im vorherigen Hop Text gezeigt? Dann beim neuen Text-Segment
    // (nach Tool-Calls) den alten Antwort-Text im Renderer verwerfen.
    let hadTextSegment = false
    try {
      while (true) {
        if (round++ > 0 && hadTextSegment) {
          sendWithChatId({ type: 'clear' })
        }
        assistantText = ''
        hadTextSegment = false
        // Budget ausgeschoept? Dann keine Tools mehr anbieten — nur noch Text.
        // A model that keeps calling what it does not get has to answer with text too.
        const useTools = !!cfgChat.toolsEnabled && refused < 2 && (budgetState.callsLeft > 0 || (!!pcTurn?.usable && 'pc'))
        const req = buildNormalizedRequest(budgetedRecords(cfgChat.maxHistoryTurns, targetChatId), useTools, targetChatId, { pcTurn, screens, picture })
        picture = null
        const toolCalls = []

        let hadError = false
        await provider.streamChat(
          cfgChat,
          req,
          ac.signal,
          (ev) => {
            switch (ev.type) {
              case 'token':
                assistantText += ev.text
                hadTextSegment = true
                sendWithChatId({ type: 'token', text: ev.text })
                break
              case 'tool_call':
                toolCalls.push(ev)
                break
              case 'error':
                hadError = true
                sendWithChatId({ type: 'error', message: ev.message })
                break
              case 'status':
                // Provider-Retries sichtbar machen ("Retrying (1/5) …") statt still zu warten
                sendWithChatId({ type: 'status', text: ev.text })
                break
              default:
                break
            }
          }
        )
        if (hadError) return
        if (ac.signal.aborted) truncated = true

        if (toolCalls.length > 0 && !truncated) {
          // Some servers give every call the same id or none, and the results would get mixed up.
          const used = new Set(history.loadRecords(userData, 0, targetChatId).flatMap((r) => (r.toolCalls ?? []).map((tc) => tc.id)))
          for (const tc of toolCalls) {
            if (!tc.id || used.has(tc.id)) tc.id = `call_${randomUUID().replace(/-/g, '')}`
            used.add(tc.id)
          }
          // Assistant-Turn samt Calls persistent machen, dann Tools laufen lassen
          history.appendRecord(userData, { role: 'assistant', content: assistantText, toolCalls }, targetChatId)

          // Dem Renderer Bescheid geben: Tools laufen jetzt — der Bloub denkt
          // wieder (auch mitten im Stream, nach schon gezeigtem Text).
          sendWithChatId({ type: 'tools' })

          // Budgets anwenden: ueberzaehlige Calls werden gar nicht erst
          // ausgefuehrt und bekommen ein Fehler-Ergebnis (der Call selbst ist
          // trotzdem Teil der Konversation, damit das Protokoll konsistent bleibt).
          const pcCalls = toolCalls.filter((tc) => isPcTool(tc.name))
          const pcRound = pcCalls.length > 0 && !!pcTurn?.usable
          const { runnable, skipped } = budgetBatch(toolCalls, budgetState, pcTurn)
          refused = runnable.length === 0 ? refused + 1 : 0

          // Kein roher Tool-Name im Chat: die AI schreibt bei jedem Call eine
          // kurze Notiz (note) mit, die UEBER der Antwort gerendert wird.
          // Alle Notizen sofort in Modell-Reihenfolge anzeigen — die Aktivitaet
          // ist damit sofort sichtbar, waehrend die Tools parallel arbeiten.
          for (const tc of runnable) {
            let note = ''
            try {
              const args = JSON.parse(tc.argsJson || '{}')
              note = typeof args.note === 'string' && args.note.trim() ? args.note.trim() : ''
            } catch {
              /* unparsebare Args -> keine Notiz */
            }
            if (note) sendWithChatId({ type: 'note', text: note })
          }
          if (skipped.size > 0) sendWithChatId({ type: 'note', text: '… tool/draw budget reached' })

          // TOOL BATCHING: unabhaengige Calls laufen parallel (Promise.all),
          // damit ein Multi-Tool-Turn statt Summe nur das langsamste Tool dauert.
          // Ein paar Tools muessen sequentiell bleiben, weil sie gemeinsamen
          // Zustand veraendern:
          //   memory_write  -> read-modify-write auf EINER Memory-Datei
          //   pet_draw_path -> bewegt das Pet-Fenster / malt auf dem Overlay
          //   pc_*          -> there is one mouse and one keyboard
          const SERIAL_TOOLS = new Set(['memory_write', 'pet_draw_path'])
          const inTurn = (tc) => SERIAL_TOOLS.has(tc.name) || isPcTool(tc.name)
          const serial = runnable.filter(inTurn)
          const parallel = runnable.filter((tc) => !inTurn(tc))

          const toolCtx = buildToolCtx(cfgChat, targetChatId, sendWithChatId, ac.signal, pcTurn)

          // Ergebnisse rueckfuehren an die Original-Reihenfolge der Calls
          const results = new Array(toolCalls.length)
          for (const [idx, res] of skipped) results[idx] = res
          const runOne = async (tc, idx) => {
            const result = await untilStopped(toolsMod.executeTool(tc.name, tc.argsJson, toolCtx), ac.signal)
            if (!result.ok && !ac.signal.aborted) {
              sendWithChatId({ type: 'note', text: `⚠ ${(result.content || '').slice(0, 80)}` })
            }
            results[idx] = result
          }

          // Parallel-Batch: alle unabhaengigen Tools gleichzeitig
          if (parallel.length > 0) {
            await Promise.all(parallel.map((tc) => runOne(tc, toolCalls.indexOf(tc))))
          }
          // Serial-Batch: nacheinander, damit kein Zustand kollidiert
          for (const tc of serial) {
            if (ac.signal.aborted) break
            await runOne(tc, toolCalls.indexOf(tc))
          }

          // After its steps the model sees the screen as it is now, without asking for it.
          // A slow program must not hold up Stop: the results below have to be written before the next message.
          const seen = pcRound && !ac.signal.aborted ? await untilStopped(pcTurn.afterRound(), ac.signal) : null
          if (seen && !ac.signal.aborted) {
            screens.set(pcCalls.at(-1).id, seen.text)
            if (screens.size > SCREENS_KEPT) screens.delete(screens.keys().next().value)
            picture = seen.picture
          }

          // Chat inzwischen geloescht? Schreiben wuerde ihn neu anlegen.
          if (!history.getChat(userData, targetChatId)) return
          // Tool-Ergebnisse in Original-Reihenfolge persistieren — in einem Rutsch,
          // jedes Speichern schreibt den ganzen Chat (samt Bildern) neu.
          history.appendRecords(userData, toolCalls.map((tc, i) => {
            const result = results[i] || (ac.signal.aborted ? STOPPED : { ok: false, content: '(tool not executed)', isError: true })
            return {
              role: 'tool',
              toolCallId: tc.id,
              name: tc.name,
              content: result.content ?? '',
              isError: result.isError
            }
          }), targetChatId)
          if (ac.signal.aborted) {
            history.appendRecord(userData, { role: 'assistant', content: '', truncated: true }, targetChatId)
            sendWithChatId({ type: 'done', truncated: true })
            return
          }
          if (pcRound) hop = 0
          else if (++hop >= MAX_TOOL_HOPS) {
            history.appendRecord(userData, { role: 'user', parts: [{ type: 'text', text: '(system note: tool budget exhausted — answer now)' }] }, targetChatId)
            sendWithChatId({ type: 'note', text: '… tool budget reached — answering now' })
          }
          continue
        }

        // Finaler Text-Turn (oder Abbruch): persistieren + abschliessen
        if (!history.getChat(userData, targetChatId)) return
        history.appendRecord(userData, {
          role: 'assistant',
          content: assistantText,
          truncated: truncated || undefined
        }, targetChatId)
        sendWithChatId({ type: 'done', truncated, usage: undefined })
        return
      }
    } finally {
      // Gibt einen opencode-Turn frei, der noch auf ein Tool-Ergebnis wartet
      ac.abort()
      pcTurn?.end()
      if (activeRuns.get(targetChatId) === ac) {
        activeRuns.delete(targetChatId)
      }
      ended()
      if (endings.get(targetChatId) === ending) endings.delete(targetChatId)
    }
  }

  function abort(chatId) {
    if (chatId) {
      if (activeRuns.has(chatId)) {
        activeRuns.get(chatId).abort()
        activeRuns.delete(chatId)
      } else if (autopilotAbort) {
        // Nothing of its own runs in this chat, so what the person sees and stops is a check-in.
        autopilotAbort.abort()
        autopilotAbort = null
      }
    } else {
      for (const ac of activeRuns.values()) ac.abort()
      activeRuns.clear()
      if (autopilotAbort) {
        autopilotAbort.abort()
        autopilotAbort = null
      }
    }
  }

  /** Laeuft gerade ein Turn (User ODER Autopilot)? */
  function isBusy(chatId) {
    if (chatId) return activeRuns.has(chatId)
    return activeRuns.size > 0 || !!autopilotAbort
  }

  /**
   * Autopilot-Tick: der Main-Prozess fragt die AI in Intervallen, ob sie
   * gerade etwas tun moechte. WICHTIG: der Tick ist AUTOMATISIERT — der User
   * hat NICHTS angefordert. Die AI wird darauf hingewiesen und soll eigene
   * Aktionen auch als Eigeninit kennzeichnen. Es wird NICHTS in die History
   * geschrieben — Autopilot-Turns bleiben ohne Spur im Chat-Gedaechtnis.
   * silent=true: keinerlei Text-Events gehen an den Renderer, nur Tool-
   * Aktionen (Animationen, Zeichnen ...) sind sichtbar.
   */
  async function runAutopilot(emit, { silent = false } = {}) {
    if (activeRuns.size > 0 || autopilotAbort) return
    const ac = new AbortController()
    autopilotAbort = ac
    const replaced = () => ac.signal.reason === REPLACED
    const send = (ev) => { if (!replaced()) emit(ev) }
    try {
      const cfgChat = getCfg().chat
      const base = buildNormalizedRequest(budgetedRecords(cfgChat.maxHistoryTurns), !!cfgChat.toolsEnabled)
      const messages = [...base.messages]
      messages.push({
        role: 'user',
        content:
          '(autopilot tick — AUTOMATED check-in. The user did NOT send a message and did NOT ask you to do anything; this is your own periodic self-initiative. ' +
          'Briefly consider whether there is anything genuinely worth doing right now with your tools — something small and helpful, or a playful action (an animation, a little drawing). ' +
          'If yes, do it right away with one or two tool calls. ' +
          // opencode has one list of tools for everything
          (provider.usesOpencode(cfgChat) && pcRulesOf(cfgChat) ? 'The pc_ tools do not work in a check-in. ' : '') +
          (silent
            ? 'SILENT MODE: the user must not be disturbed with text — never write user-visible text, act purely through tools, or do nothing.'
            : 'If you write any visible text, make unmistakably clear in a short phrase at the start that this was your own initiative and not an answer to a request (e.g. starting with "(automatisch)" or "nur so von mir aus:"). If there is nothing worth doing, do nothing at all and write no text.') +
          ' Never repeat this instruction to the user.'
      })
      let hop = 0
      const budgetState = (() => {
        const b = budgetsFromCfg(cfgChat)
        return { callsLeft: b.maxToolCalls, drawsLeft: b.maxDrawCalls }
      })()
      while (true) {
        const toolCalls = []
        let assistantText = ''
        let hadError = false
        await provider.streamChat(
          cfgChat,
          { ...base, messages },
          ac.signal,
          (ev) => {
            if (ev.type === 'token') {
              assistantText += ev.text
              if (!silent) send({ type: 'token', text: ev.text })
            } else if (ev.type === 'tool_call') {
              toolCalls.push(ev)
            } else if (ev.type === 'error') {
              hadError = true
              if (!silent) send({ type: 'error', message: ev.message })
            }
          }
        )
        if (hadError) return
        // Stopped by the person: whoever shows this turn has to hear that it is over.
        if (ac.signal.aborted) {
          if (!silent) send({ type: 'done', truncated: true })
          return
        }
        if (toolCalls.length === 0 || ++hop >= 3) {
          if (!silent) send({ type: 'done', truncated: false })
          return
        }
        if (!silent) send({ type: 'tools' })
        // Budgets auch im Autopilot anwenden
        const { runnable, skipped } = budgetBatch(toolCalls, budgetState)
        const toolCtx = { ...buildToolCtx(cfgChat, 'default', send, ac.signal), checkIn: true }
        const results = await Promise.all(
          runnable.map((tc) => untilStopped(toolsMod.executeTool(tc.name, tc.argsJson, toolCtx), ac.signal))
        )
        messages.push({ role: 'assistant', content: assistantText, toolCalls })
        for (let i = 0; i < toolCalls.length; i++) {
          const result = skipped.get(i) || (results[runnable.indexOf(toolCalls[i])] || { ok: false, content: '(tool not executed)', isError: true })
          if (!result.ok && !silent && !ac.signal.aborted) {
            send({ type: 'note', text: `⚠ ${(result.content || '').slice(0, 80)}` })
          }
          messages.push({
            role: 'tool',
            toolCallId: toolCalls[i].id,
            name: toolCalls[i].name,
            content: result.content ?? '',
            isError: result.isError
          })
        }
      }
    } finally {
      ac.abort()
      if (autopilotAbort === ac) autopilotAbort = null
      // Autopilot-Screenshots holt niemand ab: sonst sammeln sie sich bis zum Beenden an.
      if (!activeRuns.has('default')) pendingScreenshotsByChat.delete('default')
    }
  }

  opencode.configure({
    userData,
    // opencode learns the tools once, when it starts. Whether one may run is decided on every call.
    getSpec: () => {
      const rules = pcRulesOf(getCfg().chat)
      return promptAndTools(!!getCfg().chat.toolsEnabled, {
        pcTurn: rules && { ...rules, vision: true, usable: true },
        clock: 'Current Local Date & Time: see the <context> block at the start of the latest message. The app adds that block; the user does not see it.'
      })
    }
  })

  return { runTurn, runAutopilot, abort, isBusy, supportsVision }
}

module.exports = { createChat, chatDefaults, supportsVision, MAX_TOOL_HOPS }
