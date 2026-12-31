// Chat backend "opencode": answers come from the opencode CLI installed on this
// PC instead of an API endpoint with a key. opencode brings its own logins and
// its free models; Bloub only talks to it through the Agent Client Protocol.
//
// Who does what:
//   opencode   runs the model and decides when to call a tool. Its own tools
//              (shell, edit, web ...) are switched off by the generated config.
//   Bloub      offers its tools over tool-bridge.cjs and keeps executing them in
//              agent.cjs, so permissions, budgets, notes and history stay the same.
//
// stream() has the contract of provider.streamChat: one call per hop. When
// opencode calls a Bloub tool, the call is parked, reported as `tool_call`, and
// stream() returns. The agent loop runs the tool and calls stream() again with
// the result, which releases the parked call and continues the same turn.
const fs = require('node:fs')
const path = require('node:path')
const { createHash, randomBytes, randomUUID } = require('node:crypto')
const { locateOpencode, readVersion } = require('./locate.cjs')
const { connect } = require('./acp.cjs')
const { createToolBridge } = require('./tool-bridge.cjs')

const START_TIMEOUT_MS = 45000
const IDLE_STOP_MS = 10 * 60 * 1000
const TOOL_BATCH_MS = 60
const ANNOUNCE_WAIT_MS = 500
const MAX_SESSIONS = 8
const MAX_REFUSED_CALLS = 6
const TRANSCRIPT_MAX = 60000
const PICTURES_KEPT = 4
const QUIET_NOTICE_MS = 45000
const QUIET_LIMIT_MS = 5 * 60 * 1000
const LONG_RETRY_MS = 60000

const AGENT = 'bloub'
const PLAIN_AGENT = 'bloub-plain'
const TOOL_PREFIX = 'bloub_'
// opencode adds the user's own AGENTS.md rules to every prompt.
const NOT_CODING = 'Rules for coding agents that follow below (for example from an AGENTS.md file) are not meant for you. Ignore them.'
const INSTALL_HINT = 'Install it from opencode.ai, or set its path in Settings → AI model.'

let settings = { userData: '', getSpec: () => ({ system: '', tools: [] }) }
let host = null
let starting = null
/** Last seen model list, so menus work while opencode is stopped. */
let known = { version: '', models: [], automatic: '', levels: new Map() }
/** toolCallId -> turn that waits for the result */
const turnsByCall = new Map()

/** getSpec() returns the system prompt and tools for the current settings. */
function configure({ userData, getSpec }) {
  settings = { userData, getSpec }
}

const hash = (value) => createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex')

/* ------------------------------------------------------------ models */

function flattenOptions(option) {
  return (option?.options || []).flatMap((o) => (Array.isArray(o.options) ? o.options : [o]))
}

function readOptions(configOptions = []) {
  const find = (id, category) => configOptions.find((o) => o.id === id) || configOptions.find((o) => o.category === category)
  const model = find('model', 'model')
  const effort = find('effort', 'thought_level')
  const mode = find('mode', 'mode')
  return {
    model: model?.currentValue || '',
    models: flattenOptions(model).map((o) => describeModel(o.value, o.name)),
    effort: effort?.currentValue || '',
    levels: flattenOptions(effort).map((o) => o.value),
    mode: mode?.currentValue || '',
    modes: flattenOptions(mode).map((o) => o.value)
  }
}

const isFree = (id) => /^opencode\/(.+-free|big-pickle)$/.test(id)

/** "OpenCode / Muse Ember 1.1 Free" (v2) and "OpenCode/Muse Ember" (v1) -> provider + name. */
function describeModel(id, label = '') {
  const [providerId, ...rest] = id.split('/')
  const split = /^(.+?)\s*\/\s*(.+)$/.exec(label)
  return {
    id,
    name: split?.[2] || label || rest.join('/') || id,
    providerName: split?.[1] || providerId,
    free: isFree(id)
  }
}

/** Without a choice: the free Muse Ember if opencode offers it, else opencode's own default. */
function automaticModel(models, current) {
  const muse = models.map((m) => m.id).filter((id) => /^opencode\/muse-ember.*-free$/.test(id))
    .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))
  return muse[0] || current || models.find((m) => m.free)?.id || models[0]?.id || ''
}

