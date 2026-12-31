// Stopping, deleting or sending while the agent searches files.
// Plain Node, no app needed; run with: node tools/test-search-stop.cjs
const assert = require('node:assert/strict')
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const agent = require('../electron/chat/agent.cjs')
const history = require('../electron/chat/history.cjs')

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bloub-search-stop-'))
const userData = path.join(root, 'data')
const folder = path.join(root, 'folder')
fs.mkdirSync(userData)
fs.mkdirSync(folder)
// Every file keeps the slow pattern below busy for a while, so the search is always interrupted.
for (let i = 0; i < 60; i++) fs.writeFileSync(path.join(folder, `${i}.txt`), `${'a'.repeat(20)}!`)

// First answer: search the folder. Every other answer: plain text.
const server = http.createServer((req, res) => {
  let body = ''
  req.on('data', (chunk) => (body += chunk))
  req.on('end', () => {
    const last = JSON.parse(body).messages.at(-1)
    const send = (delta, finish) => res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`)
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    if (last.role === 'user' && JSON.stringify(last.content).includes('search')) {
      const args = JSON.stringify({ path: folder, pattern: '(a+)+b' })
      send({ tool_calls: [{ index: 0, id: 'call-1', function: { name: 'fs_search', arguments: args } }] })
      send({}, 'tool_calls')
    } else {
      send({ content: 'ok' })
      send({}, 'stop')
    }
    res.end('data: [DONE]\n\n')
  })
})

const say = (text) => [{ type: 'text', text }]
const roles = (id) => history.loadRecords(userData, 0, id).map((r) => (r.toolCalls ? 'calls' : r.role))
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** Start a search and run the steps while it is busy, one directly after the other like IPC messages. */
async function during(chat, id, steps) {
  let started
  const searching = new Promise((resolve) => (started = resolve))
  const turn = chat.runTurn(say('search'), (ev) => ev.type === 'tools' && started(), id)
  await searching
  const results = []
  await Promise.all(steps.map((step) => new Promise((resolve) => setTimeout(() => resolve(results.push(step())), 30))))
  await turn
  await Promise.all(results)
  await wait(20)
}

server.listen(0, '127.0.0.1', async () => {
  try {
    const cfg = {
      chat: {
        ...agent.chatDefaults(),
        protocol: 'openai-completions',
        baseUrl: `http://127.0.0.1:${server.address().port}`,
        apiKey: 'test',
        model: 'test',
        toolsEnabled: true,
        fileAccess: 'read',
        grants: [{ path: folder }]
      }
    }
    history.init(userData)
    const chat = agent.createChat({ userData, getCfg: () => cfg, onPetAction() {}, memoryFilePath: path.join(root, 'memory.md') })
    const newChat = () => {
      const { id } = history.createChat(userData, 'Test')
      history.renameChat(userData, id, 'Test', true)
      return id
    }
    const ordered = ['user', 'calls', 'tool', 'assistant', 'user', 'assistant']

    let id = newChat()
    const begin = performance.now()
    await during(chat, id, [() => chat.abort(id), () => chat.runTurn(say('next'), () => {}, id)])
    assert.deepEqual(roles(id), ordered, 'Stop, then a new message')
    assert.match(history.loadRecords(userData, 0, id)[2].content, /stopped by the user/)
    console.log(`Stopped search ended after ${Math.round(performance.now() - begin)} ms.`)

    id = newChat()
    await during(chat, id, [() => chat.runTurn(say('next'), () => {}, id)])
    assert.deepEqual(roles(id), ordered, 'A new message without Stop')

    id = newChat()
    await during(chat, id, [() => chat.abort(id), () => history.deleteChat(userData, id)])
    assert.equal(history.getChat(userData, id), null, 'a deleted chat stays deleted')
    assert.ok(!history.listChats(userData).some((c) => c.id === id))

    console.log('Stop, new message and delete during a file search passed.')
  } catch (error) {
    console.error(error)
    process.exitCode = 1
  } finally {
    server.close()
    server.closeAllConnections()
    fs.rmSync(root, { recursive: true, force: true })
  }
})
