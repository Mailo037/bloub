// Runs in every Bloub page before its own scripts. It gives electron/preload.cjs the two parts
// of Electron it needs, so both versions share one bridge. The host puts wire.js before this
// and calls `bloubPage(preload)` with the preload as a function.
function bloubPage(preload) {
  const wire = globalThis.bloubWire
  delete globalThis.bloubWire
  const tauri = globalThis.__TAURI_INTERNALS__
  const post = (message) => tauri.invoke('page', { text: wire.pack(message) })
  const listeners = new Map()
  const waiting = new Map()
  let next = 0

  const ipcRenderer = {
    send: (channel, ...args) => void post({ send: channel, args }),
    invoke: (channel, ...args) => new Promise((resolve, reject) => {
      const id = ++next
      waiting.set(id, { resolve, reject })
      post({ invoke: channel, id, args }).catch(reject)
    }),
    on(channel, listener) {
      if (!listeners.has(channel)) listeners.set(channel, new Set())
      listeners.get(channel).add(listener)
      return ipcRenderer
    },
    removeListener(channel, listener) {
      listeners.get(channel)?.delete(listener)
      return ipcRenderer
    }
  }

  // The mouse goes through this window, so Windows sends it no moves. The page still wants to know.
  let under = null
  function pointer({ x, y }) {
    const target = document.elementFromPoint(x, y) || (under && document.documentElement)
    under = document.elementFromPoint(x, y)
    if (!target) return
    const at = { clientX: x, clientY: y, bubbles: true, cancelable: true, view: window }
    target.dispatchEvent(new PointerEvent('pointermove', { ...at, pointerType: 'mouse', isPrimary: true, pointerId: 1 }))
    target.dispatchEvent(new MouseEvent('mousemove', at))
  }

  Object.defineProperty(globalThis, '__bloub', {
    value: Object.freeze({
      receive(text) {
        const message = wire.unpack(text)
        if (message.pointer) return pointer(message.pointer)
        if (message.reply) {
          const job = waiting.get(message.reply)
          waiting.delete(message.reply)
          return message.error === undefined ? job?.resolve(message.value) : job?.reject(new Error(message.error))
        }
        for (const listener of [...(listeners.get(message.channel) ?? [])]) {
          try { listener({}, ...message.args) } catch (error) { console.error(error) }
        }
      },
      run(id, code) {
        Promise.resolve().then(code).then(
          (value) => post({ ran: id, value }),
          (error) => post({ ran: id, error: String(error?.message || error) })
        )
      }
    })
  })

  const key = (type) => (event) => {
    if (event.isTrusted) void post({ key: { type, key: event.key, code: event.code, alt: event.altKey, control: event.ctrlKey, shift: event.shiftKey, meta: event.metaKey, isAutoRepeat: event.repeat } })
  }
  // Only the pet listens for push-to-talk. What is typed in other windows is nobody's business.
  if (/^\/(?:index\.html)?$/.test(location.pathname)) {
    addEventListener('keydown', key('keyDown'), true)
    addEventListener('keyup', key('keyUp'), true)
  }
  addEventListener('error', (event) => void post({ log: 3, text: event.message, line: event.lineno, source: event.filename }))
  addEventListener('unhandledrejection', (event) => void post({ log: 3, text: `Unhandled: ${event.reason?.stack || event.reason}`, line: 0, source: location.href }))

  const parts = {
    ipcRenderer,
    contextBridge: { exposeInMainWorld: (name, api) => Object.defineProperty(globalThis, name, { value: Object.freeze(api) }) },
    // A page in WebView2 never learns where a file lies. See docs/TAURI.md, phase 2.
    webUtils: { getPathForFile: () => '' }
  }
  preload((name) => {
    if (name === 'electron') return parts
    throw new Error(`The preload may not load ${name}`)
  })
}