/* -------------------------------------------------------------- host */

function writeWorkspace(spec, bridge) {
  // opencode expands {env:X} and {file:X} in its config: keep prompt text literal.
  const literal = (text) => text.replace(/\{(env|file):/g, '{ $1:')
  const config = {
    $schema: 'https://opencode.ai/config.json',
    default_agent: AGENT,
    share: 'disabled',
    autoupdate: false,
    ...(spec.tools.length
      ? {
          mcp: {
            bloub: {
              type: 'remote',
              url: bridge.url,
              enabled: true,
              oauth: false,
              timeout: 600000,
              headers: { Authorization: 'Bearer {env:BLOUB_TOOL_TOKEN}' }
            }
          }
        }
      : {}),
    // opencode 1.x syntax; 2.x reads it too.
    agent: {
      [AGENT]: {
        mode: 'primary',
        description: 'Bloub, the desktop pet',
        prompt: `${literal(spec.system)}\n\n${NOT_CODING}`,
        permission: { '*': 'deny', [`${TOOL_PREFIX}*`]: 'allow' }
      },
      [PLAIN_AGENT]: {
        mode: 'primary',
        description: 'Short helper requests from Bloub, without tools',
        prompt: `Follow the instructions in the message exactly. Output only what is asked for.\n\n${NOT_CODING}`,
        permission: { '*': 'deny' }
      },
      // Bloub names its chats itself; no second request per conversation.
      title: { disable: true }
    }
  }
  const dir = path.join(settings.userData, 'opencode')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'opencode.json'), JSON.stringify(config, null, 2), { mode: 0o600 })
  return dir
}

function childEnv(bridge, version) {
  const env = { ...process.env, BLOUB_TOOL_TOKEN: bridge.token, OPENCODE_DISABLE_CLAUDE_CODE_PROMPT: '1' }
  // opencode 1.x also opens an HTTP API on a fixed port. Without a password any
  // local program could run shell commands through it.
  env.OPENCODE_SERVER_PASSWORD = randomBytes(32).toString('hex')
  // 1.x cannot delete sessions over ACP: keep Bloub's chats out of the user's
  // opencode history. Logins are in another file. 2.x has them in this database.
  if (/^1\./.test(version || '')) env.OPENCODE_DB = ':memory:'
  delete env.ELECTRON_RUN_AS_NODE
  delete env.OPENCODE_DISABLE_PROJECT_CONFIG
  delete env.OPENCODE_CONFIG_PROJECT_DISABLE
  // The tool bridge is local even when the user has a proxy configured.
  const bypass = [env.NO_PROXY || env.no_proxy, '127.0.0.1', 'localhost'].filter(Boolean).join(',')
  env.NO_PROXY = bypass
  env.no_proxy = bypass
  return env
}

async function startHost(file, spec, signature) {
  const self = {
    signature,
    file,
    version: '',
    canDelete: false,
    reserved: 0,
    stopping: false,
    models: [],
    levels: new Map(),
    defaultModel: '',
    spare: null,
    sessions: new Map(),
    sawScreen: new Set(), // chats whose last session was dropped because it had seen the screen
    turns: new Map(),
    idleTimer: null,
    conn: null,
    cwd: '',
    get closed() { return !this.conn || this.conn.closed },
    /** Answers that are running or about to start. */
    get busy() { return this.turns.size + this.reserved > 0 }
  }
  const version = await readVersion(file)
  const bridge = await createToolBridge({ tools: spec.tools, callTool: (call) => routeToolCall(self, call) })
  try {
    self.cwd = writeWorkspace(spec, bridge)
    self.conn = connect({
      file,
      cwd: self.cwd,
      env: childEnv(bridge, version),
      onUpdate: (sessionId, update) => self.turns.get(sessionId)?.onUpdate(update),
      onRequest: refuseRequest,
      onClose: () => {
        clearTimeout(self.idleTimer)
        bridge.close()
        if (host === self) host = null
      }
    })
    const info = await self.conn.request('initialize', {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      clientInfo: { name: 'bloub', title: 'Bloub', version: '1' }
    }, START_TIMEOUT_MS)
    self.version = info.agentInfo?.version || version || ''
    self.canDelete = !!info.agentCapabilities?.sessionCapabilities?.delete
    if (self.canDelete) await deleteLeftovers(self)
    // The model list only comes with a session. Keep it for the first chat.
    self.spare = await openSession(self)
    known = { version: self.version, models: self.models, automatic: self.defaultModel, levels: self.levels }
    return self
  } catch (error) {
    self.conn?.dispose()
    bridge.close()
    throw error
  }
}

