// Turns end when they should and never talk into each other: stop during a slow
// tool, a message that replaces the one before, and check-ins on Bloub's own
// initiative. Real agent, fake provider. Run with: node tools/test-turns.cjs
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const assert = require('node:assert/strict')
const provider = require('../electron/chat/provider.cjs')
const tools = require('../electron/chat/tools.cjs')
const { createChat, chatDefaults } = require('../electron/chat/agent.cjs')
const history = require('../electron/chat/history.cjs')

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const say = (text) => [{ type: 'text', text }]

/** Each call to the provider takes the next script: `(emit, signal, request) => Promise`. */
let script = []
provider.streamChat = async (_cfg, req, signal, emit) => script.shift()(emit, signal, req)
/** Text that comes word by word until someone stops it. */
const talking = (words) => async (emit, signal) => {
  for (const word of words) {
    if (signal.aborted) return
    emit({ type: 'token', text: word })
    await delay(15)
  }
}
const callTool = async (emit) => emit({ type: 'tool_call', id: 't1', name: 'shell_exec', argsJson: '{"command":"wait"}' })

let toolDone
const slowTool = () => new Promise((resolve) => { toolDone = () => resolve({ ok: true, content: 'slow result' }) })
tools.executeTool = slowTool

function setup(options = {}) {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'bloub-turns-'))
  const cfg = { chat: { ...chatDefaults(), toolsEnabled: true, shellEnabled: true } }
  const chat = createChat({ userData, getCfg: () => cfg, ...options })
  const seen = []
  return { userData, chat, seen, send: (ev) => seen.push(ev), types: () => seen.filter((ev) => ev.type !== 'title').map((ev) => ev.type) }
}

async function main() {
  // Stop while a tool runs: over at once, and the slow tool has nothing left to say.
  {
    const { chat, seen, send, types, userData } = setup()
    script = [callTool]
    const turn = chat.runTurn(say('do it'), send, 'a')
    await delay(30)
    assert.deepEqual(types(), ['tools'])
    chat.abort('a')
    await turn
    assert.deepEqual(types(), ['tools', 'done'])
    assert.equal(seen.at(-1).truncated, true)
    toolDone()
    await delay(20)
    assert.equal(types().length, 2, 'nothing after the end')
    const records = history.loadRecords(userData, 0, 'a')
    assert.deepEqual(records.map((r) => r.role), ['user', 'assistant', 'tool', 'assistant'], 'the call keeps its result')
    assert.match(records[2].content, /stopped/)
    console.log('PASS stop does not wait for a slow tool')
  }

  // A second message in the same chat replaces the first one, which stays silent from then on.
  {
    const { chat, seen, send } = setup()
    script = [talking(['old ', 'old ', 'old ', 'old ']), talking(['new ', 'words'])]
    const first = chat.runTurn(say('one'), (ev) => send({ ...ev, from: 1 }), 'a')
    await delay(25)
    const at = seen.length
    const second = chat.runTurn(say('two'), (ev) => send({ ...ev, from: 2 }), 'a')
    await Promise.all([first, second])
    assert.ok(seen.slice(0, at).some((ev) => ev.from === 1), 'the first one was talking')
    assert.ok(seen.slice(at).every((ev) => ev.from === 2), 'then only the second one')
    assert.equal(seen.filter((ev) => ev.type === 'done').length, 1)
    console.log('PASS a replaced answer does not talk into the next one')
  }

  // The same while a tool runs. The call and its result stay together in the history.
  {
    const { chat, send, userData } = setup()
    script = [callTool, talking(['sure'])]
    const first = chat.runTurn(say('one'), send, 'a')
    await delay(30)
    await Promise.all([first, chat.runTurn(say('two'), send, 'a')])
    toolDone()
    const roles = history.loadRecords(userData, 0, 'a').map((r) => r.role)
    assert.equal(roles[roles.indexOf('assistant') + 1], 'tool', roles.join(' '))
    assert.deepEqual(roles.slice(-2), ['user', 'assistant'], roles.join(' '))
    console.log('PASS a new message waits until the last call has its result')
  }

  // Stopped while the screen is captured: the picture stays out of the next message.
  {
    let captured
    const { chat, send } = setup({ takeScreenshot: () => new Promise((resolve) => { captured = () => resolve({ ok: true, mime: 'image/png', data: 'c2VjcmV0', width: 1, height: 1 }) }) })
    tools.executeTool = async (_name, _args, ctx) => { await ctx.takeScreenshot(); return { ok: true, content: 'captured' } }
    let request
    script = [callTool, async (emit, _signal, req) => { request = req; emit({ type: 'token', text: 'hi' }) }]
    const turn = chat.runTurn(say('what do you see'), send, 'a')
    await delay(30)
    chat.abort('a')
    await turn
    captured()
    await delay(10)
    await chat.runTurn(say('never mind'), send, 'a')
    assert.ok(!JSON.stringify(request).includes('c2VjcmV0'), 'no picture nobody asked for')
    tools.executeTool = slowTool
    console.log('PASS a stopped screenshot is not sent later')
  }

  // Another chat goes on undisturbed.
  {
    const { chat, seen, send } = setup()
    script = [talking(['a ', 'a ', 'a ']), talking(['b ', 'b ', 'b '])]
    await Promise.all([chat.runTurn(say('one'), send, 'a'), chat.runTurn(say('two'), send, 'b')])
    for (const id of ['a', 'b']) assert.equal(seen.filter((ev) => ev.chatId === id && ev.type === 'token').length, 3, `chat ${id} is complete`)
    console.log('PASS two chats answer side by side')
  }

  // A check-in: Stop ends it for everyone who shows it, a real message makes it go away without a word.
  {
    const { chat, send, types } = setup()
    script = [talking(['by ', 'the ', 'way ', '… '])]
    const tick = chat.runAutopilot(send)
    await delay(25)
    chat.abort()
    await tick
    assert.equal(types().at(-1), 'done')
    assert.equal(chat.isBusy(), false)

    // The chat window stops it by the chat it shows.
    script = [talking(['by ', 'the ', 'way ', '… '])]
    const again = chat.runAutopilot(send)
    await delay(25)
    chat.abort('a')
    await again
    assert.equal(script.length, 0)
    assert.deepEqual(types().slice(-2), ['token', 'done'])

    const next = setup()
    script = [talking(['by ', 'the ', 'way ', '… ']), talking(['answer'])]
    const second = next.chat.runAutopilot((ev) => next.send({ ...ev, from: 'tick' }))
    await delay(25)
    const at = next.seen.length
    await Promise.all([next.chat.runTurn(say('hey'), next.send, 'a'), second])
    assert.ok(next.seen.slice(at).every((ev) => ev.from !== 'tick'), 'the check-in is quiet')
    assert.equal(next.types().at(-1), 'done')
    console.log('PASS a check-in ends properly and makes way for a message')
  }
}

main().then(() => process.exit(0)).catch((error) => { console.error('FAIL', error); process.exit(1) })
