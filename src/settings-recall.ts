/** Settings, Activity: what Bloub notes about your day on this PC. */
import type { PetBridge, PetConfigShape } from './shared'
import { confirmDialog, createSelect, createSwitch, feedback, sayRisky } from './ui/kit'

const ADDON_URL = 'https://github.com/Mailo037/bloub/releases/tag/bloub-link-v1.0.0'

/** The port the add-on tries by itself. Bloub takes another one when it is in use. */
const ADDON_PORT = 8765

const BROWSER_HINTS: Record<string, string> = {
  off: 'Only the titles of browser windows.',
  extension: 'Also what you post and which forms you send. Chrome needs the Bloub add-on for that:',
  cdp: 'Also what you post and which forms you send. Close every Chrome window first, then Bloub opens Chrome again.'
}

const count = (n: number, one: string, many: string) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`
const size = (bytes: number) => (bytes < 1024 * 1024 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`)

export function setupRecall(bridge: PetBridge, getConfig: () => PetConfigShape): { sync(): void } {
  const element = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T
  const button = (id: string) => element<HTMLButtonElement>(id)
  const message = element('recall-storage-line')

  const master = createSwitch({
    label: 'Record my activity',
    description: 'Which apps and windows you use, and what you turn on below.',
    onChange: (enabled) => void bridge.recallSetConfig?.({ enabled })
  })
  element('recall-master-slot').replaceChildren(master.el)

  const shell = createSwitch({
    label: 'Terminal commands',
    description: 'Commands you ran, so you can ask “What did I run yesterday?”. Never single keystrokes.',
    onChange: (on) => void bridge.recallSetConfig?.({ shell: on })
  })
  element('recall-shell-slot').replaceChildren(shell.el)

  const clipboard = createSwitch({
    label: 'Copied text',
    description: 'Text you copy, so Bloub can find it again.',
    onChange: (on) => void bridge.recallSetConfig?.({ clipboard: on })
  })
  element('recall-clipboard-slot').replaceChildren(clipboard.el)

  const browser = createSelect({
    options: [
      { value: 'off', label: 'Off', description: 'Window titles only' },
      { value: 'extension', label: 'With an add-on', description: 'You add it to Chrome once' },
      { value: 'cdp', label: 'Without an add-on', description: 'Bloub restarts Chrome' }
    ],
    onChange: (browserLink) => void bridge.recallSetConfig?.({ browserLink })
  })
  element('recall-browser-slot').replaceChildren(browser.el)

  const pause = button('recall-pause-btn')
  pause.addEventListener('click', () => void bridge.recallTogglePause?.()?.then(() => refresh()))

  const setUp = button('recall-shell-install-btn')
  const undo = button('recall-shell-remove-btn')
  setUp.addEventListener('click', () => {
    void bridge.recallShellInstall?.()?.then(async (results) => {
      await refresh()
      const failed = results.find((result) => result.error)
      element('recall-shell-status').textContent = failed?.error ?? 'Ready. Open a new terminal window.'
    })
  })
  undo.addEventListener('click', () => void bridge.recallShellRemove?.()?.then(() => refresh()))

  button('recall-ext-btn').addEventListener('click', () => {
    const status = element('recall-ext-status')
    void bridge.recallExtensionFolder?.()?.then((res) => {
      const port = res.port && res.port !== ADDON_PORT ? `. In the add-on, enter port ${res.port}` : ''
      feedback(status, res.ok ? `The folder is ${res.folder}${port}` : (res.error ?? 'The folder could not be made.'), res.ok ? 'ok' : 'err')
    })
  })
  button('recall-ext-github-btn').addEventListener('click', () => void bridge.openExternal?.(ADDON_URL))

  const days = element<HTMLInputElement>('recall-retention')
  days.addEventListener('change', () => {
    const value = Math.min(365, Math.max(1, Math.round(Number(days.value)) || 14))
    days.value = String(value)
    void bridge.recallSetConfig?.({ retentionDays: value })
    message.textContent = `Entries are kept for ${count(value, 'day', 'days')}.`
  })

  button('recall-index-now-btn').addEventListener('click', () => {
    void bridge.recallIndexNow?.()?.then(({ indexed }) => {
      message.textContent = indexed ? `${count(indexed, 'new entry', 'new entries')} added.` : 'Nothing new. You are up to date.'
      setTimeout(() => void refresh(), 800)
    })
  })

  sayRisky(element('recall-purge-label'), 'Delete everything')
  button('recall-purge-btn').addEventListener('click', async () => {
    const yes = await confirmDialog({
      title: 'Delete all recorded activity?',
      message: 'Everything Bloub noted about your day is deleted. This cannot be undone.',
      okLabel: 'Delete',
      danger: true
    })
    if (!yes) return
    const result = await bridge.recallPurge?.()
    if (result) message.textContent = `Deleted. ${size(Math.max(1024, result.freed))} are free again.`
    await refresh()
  })

  function dot(id: string, state: 'on' | 'warn' | 'off') {
    element(id).className = `recall-status-dot ${state}`
  }

  async function refresh() {
    const status = await bridge.recallGetStatus?.()
    if (!status) return
    element('recall-sources-note').textContent = status.enabled ? 'Choose what else Bloub may note.' : 'Nothing here is recorded while “Record my activity” is off.'

    const [text, state] = !status.enabled ? ['Recording is off', 'off'] as const
      : status.autoPaused ? ['Paused while a private window is open', 'warn'] as const
        : status.manualPaused ? ['Paused', 'warn'] as const
          : ['Recording', 'on'] as const
    element('recall-pause-indicator').textContent = text
    dot('recall-pause-dot', state)
    pause.disabled = !status.enabled || status.autoPaused
    pause.textContent = status.manualPaused ? 'Continue' : 'Pause'

    const hooks = status.shellHooks ?? []
    const ready = hooks.filter((hook) => hook.installed).length
    element('recall-shell-status').textContent = !hooks.length ? 'No PowerShell found on this PC.'
      : !ready ? 'Your terminal needs a one-time setup.'
        : ready < hooks.length ? `Set up for ${ready} of ${hooks.length} terminals`
          : 'Your terminal is set up'
    dot('recall-shell-dot', !ready ? 'off' : ready < hooks.length ? 'warn' : 'on')
    setUp.classList.toggle('hidden', ready === hooks.length)
    undo.classList.toggle('hidden', !ready)

    const { bytes = 0, lines = 0, oldestTs = null } = status.storage ?? {}
    element('recall-storage-events').textContent = lines.toLocaleString('en-US')
    element('recall-storage-size').textContent = size(bytes)
    element('recall-storage-oldest').textContent = oldestTs ? new Date(oldestTs).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : 'None'
  }

  return {
    sync() {
      const recall = getConfig().recall ?? {}
      master.setValue(!!recall.enabled)
      shell.setValue(recall.shell !== false)
      clipboard.setValue(!!recall.clipboard)
      const mode = recall.browserLink ?? 'off'
      browser.setValue(mode)
      element('recall-browser-hint').textContent = BROWSER_HINTS[mode] ?? BROWSER_HINTS.off!
      element('recall-extension-row').classList.toggle('hidden', mode !== 'extension')
      if (document.activeElement !== days) days.value = String(recall.retentionDays ?? 14)
      void refresh()
    }
  }
}