/** opencode asks before it uses one of its own tools: always no. */
function refuseRequest(method, params) {
  if (method !== 'session/request_permission') return undefined
  const reject = (params?.options || []).find((o) => o.kind === 'reject_once')
  return { outcome: reject ? { outcome: 'selected', optionId: reject.optionId } : { outcome: 'cancelled' } }
}

/** Sessions a crash or a hard quit left in opencode's history. The folder is only used by Bloub. */
async function deleteLeftovers(target) {
  try {
    const { sessions = [] } = await target.conn.request('session/list', { cwd: target.cwd }, 5000)
    for (const { sessionId, cwd } of sessions) {
      if (cwd && path.relative(cwd, target.cwd) === '') target.conn.request('session/delete', { sessionId }, 15000).catch(() => {})
    }
  } catch {
    /* next start tries again */
  }
}

/** Stops opencode. Bloub keeps the chats itself, so opencode's copies are deleted first. */
async function stopHost(target, { now = false } = {}) {
  if (!target || target.stopping) return
  target.stopping = true
  clearTimeout(target.idleTimer)
  if (host === target) host = null
  if (target.canDelete && !target.closed) {
    const sessions = [...target.sessions.values(), target.spare].filter(Boolean)
    await Promise.allSettled(sessions.map(({ id }) => target.conn.request('session/delete', { sessionId: id }, now ? 400 : 5000)))
  }
  target.conn?.dispose({ now })
}

function touch(target) {
  clearTimeout(target.idleTimer)
  target.idleTimer = setTimeout(() => {
    if (target.busy) touch(target)
    else void stopHost(target)
  }, IDLE_STOP_MS)
  target.idleTimer.unref?.()
}

/**
 * The running opencode for the current settings; starts or restarts it if needed.
 * It is reserved for the caller, so nobody else stops it: call release() after use.
 */
async function acquire(cfg) {
  const file = await locateOpencode(cfg.opencodePath)
  if (!file) throw new Error(cfg.opencodePath ? `No opencode found at ${cfg.opencodePath}.` : `opencode was not found on this PC. ${INSTALL_HINT}`)
  const spec = settings.getSpec()
  const signature = hash([file, spec.system, spec.tools])
  for (let attempt = 0; attempt < 5; attempt++) {
    // Changed settings apply once running answers are done. Tool permissions do
    // not wait for that: agent.cjs checks them again on every call.
    if (host && !host.closed && (host.signature === signature || host.busy)) return reserve(host)
    if (starting) {
      const current = starting
      try {
        await current.promise
      } catch (error) {
        if (current.signature === signature) throw error
      }
      continue
    }
    void stopHost(host)
    const promise = startHost(file, spec, signature).then((started) => { host = started }).finally(() => { starting = null })
    starting = { signature, promise }
    await promise
  }
  throw new Error('opencode keeps stopping right after its start. Update or reinstall it, then try again.')
}

function reserve(target) {
  target.reserved++
  touch(target)
  return target
}

function release(target) {
  target.reserved--
}

/* ---------------------------------------------------------- sessions */

async function openSession(target) {
  const result = await target.conn.request('session/new', { cwd: target.cwd, mcpServers: [] }, START_TIMEOUT_MS)
  const session = { id: result.sessionId, options: readOptions(result.configOptions), lastUser: '', lastAssistant: '', turns: 0 }
  // Without Bloub's agent opencode would run its coding agent with shell access.
  if (!session.options.modes.includes(AGENT)) {
    throw new Error('opencode did not load Bloub\'s settings. Update opencode and try again.')
  }
  target.models = session.options.models
  target.defaultModel ||= automaticModel(session.options.models, session.options.model)
  return session
}

