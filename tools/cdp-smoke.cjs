// CDP smoke test of the bar under Bloub: send a message, see an answer or an error,
// step back with Esc until only the grip is left. Needs a running app on port 9222.
const http = require('node:http')

function get(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      let d = ''
      res.on('data', (c) => (d += c))
      res.on('end', () => resolve(JSON.parse(d)))
    }).on('error', reject)
  })
}

async function main() {
  let targets = null
  for (let i = 0; i < 20 && !targets; i++) {
    try {
      targets = await get('http://127.0.0.1:9222/json')
    } catch {
      await new Promise((r) => setTimeout(r, 500))
    }
  }
  if (!targets) throw new Error('debug port not reachable')
  const pet = targets.find((t) => t.url.includes('index.html'))
  if (!pet) throw new Error('pet window target not found')

  const ws = new WebSocket(pet.webSocketDebuggerUrl)
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej })
  let id = 0
  const pending = new Map()
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data)
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)(msg.result ?? msg.error)
      pending.delete(msg.id)
    }
  }
  function send(method, params = {}) {
    return new Promise((resolve) => {
      id++
      pending.set(id, resolve)
      ws.send(JSON.stringify({ id, method, params }))
    })
  }
  async function evalJs(expr) {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })
    if (r?.exceptionDetails) throw new Error('eval failed: ' + JSON.stringify(r.exceptionDetails).slice(0, 400))
    return r?.result?.value
  }

  const geo = await evalJs(`JSON.stringify((() => { const b = document.getElementById('bot').getBoundingClientRect(); return { x: b.left + b.width/2, y: b.top + b.height/2 } })())`).then(JSON.parse)

  const check = async (name, expr) => {
    const ok = await evalJs(expr)
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}`)
    if (!ok) process.exitCode = 1
  }

  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: geo.x, y: geo.y })
  await new Promise((r) => setTimeout(r, 600))
  await check('the bar opens when the mouse is near', `!document.getElementById('chat-dock').classList.contains('pet-compact')`)

  // Without an API key this shows the error
  await evalJs(`
    (() => {
      const input = document.getElementById('chat-input')
      input.value = 'smoke test ping'
      input.dispatchEvent(new Event('input', { bubbles: true }))
      document.getElementById('send').click()
    })()
  `)
  await new Promise((r) => setTimeout(r, 4000))
  await check('an answer is there', `!document.getElementById('reply').classList.contains('hidden')`)
  console.log('     ', await evalJs(`document.getElementById('reply-body').textContent.slice(0, 200)`))

  // Esc goes one step back each time: stop, hide the answer, shrink
  for (let i = 0; i < 3; i++) {
    await evalJs(`document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`)
    await new Promise((r) => setTimeout(r, 1800))
  }
  await check('Esc leads back to the grip', `document.getElementById('chat-dock').classList.contains('pet-compact')`)

  ws.close()
  console.log(process.exitCode ? 'SMOKE FAIL' : 'SMOKE OK')
}

main().catch((e) => {
  console.error('SMOKE FAIL:', e.message)
  process.exit(1)
})
