// The packed app with an AI server of its own: every protocol, with Bloub's own code and with
// the library, a tool call, and the speech engine. Nothing leaves this PC.
// node packed.cjs <exe> [quick]
const { spawn, execFileSync } = require('node:child_process')
const fs = require('node:fs'), http = require('node:http'), os = require('node:os'), path = require('node:path')
const { pathToFileURL } = require('node:url')
const [file, mode] = process.argv.slice(2)
const exe = path.resolve(file)
const root = process.env.REPO || path.join(__dirname, '../..')
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const until = async (check, what, ms = 45000) => {
  for (const end = Date.now() + ms; Date.now() < end; await wait(200)) { const v = await Promise.resolve().then(check).catch(() => null); if (v) return v }
  throw new Error('timed out: ' + what)
}
const sse = (res, events) => { res.writeHead(200, { 'content-type': 'text/event-stream' }); for (const e of events) res.write(`${e.type && e.type !== 'x' ? `event: ${e.type}\n` : ''}data: ${typeof e === 'string' ? e : JSON.stringify(e)}\n\n`); res.end() }
const seen = []
const server = http.createServer((req, res) => {
  let body = ''
  req.on('data', (d) => { body += d }).on('end', () => {
    const json = JSON.parse(body || '{}'), at = req.url.split('?')[0]
    seen.push({ at, agent: req.headers['user-agent'], tools: json.tools?.length ?? 0, model: json.model })
    const text = `Hello from ${at}`
    if (at.endsWith('/chat/completions')) {
      const asked = json.messages.at(-1)
      const tool = JSON.stringify(asked).includes('USE A TOOL') && json.tools?.some((t) => t.function.name === 'system_info')
      const chunk = (delta, finish_reason = null) => ({ id: 'c', object: 'chat.completion.chunk', created: 1, model: json.model, choices: [{ index: 0, delta, finish_reason }] })
      return sse(res, tool
        ? [chunk({ role: 'assistant', tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'system_info', arguments: '{}' } }] }), chunk({}, 'tool_calls'), '[DONE]']
        : [chunk({ role: 'assistant', content: asked.role === 'tool' ? `Tool said ${String(asked.content).length > 20 ? 'something' : 'nothing'}` : text }), chunk({}, 'stop'), '[DONE]'])
    }
    if (at.endsWith('/responses')) {
      const item = { id: 'm1', type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text, annotations: [] }] }
      return sse(res, [
        { type: 'response.created', response: { id: 'r', status: 'in_progress', output: [] } },
        { type: 'response.output_item.added', output_index: 0, item: { ...item, status: 'in_progress', content: [] } },
        { type: 'response.content_part.added', output_index: 0, content_index: 0, item_id: 'm1', part: { type: 'output_text', text: '', annotations: [] } },
        { type: 'response.output_text.delta', output_index: 0, content_index: 0, item_id: 'm1', delta: text },
        { type: 'response.output_text.done', output_index: 0, content_index: 0, item_id: 'm1', text },
        { type: 'response.output_item.done', output_index: 0, item },
        { type: 'response.completed', response: { id: 'r', status: 'completed', output: [item], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } } } }
      ])
    }
    if (at.endsWith('/messages')) return sse(res, [
      { type: 'message_start', message: { id: 'm', type: 'message', role: 'assistant', model: json.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
      { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 2 } },
      { type: 'message_stop' }
    ])
    res.writeHead(404).end('{}')
  })
})
let failed = 0
const check = (ok, text) => { console.log(ok ? 'PASS' : 'FAIL', text); if (!ok) failed++ }