function dropSession(target, session) {
  for (const [key, value] of target.sessions) if (value === session) target.sessions.delete(key)
  if (target.closed) return
  target.conn.request(target.canDelete ? 'session/delete' : 'session/close', { sessionId: session.id }, 15000).catch(() => {})
}

async function setOption(target, session, id, value) {
  const result = await target.conn.request('session/set_config_option', { sessionId: session.id, configId: id, value }, 30000)
  if (result.configOptions) session.options = readOptions(result.configOptions)
}

async function applyOptions(target, session, { model, effort = '', agent }) {
  if (session.options.mode !== agent) await setOption(target, session, 'mode', agent)
  if (model && session.options.model !== model) {
    if (!session.options.models.some((m) => m.id === model)) {
      throw new Error(`opencode does not offer "${model}" right now. Pick another model in Settings → AI model.`)
    }
    await setOption(target, session, 'model', model)
  }
  target.levels.set(session.options.model, session.options.levels)
  const { levels } = session.options
  const wanted = levels.includes(effort) ? effort : levels.includes('default') ? 'default' : ''
  if (wanted && session.options.effort !== wanted) await setOption(target, session, 'effort', wanted)
}

/* ---------------------------------------------------------- messages */

const plainText = (content) => typeof content === 'string'
  ? content
  : (content || []).map((p) => (p.type === 'text' ? p.text : '[image]')).join('\n')

/** Splits the request into what opencode may already know and what is new. */
function splitMessages(messages) {
  let index = messages.length
  while (index > 0 && messages[index - 1].role !== 'assistant') index--
  return { earlier: messages.slice(0, index), latest: messages.slice(index) }
}

function transcript(messages) {
  const lines = messages.map((m) => {
    if (m.role === 'user') return `User: ${plainText(m.content)}`
    if (m.role === 'tool') return `(result of ${m.name || 'tool'}: ${String(m.content || '').slice(0, 1500)})`
    const calls = (m.toolCalls || []).map((c) => `(you used ${c.name})`).join(' ')
    return `You: ${[m.content, calls].filter(Boolean).join(' ')}`
  })
  const text = lines.join('\n\n')
  return text.length > TRANSCRIPT_MAX ? `[older messages left out]\n${text.slice(-TRANSCRIPT_MAX)}` : text
}

function toBlocks(content) {
  if (typeof content === 'string') return content ? [{ type: 'text', text: content }] : []
  return (content || []).map((p) => p.type === 'image'
    ? { type: 'image', mimeType: p.mime, data: p.data }
    : { type: 'text', text: p.text })
}

/**
 * The first block never starts with "/", so a message is never taken for an opencode command.
 * `pictures`: the session before this one knew the pictures of the person, so this one gets the latest of them too.
 */
function buildPrompt(req, { earlier, latest }, continued, pictures) {
  const head = []
  if (req.clock) head.push(`<context>\n${req.clock}\n</context>`)
  if (!req.oneShot && !continued && earlier.length > 0) {
    head.push(`<conversation_so_far>\n${transcript(earlier)}\n</conversation_so_far>`)
  }
  const users = latest.filter((m) => m.role === 'user')
  const results = latest.filter((m) => m.role === 'tool')
  if (results.length > 0) head.push(`<tool_results>\n${transcript(results)}\n</tool_results>`)
  if (req.oneShot && req.system) head.push(req.system)
  const body = users.flatMap((m) => toBlocks(m.content))
  if (body.length === 0) body.push({ type: 'text', text: 'Continue with your answer.' })
  if (pictures) {
    const older = earlier.filter((m) => m.role === 'user').flatMap((m) => toBlocks(m.content)).filter((b) => b.type === 'image').slice(-PICTURES_KEPT)
    if (older.length > 0) body.unshift({ type: 'text', text: 'The last pictures marked [image] above, oldest first:' }, ...older)
  }
  if (head.length === 0) head.push('<context></context>')
  return [{ type: 'text', text: head.join('\n\n') }, ...body]
}

