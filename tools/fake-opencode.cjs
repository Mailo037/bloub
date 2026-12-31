// Stand-in for `opencode acp` used by test-opencode.cjs: speaks the same
// protocol over stdin/stdout and calls Bloub's tools over MCP. No model, no network.
const fs = require('node:fs')
const path = require('node:path')

if (process.argv.includes('--version')) {
  console.log(process.env.FAKE_OPENCODE_VERSION || 'opencode v9.9.9')
  process.exit(0)
}

const LOG = process.env.FAKE_OPENCODE_LOG
const log = (entry) => fs.appendFileSync(LOG, JSON.stringify(entry) + '\n')
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n')
const sessions = new Map()
const answers = new Map()
let nextSession = 1
let nextRequest = 1
log({ event: 'start', db: process.env.OPENCODE_DB, password: process.env.OPENCODE_SERVER_PASSWORD })

function options(session) {
  const select = (id, category, currentValue, values) => ({ id, category, type: 'select', currentValue, options: values.map(([value, name]) => ({ value, name })) })
  return [
    select('model', 'model', session.model, [
      ['opencode/big-pickle', 'OpenCode / Big Pickle'],
      ['opencode/muse-ember-1.0-free', 'OpenCode / Muse Ember 1.0 Free'],
      ['opencode/muse-ember-1.1-free', 'OpenCode / Muse Ember 1.1 Free'],
      ['openai/gpt-test', 'OpenAI / GPT Test']
    ]),
    ...(session.model === 'openai/gpt-test' ? [select('effort', 'thought_level', session.effort, [['low', 'Low'], ['high', 'High'], ['default', 'Default']])] : []),
    select('mode', 'mode', session.mode, process.env.FAKE_OPENCODE_NO_AGENT ? [['build', 'Build']] : [['bloub', 'bloub'], ['bloub-plain', 'bloub-plain'], ['build', 'Build']])
  ]
}

async function callTool(name, args) {
  const config = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'opencode.json'), 'utf8'))
  const { url, headers } = config.mcp.bloub
  const auth = headers.Authorization.replace(/\{env:(\w+)\}/, (_, key) => process.env[key])
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: auth },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })
  })
  const data = (await res.text()).split('\n').find((line) => line.startsWith('data: '))
  return JSON.parse(data.slice(6)).result
}

async function prompt(session, blocks) {
  const update = (value) => send({ method: 'session/update', params: { sessionId: session.id, update: value } })
  const say = (text) => update({ sessionUpdate: 'agent_message_chunk', messageId: 'm', content: { type: 'text', text } })
  const tool = async (name, args) => {
    const toolCallId = `call_${nextRequest++}`
    update({ sessionUpdate: 'tool_call', toolCallId, title: `bloub_${name}`, status: 'pending', rawInput: {} })
    update({ sessionUpdate: 'tool_call_update', toolCallId, title: `bloub_${name}`, status: 'in_progress', rawInput: args })
    const result = await callTool(name, args)
    log({ event: 'tool-result', name, session: session.id, result })
    return result
  }
  const text = blocks[blocks.length - 1].text || ''
  session.prompts++
  if (text.includes('AUTH')) throw { code: -32000, message: 'Authentication required' }
  if (text.includes('FAIL')) throw { code: -32603, message: 'Internal error: mock failure 500' }
  if (text.includes('CRASH')) process.exit(3)
  if (text.includes('SLOW')) {
    say('partial ')
    await new Promise((resolve) => { session.cancel = resolve })
    return { stopReason: 'cancelled' }
  }
  if (text.includes('LONGWAIT')) {
    update({ sessionUpdate: 'session_info_update', _meta: { 'opencode/retry': { attempt: 2, nextRetryAt: new Date(Date.now() + 3600000).toISOString(), error: { message: 'Free usage exceeded' } } } })
    await new Promise((resolve) => { session.cancel = resolve })
    return { stopReason: 'cancelled' }
  }
  if (text.includes('PERMISSION')) {
    const id = `p${nextRequest++}`
    const answer = new Promise((resolve) => answers.set(id, resolve))
    send({ id, method: 'session/request_permission', params: { sessionId: session.id, options: [{ optionId: 'once', kind: 'allow_once' }, { optionId: 'reject', kind: 'reject_once' }] } })
    say(`permission=${(await answer).outcome.optionId}`)
    return { stopReason: 'end_turn' }
  }
  if (text.includes('TOOLS')) {
    say('Working. ')
    const results = await Promise.all([tool('pet_animate', { animation: 'aha', note: 'hop' }), tool('pet_get_state', { note: 'look' })])
    say(`results=${results.map((r) => (r.isError ? 'error' : 'ok')).join(',')}`)
    return { stopReason: 'end_turn' }
  }
  if (text.includes('pc_ tools do not work')) {
    await tool('pc_look', {})
    return { stopReason: 'end_turn' }
  }
  if (text.includes('SCREENSHOT')) {
    await tool('desktop_screenshot', {})
    return { stopReason: 'end_turn' }
  }
  if (text.includes('COMPUTER')) {
    let last = await tool('pc_look', {})
    for (let i = 0; i < 15 && !last.isError; i++) last = await tool('pc_click', { element: i })
    say(last.content.map((c) => c.type === 'image' ? `[${c.data}]` : c.text).join(' '))
    return { stopReason: 'end_turn' }
  }
  if (text.includes('LOOP')) {
    let refused = 0
    for (let i = 0; i < 30 && !session.cancelled; i++) if ((await tool('pet_get_state', { note: `n${i}` })).isError) refused++
    say(`refused=${refused}`)
    return { stopReason: 'end_turn' }
  }
  say(`grüße ${session.prompts} `)
  say(`via ${session.model} as ${session.mode}`)
  return { stopReason: 'end_turn' }
}

const methods = {
  initialize: () => ({ protocolVersion: 1, agentInfo: { name: 'OpenCode', version: '9.9.9' }, agentCapabilities: { sessionCapabilities: { close: {}, list: {}, delete: {} } } }),
  'session/new': async () => {
    await new Promise((resolve) => setTimeout(resolve, 30))
    const session = { id: `ses_${nextSession++}`, model: 'opencode/big-pickle', effort: 'low', mode: 'bloub', prompts: 0 }
    sessions.set(session.id, session)
    return { sessionId: session.id, configOptions: options(session) }
  },
  'session/set_config_option': ({ sessionId, configId, value }) => {
    const session = sessions.get(sessionId)
    session[configId] = value
    return { configOptions: options(session) }
  },
  'session/list': () => ({ sessions: [{ sessionId: 'ses_old', cwd: process.cwd() }, { sessionId: 'ses_foreign', cwd: '/somewhere/else' }] }),
  'session/delete': () => ({}),
  'session/prompt': ({ sessionId, prompt: blocks }) => prompt(sessions.get(sessionId), blocks)
}

let buffer = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  buffer += chunk
  let end
  while ((end = buffer.indexOf('\n')) >= 0) {
    const message = JSON.parse(buffer.slice(0, end))
    buffer = buffer.slice(end + 1)
    if (!message.method) {
      answers.get(message.id)?.(message.result)
      continue
    }
    log({ event: message.method, params: message.params })
    if (message.method === 'session/cancel') {
      const session = sessions.get(message.params.sessionId)
      session.cancelled = true
      session.cancel?.()
      continue
    }
    Promise.resolve().then(() => methods[message.method](message.params)).then(
      (result) => send({ id: message.id, result }),
      (error) => send({ id: message.id, error: { code: error.code ?? -32603, message: error.message } })
    )
  }
})
process.stdin.on('end', () => { log({ event: 'end' }); process.exit(0) })
