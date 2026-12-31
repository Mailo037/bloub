/** Settings, Voice: the last things that were dictated. */
import type { PetBridge } from './shared'
import { attachMenu, openMenu, type MenuItem } from './ui/context-menu'
import { iconSwap, uiIcon } from './ui/icons'
import { feedback } from './ui/kit'
import { leave } from './ui/motion'

export interface Dictation {
  id: string
  text: string
  createdAt: number
  hasAudio?: boolean
}

function timeOf(at: number): string {
  const date = new Date(at)
  const time = date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  const days = Math.round((day(new Date()) - day(date)) / 86_400_000)
  if (days === 0) return `Today, ${time}`
  if (days === 1) return `Yesterday, ${time}`
  return `${date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}, ${time}`
}

export function setupRecordings(bridge: PetBridge): { refresh(): Promise<void> } {
  const list = document.getElementById('dictation-history')!
  let shown = ''

  function empty() {
    const text = document.createElement('p')
    text.className = 'list-empty reveal'
    text.textContent = 'Nothing here yet. Dictate something and it shows up.'
    return text
  }

  function rowFor(entry: Dictation): HTMLElement {
    const row = document.createElement('div')
    row.className = 'recording reveal'
    const copy = document.createElement('div')
    copy.className = 'recording-copy'
    const text = document.createElement('p')
    text.className = 'recording-text'
    text.textContent = entry.text || 'Bloub could not understand this one.'
    text.classList.toggle('missing', !entry.text)
    const time = document.createElement('small')
    time.textContent = timeOf(entry.createdAt)
    copy.append(text, time)

    const icon = iconSwap('copy', 'check', 16)
    const copyText = async () => {
      if (!await bridge.copyDictation?.(entry.id)) return
      icon.show(true)
      setTimeout(() => icon.show(false), 1600)
    }
    const tryAgain = async () => {
      feedback(time, 'Listening again…')
      const result = await bridge.retryDictation?.(entry.id).catch(() => null)
      if (result?.ok && result.text?.trim()) await refresh()
      else feedback(time, result?.error || 'That did not work. Try again later.', 'err')
    }
    const actions = (): MenuItem[] => [
      ...(entry.text ? [{ label: 'Copy text', icon: 'copy' as const, run: () => void copyText() }] : []),
      ...(entry.hasAudio ? [
        { label: 'Turn into text again', icon: 'retry' as const, run: () => void tryAgain() },
        { label: 'Save the audio', icon: 'archive' as const, run: () => void bridge.downloadDictation?.(entry.id) }
      ] : []),
      {
        label: 'Delete',
        icon: 'trash' as const,
        danger: true,
        run: () => void bridge.deleteDictation?.(entry.id)?.then(() => {
          leave(row)
          shown = ''
          if (!list.querySelector('.recording:not(.leaving)')) list.append(empty())
        })
      }
    ]

    const buttons = document.createElement('div')
    buttons.className = 'recording-actions'
    if (entry.text) {
      const copyButton = document.createElement('button')
      copyButton.type = 'button'
      copyButton.className = 'icon-btn'
      copyButton.title = 'Copy text'
      copyButton.setAttribute('aria-label', 'Copy text')
      copyButton.append(icon.el)
      copyButton.addEventListener('click', () => void copyText())
      buttons.append(copyButton)
    }
    const more = document.createElement('button')
    more.type = 'button'
    more.className = 'icon-btn'
    more.title = 'More'
    more.setAttribute('aria-label', 'More actions')
    more.setAttribute('aria-haspopup', 'menu')
    more.append(uiIcon('more'))
    more.addEventListener('click', (e) => {
      e.stopPropagation()
      openMenu(actions(), more, 'Recording actions')
    })
    buttons.append(more)
    row.append(copy, buttons)
    attachMenu(row, actions, 'Recording actions')
    return row
  }

  async function refresh() {
    const entries = await bridge.listDictations?.().catch(() => []) ?? []
    const key = JSON.stringify(entries)
    if (key === shown) return
    shown = key
    list.replaceChildren(...(entries.length ? entries.map(rowFor) : [empty()]))
  }

  // There is no message for a new recording, so look again when the window comes back.
  window.addEventListener('focus', () => void refresh())
  void refresh()
  return { refresh }
}