function friendlyError(error, model) {
  const message = String(error?.message || error).replace(/^Internal error:\s*/i, '').trim()
  if (error?.code === undefined) return message // already written for the user
  if (error.code === -32000) {
    const provider = String(model || '').split('/')[0]
    return `opencode is not signed in for ${provider || 'this model'}. Run "opencode auth login" in a terminal, or pick a free model in Settings → AI model.`
  }
  return `opencode: ${message || 'unknown error'}`
}

/* -------------------------------------------------------------- turn */

class Turn {
  constructor(target, session, { signal, startUser, oneShot, conversationId, withTools }) {
    Object.assign(this, { target, session, signal, startUser, oneShot, conversationId, withTools })
    this.listener = null
    this.buffer = []
    this.text = ''
    this.calls = new Map()
    this.fresh = []
    this.announced = [] // tool calls opencode reported over ACP
    this.titles = new Map()
    this.batchTimer = null
    this.batchSince = 0
    this.exhausted = false
    this.refused = 0
    this.outcome = null
    this.cancelled = false
    this.over = false
    this.lastActivity = Date.now()
    this.quiet = false
    this.sawScreen = false
    this.watchdog = setInterval(() => this.checkQuiet(), 15000)
    this.watchdog.unref?.()
    this.onAbort = () => this.cancel({ type: 'aborted' })
    target.turns.set(session.id, this)
    signal?.addEventListener('abort', this.onAbort, { once: true })
  }

  emit(event) {
    if (this.listener) this.listener.onEvent(event)
    else this.buffer.push(event)
  }

  prompt(blocks) {
    this.target.conn.request('session/prompt', { sessionId: this.session.id, prompt: blocks }).then(
      (result) => this.finish(result.stopReason === 'refusal'
        ? { type: 'error', message: 'The model declined to answer this message.' }
        : { type: 'done', usage: result.usage && { prompt: result.usage.inputTokens, completion: result.usage.outputTokens } }),
      (error) => this.finish({ type: 'error', message: friendlyError(error, this.session.options.model) })
    )
  }

  /** One hop: resolves when the answer is complete or a tool result is needed. */
  segment(onEvent) {
    return new Promise((resolve) => {
      this.listener = { onEvent, resolve }
      this.text = ''
      this.lastActivity = Date.now()
      const waiting = this.buffer
      this.buffer = []
      for (const event of waiting) this.deliver(event)
      if (this.outcome) this.conclude()
      else if (this.fresh.length > 0) this.scheduleBatch()
    })
  }

  deliver(event) {
    if (event.type === 'token' && this.listener) this.text += event.text
    this.emit(event)
  }

  endSegment() {
    const { resolve } = this.listener || {}
    this.listener = null
    resolve?.()
  }

  onUpdate(update) {
    if (this.over || this.outcome) return
    this.lastActivity = Date.now()
    this.quiet = false
    if (update.sessionUpdate === 'agent_message_chunk') {
      if (update.content?.type === 'text' && update.content.text) this.deliver({ type: 'token', text: update.content.text })
    } else if (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') {
      if (update.title) this.titles.set(update.toolCallId, String(update.title))
      const title = this.titles.get(update.toolCallId) || ''
      if (update.status === 'in_progress' && title.startsWith(TOOL_PREFIX)) {
        const name = title.slice(TOOL_PREFIX.length)
        this.announced.push({ name, key: callKey(name, update.rawInput) })
      }
    } else if (update.sessionUpdate === 'session_info_update') {
      this.onRetry(update._meta?.['opencode/retry'])
    }
  }