async function main() {
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const base = `http://127.0.0.1:${server.address().port}`
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'bloub-packed-'))
  fs.writeFileSync(path.join(profile, 'bloub-pet.config.json'), JSON.stringify({ onboarded: true, color: 'bleu', chat: { baseUrl: base + '/v1', protocol: 'openai-completions', model: 'local', toolsEnabled: true } }))
  const began = Date.now()
  const app = spawn(exe, [...(process.platform === 'linux' ? ['--no-sandbox'] : []), `--user-data-dir=${profile}`, '--remote-debugging-port=0'], { stdio: ['ignore', 'pipe', 'pipe'] })
  let log = ''
  for (const s of [app.stdout, app.stderr]) s.on('data', (d) => { log += d })
  let port
  try {
    port = await until(() => fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0], 'the app starts', 90000)
    const target = (page) => until(async () => (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((t) => t.url.endsWith('/' + page)), page)
    const connect = async (page) => {
      const ws = new WebSocket((await target(page)).webSocketDebuggerUrl)
      await new Promise((r, j) => { ws.onopen = r; ws.onerror = j })
      let id = 0; const open = new Map()
      ws.onmessage = ({ data }) => { const m = JSON.parse(data); open.get(m.id)?.(m); open.delete(m.id) }
      const send = (method, params) => new Promise((r) => { open.set(++id, r); ws.send(JSON.stringify({ id, method, params })) })
      return { send, run: async (expression) => { const { result } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? 'script failed'); return result.result.value } }
    }
    const pet = await connect('index.html')
    await until(() => pet.run('!!window.bloubPet && document.querySelectorAll("#bot *").length > 3'), 'Bloub is drawn')
    check(true, `the app shows Bloub after ${Math.round((Date.now() - began) / 100) / 10} s`)
    if (mode === 'quick') return
    const link = JSON.parse(await pet.run('window.bloubPet.recallExtensionFolder().then((r) => JSON.stringify(r))'))
    check(link.ok && fs.readdirSync(link.folder).includes('manifest.json'), `the browser extension is copied ${link.error ?? ''}`)
    const lib = await import(pathToFileURL(path.join(root, 'node_modules/@mariozechner/pi-ai/dist/models.js')).href)
    const known = (provider, api) => lib.getModels(provider).find((m) => m.api === api && m.reasoning).id
    const openai = known('openai', 'openai-responses')
    const key = await pet.run(`window.bloubPet.setApiKey('test-key').then((r) => JSON.stringify(r))`)
    console.log('     key:', key)
    await pet.run('window.bloubPet.openChatWindow()')
    const chat = await connect('chat.html')
    await wait(1500)
    const turn = async (cfg, text) => {
      await pet.run(`window.bloubPet.getConfig().then((c) => window.bloubPet.updateConfig({ chat: ${JSON.stringify(cfg)} }))`)
      await wait(300)
      await pet.run(`window.bloubPet.setApiKey('test-key')`) // belongs to the address
      const from = seen.length
      const id = await chat.run(`window.bloubPet.newChat ? window.bloubPet.newChat('t').then((c) => c.id ?? c) : ''`)
      const outcome = await chat.run(`Promise.race([window.bloubPet.sendChat({ text: ${JSON.stringify(text)}, attachmentIds: [], chatId: ${JSON.stringify(id)} }).then(() => 'sent', (e) => 'error ' + e.message), new Promise((r) => setTimeout(r, 25000, 'no end'))])`)
      const saved = await chat.run(`window.bloubPet.getChat(${JSON.stringify(id)}).then((c) => JSON.stringify(c))`)
      return { outcome, saved, requests: seen.slice(from) }
    }
    for (const [protocol, end, model, url] of [
      ['openai-completions', '/chat/completions', openai, base + '/v1'],
      ['openai-responses', '/responses', openai, base + '/v1'],
      ['anthropic-messages', '/messages', known('anthropic', 'anthropic-messages'), base]
    ]) for (const reasoningLevel of ['', 'low']) {
      const t = await turn({ baseUrl: url, protocol, model: reasoningLevel ? model : 'local', reasoningLevel }, 'Say hello')
      const answered = t.outcome === 'sent' && /Hello from [^"]+/.test(t.saved) && t.requests.some((r) => r.at.endsWith(end))
      check(answered, `${protocol}, ${reasoningLevel ? `library, ${model}` : 'own code'}: ${answered ? (({ at, tools, agent }) => `${at} ${tools} tools, ${agent}`)(t.requests.find((r) => r.tools) ?? t.requests[0]) : JSON.stringify(t).slice(0, 900)}`)
    }
    const t = await turn({ baseUrl: base + '/v1', protocol: 'openai-completions', model: 'local', reasoningLevel: '' }, 'USE A TOOL')
    check(/Tool said something/.test(t.saved), `a tool call goes there and back (${t.requests.length} requests)`)
    await wait(800)
    if (process.env.SHOT) for (const [name, page] of [['chat', chat], ['pet', pet]]) {
      const { result } = await page.send('Page.captureScreenshot', { format: 'jpeg', quality: 60 })
      if (result?.data) { fs.writeFileSync(`${process.env.SHOT}-${name}.jpg`, Buffer.from(result.data, 'base64')); console.log(`SHOT ${name} ${result.data}`) }
    }
    // Only whether the engine loads. No model, no download.
    const asar = path.join(process.platform === 'darwin' ? '' : path.dirname(exe), 'resources', 'app.asar')
    const engine = execFileSync(exe, ['-e', `const s = require(${JSON.stringify(path.join(asar, 'node_modules/sherpa-onnx-node'))}); console.log(typeof s.OfflineRecognizer, s.version || '')`], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, encoding: 'utf8' }).trim()
    check(engine.startsWith('function'), `the speech engine loads (${engine})`)
  } catch (error) {
    console.log(log.slice(-3000)); throw error
  } finally {
    if (process.platform === 'win32') try { execFileSync('taskkill', ['/PID', String(app.pid), '/T', '/F']) } catch {} else app.kill()
    server.close()
  }
}
main().then(() => process.exit(failed ? 1 : 0), (e) => { console.error('FAIL', e.message); process.exit(1) })
