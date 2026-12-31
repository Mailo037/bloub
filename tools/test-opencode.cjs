// Tests the local opencode backend with the real agent loop and a fake opencode
// (tools/fake-opencode.cjs). No Electron, no network, no login needed.
//   node tools/test-opencode.cjs
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const assert = require('node:assert/strict')

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bloub-opencode-'))
const bin = path.join(root, 'bin')
fs.mkdirSync(bin)
const win = process.platform === 'win32'
const fakeBinary = path.join(bin, win ? 'opencode.cmd' : 'opencode')
const fakeScript = path.join(__dirname, 'fake-opencode.cjs')
fs.writeFileSync(fakeBinary, win ? `@"${process.execPath}" "${fakeScript}" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${fakeScript}" "$@"\n`, { mode: 0o755 })
const logFile = path.join(root, 'fake.log')
process.env.FAKE_OPENCODE_LOG = logFile

const { createChat, chatDefaults } = require('../electron/chat/agent.cjs')
const history = require('../electron/chat/history.cjs')
const opencode = require('../electron/chat/opencode/index.cjs')
const provider = require('../electron/chat/provider.cjs')
const savedModels = require('../electron/chat/saved-models.cjs')
const { findOpencode } = require('../electron/chat/opencode/locate.cjs')

const logged = (event) => fs.readFileSync(logFile, 'utf8').trim().split('\n').map((line) => JSON.parse(line)).filter((e) => !event || e.event === event)
const deleted = () => logged('session/delete').map((e) => e.params.sessionId)
const lastPrompt = () => logged('session/prompt').pop().params.prompt.map((b) => b.text || `[${b.type} ${b.data}]`).join('\n')

const config = {
  shape: 'cercle', color: 'encre', expression: 'neutre', ballSize: 200,
  chat: { ...chatDefaults(), backend: 'opencode', opencodePath: fakeBinary, pcControl: 'never' }
}
const petActions = []
/** Mouse and keyboard, without a PC behind them. */
const pcSteps = []
const pc = {
  turn: ({ vision }) => ({
    usable: true,
    run: async (name, args) => { pcSteps.push(name); return { ok: true, content: `did ${name} ${args.element ?? ''}`.trim() } },
    afterRound: async () => ({ text: `<screen>${pcSteps.length}</screen>`, picture: vision ? { mime: 'image/png', data: `shot${pcSteps.length}` } : null }),
    miss() {},
    end() { pcSteps.push('end') }
  })
}
const chat = createChat({
  userData: root,
  getCfg: () => config,
  onPetAction: async (action) => { petActions.push(action) },
  memoryFilePath: path.join(root, 'memory.json'),
  takeScreenshot: async () => ({ ok: true, mime: 'image/png', data: 'screen', width: 10, height: 10 }),
  pc
})

async function ask(text, chatId, { stopOnText, picture } = {}) {
  const events = []
  let answer = ''
  const turn = chat.runTurn([...(picture ? [{ type: 'image', mime: 'image/png', data: picture }] : []), { type: 'text', text }], (event) => {
    events.push(event)
    if (event.type === 'token') {
      answer += event.text
      if (stopOnText) setTimeout(() => chat.abort(chatId), 0)
    }
    if (event.type === 'clear') answer = ''
  }, chatId)
  await turn
  return { answer: answer.trim(), events, error: events.find((e) => e.type === 'error')?.message, notes: events.filter((e) => e.type === 'note').map((e) => e.text) }
}

const newChat = () => {
  const { id } = history.createChat(root)
  history.renameChat(root, id, 'Test', true) // manual title: no extra title request
  return id
}