  onRetry(retry) {
    if (!retry) return
    const reason = String(retry.error?.message || 'the model is busy').slice(0, 200)
    const at = Date.parse(retry.nextRetryAt || '')
    if (at - Date.now() > LONG_RETRY_MS) {
      const time = new Date(at).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })
      this.cancel({ type: 'error', message: `opencode: ${reason}. Try again after ${time}, or pick another model.` })
    } else {
      this.emit({ type: 'status', text: `opencode: ${reason}. Retrying …` })
    }
  }

  checkQuiet() {
    if (!this.listener) { this.lastActivity = Date.now(); return }
    const silent = Date.now() - this.lastActivity
    if (silent > QUIET_LIMIT_MS) {
      this.cancel({ type: 'error', message: 'opencode has not answered for 5 minutes. Try again or pick another model.' })
    } else if (silent > QUIET_NOTICE_MS && !this.quiet) {
      this.quiet = true
      this.emit({ type: 'status', text: 'Still waiting for the model …' })
    }
  }

  /** True if opencode reported this call; each report counts once. */
  takeAnnouncement(name, args, exact = false) {
    const key = callKey(name, args)
    let index = this.announced.findIndex((a) => a.key === key)
    if (index < 0 && !exact) index = this.announced.findIndex((a) => a.name === name)
    if (index < 0) return false
    this.announced.splice(index, 1)
    return true
  }

  /** A tool call from the bridge. Resolves with the MCP result. */
  call(name, args, signal, announced = false) {
    if (this.over || this.outcome) return Promise.resolve(toolError('this answer was stopped'))
    this.lastActivity = Date.now()
    if (name.startsWith('pc_') || name === 'desktop_screenshot') this.sawScreen = true
    if (this.exhausted) {
      if (++this.refused > MAX_REFUSED_CALLS) this.cancel({ type: 'done' })
      return Promise.resolve(toolError('tool call budget reached for this turn — answer now in plain text'))
    }
    return new Promise((resolve) => {
      const id = `oc_${randomUUID()}`
      this.calls.set(id, { name, args, resolve, announced })
      turnsByCall.set(id, this)
      if (this.fresh.length === 0) this.batchSince = Date.now()
      this.fresh.push(id)
      signal?.addEventListener('abort', () => {
        // opencode gave up on this call. Forget it unless the agent already runs it.
        this.fresh = this.fresh.filter((other) => other !== id)
      }, { once: true })
      this.scheduleBatch()
    })
  }

  /**
   * Parallel calls arrive as separate requests: collect them into one hop. Text
   * and calls use two channels, so also wait until opencode has reported the
   * calls over ACP. All text written before them has arrived by then.
   */
  scheduleBatch() {
    clearTimeout(this.batchTimer)
    if (!this.listener) return
    this.batchTimer = setTimeout(() => {
      if (!this.listener || this.fresh.length === 0 || this.outcome) return
      for (const id of this.fresh) {
        const call = this.calls.get(id)
        call.announced ||= this.takeAnnouncement(call.name, call.args)
      }
      if (this.fresh.some((id) => !this.calls.get(id).announced) && Date.now() - this.batchSince < ANNOUNCE_WAIT_MS) {
        return this.scheduleBatch()
      }
      const ids = this.fresh
      this.fresh = []
      for (const id of ids) {
        const { name, args } = this.calls.get(id)
        this.emit({ type: 'tool_call', id, name, argsJson: JSON.stringify(args ?? {}) })
      }
      this.endSegment()
    }, TOOL_BATCH_MS)
  }

  /** Hands the results of the last hop to opencode. */
  release(latest, toolsLeft) {
    if (!toolsLeft) this.exhausted = true
    const results = latest.filter((m) => m.role === 'tool' && this.calls.has(m.toolCallId))
    // Screenshots and notes from the agent loop travel with the last result.
    const extra = latest.filter((m) => m.role === 'user').flatMap((m) => toBlocks(m.content))
    results.forEach((m, index) => {
      const content = [{ type: 'text', text: String(m.content || '(no output)') }]
      if (index === results.length - 1) content.push(...extra)
      const call = this.calls.get(m.toolCallId)
      this.calls.delete(m.toolCallId)
      turnsByCall.delete(m.toolCallId)
      call.resolve({ content })
    })
  }

  /** Ends the turn from our side: stopped by the user, or no point in waiting. */
  cancel(outcome) {
    if (this.over) return
    if (!this.outcome) {
      this.target.conn?.notify('session/cancel', { sessionId: this.session.id })
      this.cancelled = true
      this.outcome = outcome
    }
    if (outcome.type === 'aborted') this.conclude(outcome)
    else if (this.listener) this.conclude()
  }

  finish(outcome) {
    if (this.outcome || this.over) return
    this.outcome = outcome
    // Between two hops nobody listens: the next segment() reports the outcome.
    if (this.listener) this.conclude()
  }

  conclude(outcome = this.outcome) {
    if (this.over) return
    this.over = true
    clearInterval(this.watchdog)
    clearTimeout(this.batchTimer)
    this.signal?.removeEventListener('abort', this.onAbort)
    for (const [id, call] of this.calls) {
      turnsByCall.delete(id)
      call.resolve(toolError('this answer was stopped'))
    }
    this.calls.clear()
    const { target, session } = this
    target.turns.delete(session.id)
    // What was on the screen must not stay with opencode: the next message starts a new session
    // from the transcript, which has no screens in it.
    if (outcome.type === 'done' && !this.cancelled && !this.oneShot && !this.sawScreen) {
      session.lastUser = hash(this.startUser)
      session.lastAssistant = this.text
      session.turns++
      target.sessions.delete(this.conversationId)
      target.sessions.set(this.conversationId, session)
      while (target.sessions.size > MAX_SESSIONS) dropSession(target, target.sessions.values().next().value)
    } else {
      dropSession(target, session)
      if (this.sawScreen) target.sawScreen.add(this.conversationId)
    }
    if (!target.closed) touch(target)
    if (outcome.type !== 'aborted') this.listener?.onEvent(outcome)
    this.endSegment()
  }
}

