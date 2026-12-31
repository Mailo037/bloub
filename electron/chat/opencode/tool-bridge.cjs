// Offers Bloub's own tools (body, animations, files ...) to opencode as a tiny
// MCP server. It listens on 127.0.0.1 only and wants a random token that is
// handed to the opencode process through its environment.
const http = require('node:http')
const { randomBytes, timingSafeEqual } = require('node:crypto')

const BODY_MAX = 4 * 1024 * 1024
const KEEP_ALIVE_MS = 5000
const PROTOCOL = '2025-11-25'

function sameToken(given, expected) {
  const a = Buffer.from(String(given || ''))
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > BODY_MAX) {
        reject(new Error('body too large'))
        req.destroy()
      } else chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

/**
 * tools: [{ name, description, parameters }]
 * callTool({ name, args, sessionId, signal }) -> MCP result { content: [...], isError? }
 */
async function createToolBridge({ tools, callTool }) {
  const token = randomBytes(32).toString('hex')
  let port = 0

  const server = http.createServer(async (req, res) => {
    const reply = (status, payload) => {
      res.writeHead(status, payload ? { 'Content-Type': 'application/json' } : undefined)
      res.end(payload ? JSON.stringify(payload) : undefined)
    }
    // A web page can reach localhost too: no browser origin, no foreign host name.
    if (req.headers.origin || req.headers.host !== `127.0.0.1:${port}`) return reply(403)
    if (!sameToken(req.headers.authorization, `Bearer ${token}`)) return reply(401)
    if (req.method !== 'POST') return reply(405)
    let message
    try {
      message = JSON.parse(await readBody(req))
    } catch {
      return reply(400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })
    }
    if (!message || message.id === undefined) return reply(202) // notification
    const result = (value) => reply(200, { jsonrpc: '2.0', id: message.id, result: value })
    if (message.method === 'initialize') {
      const wanted = message.params?.protocolVersion
      return result({
        protocolVersion: typeof wanted === 'string' && wanted <= PROTOCOL ? wanted : PROTOCOL,
        capabilities: { tools: {} },
        serverInfo: { name: 'bloub', version: '1.0.0' }
      })
    }
    if (message.method === 'ping') return result({})
    if (message.method === 'tools/list') {
      return result({ tools: tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.parameters })) })
    }
    if (message.method !== 'tools/call') {
      return reply(200, { jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'Method not found' } })
    }
    // Tools can take a while (shell, drawing). A silent response gets dropped by
    // opencode 1.x, so answer as an event stream with keep-alive comments.
    const gone = new AbortController()
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' })
    res.write(': working\n\n')
    const alive = setInterval(() => res.write(': working\n\n'), KEEP_ALIVE_MS)
    res.on('close', () => { clearInterval(alive); gone.abort() })
    let value
    try {
      value = await callTool({
        name: String(message.params?.name || ''),
        args: message.params?.arguments || {},
        sessionId: message.params?._meta?.['ai.opencode/sessionID'],
        signal: gone.signal
      })
    } catch (error) {
      value = { content: [{ type: 'text', text: error?.message || String(error) }], isError: true }
    }
    clearInterval(alive)
    if (!res.writableEnded && !res.destroyed) {
      res.end(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: message.id, result: value })}\n\n`)
    }
  })
  server.requestTimeout = 0

  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  port = server.address().port
  server.unref()

  return {
    url: `http://127.0.0.1:${port}/mcp`,
    token,
    close() {
      server.close()
      server.closeAllConnections?.()
    }
  }
}

module.exports = { createToolBridge }