const tests = {
  'finds opencode on the PATH, through npm shims and in a given folder': () => {
    const home = path.join(root, 'nobody')
    assert.equal(findOpencode({ env: { PATH: bin }, home }), fakeBinary)
    assert.equal(findOpencode({ override: bin }), fakeBinary)
    assert.equal(findOpencode({ override: 'opencode' }), null, 'relative paths are refused')
    const other = path.join(root, win ? 'cmd.exe' : 'sh')
    fs.writeFileSync(other, '')
    assert.equal(findOpencode({ override: other }), null, 'other programs are refused')
    const npm = path.join(root, 'npm')
    const exe = path.join(npm, 'node_modules', '@opencode', 'cli', 'bin', 'opencode.exe')
    fs.mkdirSync(path.dirname(exe), { recursive: true })
    fs.writeFileSync(exe, '')
    fs.writeFileSync(path.join(npm, 'opencode.cmd'), '')
    assert.equal(findOpencode({ override: path.join(npm, 'opencode.cmd') }), exe)
    const pnpm = path.join(root, 'pnpm')
    fs.mkdirSync(path.join(pnpm, 'global'), { recursive: true })
    fs.writeFileSync(path.join(pnpm, 'global', 'opencode.exe'), '')
    fs.writeFileSync(path.join(pnpm, 'opencode.cmd'), '@"%~dp0\\global\\opencode.exe" %*')
    assert.equal(findOpencode({ override: path.join(pnpm, 'opencode.cmd') }), path.join(pnpm, 'global', 'opencode.exe'))
    // Older npm packages start a script with node: never take node.exe for opencode.
    const old = path.join(root, 'old')
    fs.mkdirSync(old)
    fs.writeFileSync(path.join(old, 'node.exe'), '')
    fs.writeFileSync(path.join(old, 'opencode.cmd'), 'IF EXIST "%dp0%\\node.exe" (SET "_prog=%dp0%\\node.exe")\r\n"%_prog%" "%dp0%\\node_modules\\opencode-ai\\bin\\opencode" %*')
    assert.equal(findOpencode({ override: path.join(old, 'opencode.cmd') }), path.join(old, 'opencode.cmd'))
  },

  'status lists models and picks the newest free Muse Ember': async () => {
    const idle = await opencode.status(config.chat)
    assert.equal(idle.installed, true)
    assert.equal(fs.existsSync(logFile), false, 'looking up the status must not start opencode')
    const status = await opencode.status(config.chat, { start: true })
    assert.equal(status.version, '9.9.9')
    assert.equal(status.automatic, 'opencode/muse-ember-1.1-free')
    assert.deepEqual(status.models[2], { id: 'opencode/muse-ember-1.1-free', name: 'Muse Ember 1.1 Free', providerName: 'OpenCode', free: true })
    assert.equal(status.models[3].free, false)
  },

  "switches opencode's own tools off": () => {
    const written = JSON.parse(fs.readFileSync(path.join(root, 'opencode', 'opencode.json'), 'utf8'))
    assert.deepEqual(written.agent.bloub.permission, { '*': 'deny', 'bloub_*': 'allow' })
    assert.deepEqual(written.agent['bloub-plain'].permission, { '*': 'deny' })
    assert.match(written.agent.bloub.prompt, /You are Bloub/)
    assert.equal(written.mcp.bloub.headers.Authorization, 'Bearer {env:BLOUB_TOOL_TOKEN}', 'the token stays out of the file')
  },

  'locks the HTTP API of opencode and removes leftovers of a crash': () => {
    assert.match(logged('start')[0].password, /^[0-9a-f]{64}$/)
    assert.deepEqual(deleted(), ['ses_old'], 'sessions of other folders stay')
  },

  'keeps one session per chat and sends only the new message': async () => {
    const id = newChat()
    assert.equal((await ask('hallo', id)).answer, 'grüße 1 via opencode/muse-ember-1.1-free as bloub')
    assert.match(lastPrompt(), /^<context>\nCurrent Local Date & Time: /)
    assert.equal((await ask('und jetzt', id)).answer, 'grüße 2 via opencode/muse-ember-1.1-free as bloub')
    assert.doesNotMatch(lastPrompt(), /conversation_so_far|hallo/)
  },

  'tool calls run through the agent loop': async () => {
    const id = newChat()
    petActions.length = 0
    const { answer, notes } = await ask('TOOLS bitte', id)
    assert.equal(answer, 'results=ok,ok')
    assert.deepEqual(notes.sort(), ['hop', 'look'])
    assert.deepEqual(petActions.map((a) => a.type), ['play_animation'])
    const roles = history.loadRecords(root, 0, id).map((r) => r.role)
    assert.deepEqual(roles, ['user', 'assistant', 'tool', 'tool', 'assistant'])
    assert.equal(history.loadRecords(root, 0, id)[1].content, 'Working. ')
  },

  'two chats at once keep their tool calls apart': async () => {
    const [a, b] = [newChat(), newChat()]
    const results = await Promise.all([ask('TOOLS a', a), ask('TOOLS b', b)])
    assert.deepEqual(results.map((r) => r.answer), ['results=ok,ok', 'results=ok,ok'])
    for (const id of [a, b]) assert.equal(history.loadRecords(root, 0, id).filter((r) => r.role === 'tool').length, 2)
  },

  'the tool budget ends a turn that keeps calling tools': async () => {
    config.chat.maxToolCallsPerTurn = 3
    const { events } = await ask('LOOP', newChat())
    config.chat.maxToolCallsPerTurn = 12
    assert.equal(events.filter((e) => e.type === 'note' && /^n\d/.test(e.text)).length, 3)
    assert.equal(events.at(-1).type, 'done')
  },

  'mouse and keyboard work with opencode, and only when they are on': async () => {
    const written = () => JSON.parse(fs.readFileSync(path.join(root, 'opencode', 'opencode.json'), 'utf8')).agent.bloub.prompt
    assert.doesNotMatch(written(), /Using the PC of the user/)
    const id = newChat()
    await ask('COMPUTER', id)
    assert.match(history.loadRecords(root, 0, id)[2].content, /Using the PC is off/)
    assert.deepEqual(pcSteps, [])
    config.chat.pcControl = 'ask'
    const used = newChat()
    const { answer } = await ask('COMPUTER', used)
    config.chat.pcControl = 'never'
    assert.match(written(), /### Using the PC of the user/)
    assert.doesNotMatch(written(), /desktop_screenshot/)
    // More steps than other tools get, and with every result the screen as it is now
    assert.deepEqual(pcSteps, ['pc_look', ...Array(15).fill('pc_click'), 'end'])
    assert.match(answer, /^did pc_click 14\s+<screen>16<\/screen> .*\[shot16\]$/)
    await ask('weiter', used)
    assert.match(lastPrompt(), /<conversation_so_far>\nUser: COMPUTER/, 'what was on the screen does not stay with opencode')
    // A screenshot does not stay either, but the picture the person sent does.
    const seen = newChat()
    await ask('hallo', seen, { picture: 'mine' })
    await ask('SCREENSHOT', seen)
    assert.doesNotMatch(lastPrompt(), /conversation_so_far/)
    await ask('weiter', seen)
    assert.match(lastPrompt(), /User: \[image\]\nhallo[^]*oldest first:\n\[image mine\]\nweiter$/)
    await ask('und noch was', seen)
    assert.doesNotMatch(lastPrompt(), /conversation_so_far|\[image/, 'once is enough')
  },

  'a check-in leaves mouse and keyboard alone': async () => {
    pcSteps.length = 0
    config.chat.pcControl = 'ask'
    const notes = []
    await chat.runAutopilot((event) => { if (event.type === 'note') notes.push(event.text) })
    assert.match(lastPrompt(), /The pc_ tools do not work in a check-in/)
    assert.deepEqual([pcSteps, notes], [[], ['⚠ Mouse and keyboard are not used in a check-in.']])
    config.chat.pcControl = 'never'
    await chat.runAutopilot(() => {})
    assert.doesNotMatch(lastPrompt(), /do not work in a check-in/)
  },

  'stopping keeps the partial answer and the next message has the context': async () => {
    const id = newChat()
    const stopped = await ask('SLOW', id, { stopOnText: true })
    assert.equal(stopped.answer, 'partial')
    assert.equal(logged('session/cancel').length > 0, true)
    assert.match((await ask('weiter', id)).answer, /^grüße 1 /, 'a stopped session is not reused')
    assert.match(lastPrompt(), /<conversation_so_far>\nUser: SLOW\n\nYou: partial/)
  },

  'refuses permission requests from opencode': async () => {
    assert.equal((await ask('PERMISSION', newChat())).answer, 'permission=reject')
  },

  'explains errors': async () => {
    const id = newChat()
    assert.match((await ask('AUTH', id)).error, /not signed in for opencode.*opencode auth login/)
    assert.equal((await ask('FAIL', newChat())).error, 'opencode: mock failure 500')
    assert.match((await ask('LONGWAIT', newChat())).error, /^opencode: Free usage exceeded\. Try again after /)
    config.chat.opencodeModel = 'gone/model'
    assert.match((await ask('hallo', newChat())).error, /does not offer "gone\/model"/)
    config.chat.opencodeModel = ''
  },

  'uses the chosen model and effort': async () => {
    Object.assign(config.chat, { opencodeModel: 'openai/gpt-test', opencodeEffort: 'high' })
    assert.deepEqual((await opencode.status(config.chat, { start: true })).levels, ['low', 'high', 'default'])
    assert.equal((await ask('hallo', newChat())).answer, 'grüße 1 via openai/gpt-test as bloub')
    assert.equal(logged('session/set_config_option').pop().params.value, 'high')
    config.chat.opencodeEffort = ''
    await ask('hallo', newChat())
    assert.equal(logged('session/set_config_option').pop().params.value, 'default')
    config.chat.opencodeModel = ''
  },

  'titles and the connection test run without tools': async () => {
    assert.equal(await provider.requestTitle(config.chat, 'Wie wird das Wetter?'), 'grüße 1 via opencode/muse-ember-1.1-free as')
    assert.match(lastPrompt(), /at most 5 words/)
    assert.deepEqual(await provider.pingProvider(config.chat), { ok: true })
    assert.equal(logged('session/set_config_option').filter((e) => e.params.value === 'bloub-plain').length, 2)
  },

  'recovers after a crash of opencode': async () => {
    const id = newChat()
    assert.match((await ask('CRASH', id)).error, /stopped unexpectedly \(exit code 3\)/)
    assert.match((await ask('hallo', id)).answer, /^grüße 1 /)
  },

  'new settings restart opencode, unchanged ones do not': async () => {
    const starts = () => logged('start').length
    const before = starts()
    await ask('hallo', newChat())
    assert.equal(starts(), before)
    config.chat.verbosity = 'concise'
    await ask('hallo', newChat())
    assert.equal(starts(), before + 1)
  },

  'a settings change does not stop an answer that is just starting': async () => {
    opencode.shutdown()
    const first = ask('hallo', newChat())
    await new Promise((resolve) => setTimeout(resolve, 10)) // opencode starts for the old settings
    config.chat.verbosity = 'detailed'
    const second = ask('hallo', newChat())
    const status = opencode.status(config.chat, { start: true, refresh: true })
    for (const { answer, error } of await Promise.all([first, second])) assert.match(answer, /^grüße 1 /, error)
    assert.equal((await status).error, '')
  },

  'deletes its copies when a chat is deleted and when it stops': async () => {
    const [a, b] = [newChat(), newChat()]
    await ask('hallo', a)
    const inA = logged('session/prompt').pop().params.sessionId
    await ask('hallo', b)
    const inB = logged('session/prompt').pop().params.sessionId
    opencode.forget(a)
    opencode.shutdown()
    await new Promise((resolve) => setTimeout(resolve, 200))
    assert.ok(deleted().includes(inA) && deleted().includes(inB))
    assert.equal(logged().pop().event, 'end', 'opencode was stopped')
  },

  'opencode 1.x keeps the chats in memory only': async () => {
    assert.equal(logged('start').pop().db, undefined)
    process.env.FAKE_OPENCODE_VERSION = '1.19.6'
    await ask('hallo', newChat())
    delete process.env.FAKE_OPENCODE_VERSION
    assert.equal(logged('start').pop().db, ':memory:')
  },

  'the tool bridge only answers opencode': async () => {
    const { url } = JSON.parse(fs.readFileSync(path.join(root, 'opencode', 'opencode.json'), 'utf8')).mcp.bloub
    const post = (headers) => fetch(url, { method: 'POST', headers, body: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' }).then((r) => r.status)
    assert.equal(await post({}), 401)
    assert.equal(await post({ Authorization: 'Bearer nope' }), 401)
    assert.equal(await post({ Origin: 'https://example.com' }), 403)
  },

  'refuses to run without the restricted agent': async () => {
    opencode.shutdown()
    process.env.FAKE_OPENCODE_NO_AGENT = '1'
    const { error } = await ask('hallo', newChat())
    delete process.env.FAKE_OPENCODE_NO_AGENT
    assert.match(error, /did not load Bloub's settings/)
  },

  'says so when opencode is missing': async () => {
    const missing = { ...config.chat, opencodePath: path.join(root, 'nowhere') }
    assert.equal((await opencode.status(missing, { start: true })).installed, false)
    assert.match((await provider.pingProvider(missing)).error, /No opencode found at/)
  },

  'says so when opencode cannot start': async () => {
    const broken = path.join(root, 'broken', win ? 'opencode.exe' : 'opencode')
    fs.mkdirSync(path.dirname(broken))
    fs.writeFileSync(broken, 'not a program', { mode: 0o644 })
    const status = await opencode.status({ ...config.chat, opencodePath: broken }, { start: true })
    assert.equal(status.installed, true)
    assert.match(status.error, /^opencode could not be started: /)
  },

  'chat menu rows switch between opencode and API models': () => {
    const status = { models: [{ id: 'openai/gpt-test', name: 'GPT Test', providerName: 'OpenAI', free: false }], levels: ['low', 'default'], automatic: 'openai/gpt-test' }
    const [row] = savedModels.opencodeChoices({}, status)
    assert.deepEqual(row.levels, ['default', 'low'])
    assert.equal(row.automatic, true)
    assert.deepEqual(savedModels.selection(row, 'low'), { backend: 'opencode', opencodeModel: 'openai/gpt-test', opencodeEffort: 'low' })
    const api = savedModels.choices({ baseUrl: 'http://localhost:1234/v1', protocol: 'openai-completions', model: 'local' }, () => false)[0]
    assert.equal(savedModels.selection(api, '').backend, 'api')
    assert.equal(savedModels.opencodeChoices({ opencodeModel: 'x/y' }, { models: [], levels: [], automatic: '' })[0].name, 'y')
  }
}

async function main() {
  let failed = 0
  for (const [name, test] of Object.entries(tests)) {
    try {
      await test()
      console.log(`PASS ${name}`)
    } catch (error) {
      failed++
      console.log(`FAIL ${name}\n${error.stack}`)
    }
  }
  opencode.shutdown({ now: true })
  history.close?.(root)
  await new Promise((resolve) => setTimeout(resolve, 300))
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  process.exit(failed ? 1 : 0)
}
void main()