const toolError = (text) => ({ content: [{ type: 'text', text }], isError: true })
const callKey = (name, args) => `${name} ${JSON.stringify(args ?? {})}`

/** Finds the answer a tool call belongs to. opencode 1.x does not name the session. */
async function routeToolCall(target, { name, args, sessionId, signal }) {
  const direct = sessionId && target.turns.get(sessionId)
  if (direct) return direct.call(name, args, signal)
  for (let attempt = 0; attempt < 10; attempt++) {
    const active = [...target.turns.values()].filter((turn) => turn.withTools)
    if (active.length === 0) break
    if (active.length === 1) return active[0].call(name, args, signal)
    const match = active.find((turn) => turn.takeAnnouncement(name, args, true))
    if (match) return match.call(name, args, signal, true)
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  return toolError('no running answer for this tool call')
}

/* --------------------------------------------------------------- api */

/** Resolves with undefined as soon as the user stops the answer. */
function untilAborted(promise, signal) {
  if (!signal) return promise
  return new Promise((resolve, reject) => {
    const stop = () => resolve(undefined)
    signal.addEventListener('abort', stop, { once: true })
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop))
  })
}

async function beginTurn(cfg, req, parts, signal, onEvent) {
  if (!host || host.closed) onEvent({ type: 'status', text: 'Starting opencode …' })
  const target = await acquire(cfg)
  try {
    return await openTurn(target, cfg, req, parts, signal)
  } finally {
    release(target) // from here on the turn itself keeps opencode running
  }
}

async function openTurn(target, cfg, req, parts, signal) {
  const { earlier, latest } = parts
  const startUser = plainText(latest.filter((m) => m.role === 'user').pop()?.content)
  const known = req.oneShot ? null : target.sessions.get(req.conversationId)
  const last = earlier[earlier.length - 1]
  const continued = !!known && !target.turns.has(known.id) &&
    last?.content === known.lastAssistant && !last?.toolCalls?.length &&
    earlier.some((m) => m.role === 'user' && hash(plainText(m.content)) === known.lastUser) &&
    known.turns < (Number(cfg.maxHistoryTurns) || 40)
  let session = known
  if (!continued) {
    if (known) dropSession(target, known)
    session = req.oneShot ? null : target.spare
    if (session) target.spare = null
    else session = await openSession(target)
  }
  // Reserve the session right away: a second request must not pick it up.
  if (known === session) target.sessions.delete(req.conversationId)
  const withTools = !req.oneShot && req.tools?.length > 0
  try {
    await applyOptions(target, session, {
      model: cfg.opencodeModel || target.defaultModel,
      effort: req.oneShot ? 'low' : cfg.opencodeEffort,
      agent: req.oneShot ? PLAIN_AGENT : AGENT
    })
  } catch (error) {
    dropSession(target, session)
    throw error
  }
  if (signal?.aborted) {
    dropSession(target, session)
    return null
  }
  const turn = new Turn(target, session, { signal, startUser, oneShot: !!req.oneShot, conversationId: req.conversationId, withTools })
  turn.prompt(buildPrompt(req, parts, continued, !req.oneShot && target.sawScreen.delete(req.conversationId)))
  return turn
}

/** Same contract as provider.streamChat. */
async function stream(cfg, req, signal, onEvent) {
  if (signal?.aborted) return
  const parts = splitMessages(req.messages)
  let turn = parts.latest.map((m) => turnsByCall.get(m.toolCallId)).find(Boolean)
  try {
    if (turn) turn.release(parts.latest, req.tools?.length > 0)
    else turn = await untilAborted(beginTurn(cfg, req, parts, signal, onEvent), signal)
  } catch (error) {
    if (!signal?.aborted) onEvent({ type: 'error', message: friendlyError(error, cfg.opencodeModel) })
    return
  }
  if (turn && !turn.over) await turn.segment(onEvent)
}

/** What Settings shows. Starts opencode only when `start` is set. */
async function status(cfg, { start = false, refresh = false } = {}) {
  const file = await locateOpencode(cfg.opencodePath, { refresh })
  if (!file) {
    return { installed: false, path: '', version: '', models: [], levels: [], automatic: '', error: cfg.opencodePath ? `No opencode found at ${cfg.opencodePath}.` : '' }
  }
  const base = { installed: true, path: file, version: '', models: [], levels: [], automatic: '', error: '' }
  if (!start && (!host || host.closed)) {
    const { version, models, automatic, levels } = known
    return { ...base, version, models, automatic, levels: levels.get(cfg.opencodeModel || automatic) || [] }
  }
  // New logins and models are only read when opencode starts.
  if (refresh && host && !host.busy) void stopHost(host)
  let target = null
  try {
    target = start ? await acquire(cfg) : reserve(host)
    const model = cfg.opencodeModel || target.defaultModel
    return { ...base, version: target.version, models: target.models, automatic: target.defaultModel, levels: await levelsFor(target, model) }
  } catch (error) {
    return { ...base, version: (await readVersion(file)) || '', error: friendlyError(error, cfg.opencodeModel) }
  } finally {
    if (target) release(target)
  }
}

/** Effort levels are only known for the model a session currently uses. */
async function levelsFor(target, model) {
  if (!target.levels.has(model) && target.models.some((m) => m.id === model)) {
    const session = target.spare || await openSession(target)
    target.spare = session
    if (session.options.model !== model) await setOption(target, session, 'model', model)
    target.levels.set(model, session.options.levels)
  }
  return target.levels.get(model) || []
}

/** Small real request for the "Test connection" button. */
async function ping(cfg) {
  const abort = new AbortController()
  const timer = setTimeout(() => abort.abort(), 90000)
  let error = ''
  let text = ''
  try {
    await stream(cfg, { oneShot: true, system: '', messages: [{ role: 'user', content: 'Reply with the single word OK.' }], tools: [] }, abort.signal, (event) => {
      if (event.type === 'error') error = event.message
      if (event.type === 'token') text += event.text
    })
  } finally {
    clearTimeout(timer)
  }
  if (abort.signal.aborted) return { ok: false, error: 'opencode did not answer within 90 seconds.' }
  return error || !text.trim() ? { ok: false, error: error || 'opencode returned an empty answer.' } : { ok: true }
}

/** Starts opencode ahead of the first message. Resolves with true if it was started. */
async function warmUp(cfg) {
  if (host && !host.closed) return false
  // An error is reported with the first message.
  return acquire(cfg).then((target) => { release(target); return true }, () => false)
}

/** The chat was deleted in Bloub: delete opencode's copy too. */
function forget(conversationId) {
  const session = host?.sessions.get(conversationId)
  if (session) dropSession(host, session)
}

/** Stops opencode; `now` is for quitting the app. */
function shutdown({ now = false } = {}) {
  if (now || (host && !host.busy)) void stopHost(host, { now })
}

module.exports = { configure, stream, status, ping, warmUp, forget, shutdown }
