import { chevron, uiIcon } from './ui/icons'
import { fold, resize } from './ui/motion'
import { EFFORT_LABELS, getBridge, whenVisible } from './shared'

type Bridge = ReturnType<typeof getBridge>
type Model = Awaited<ReturnType<NonNullable<Bridge['listChatModels']>>>[number]

/** From this many models on there is a search. */
const SEARCH_FROM = 9

function make<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text = ''): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag)
  el.className = className
  if (text) el.textContent = text
  return el
}

/**
 * The button in the message field that names the model, and the card it opens:
 * the model and how long it thinks. A click on the model unfolds all of them.
 */
export function initModelSelector(bridge: Bridge) {
  const root = document.getElementById('model-selector-slot')
  if (!root) return
  root.className = 'model-selector'

  const trigger = make('button', 'effort-trigger')
  trigger.type = 'button'
  trigger.setAttribute('aria-haspopup', 'dialog')
  trigger.setAttribute('aria-expanded', 'false')
  const triggerName = make('span', 'effort-trigger-label', 'Model')
  const triggerLevel = make('span', 'effort-trigger-level')
  trigger.append(triggerName, triggerLevel, chevron())

  const card = make('div', 'model-popover hidden')
  card.setAttribute('role', 'dialog')
  card.setAttribute('aria-label', 'Model')
  // A click on a heading leaves the focus in the card, so the arrow keys go on working.
  card.tabIndex = -1
  const search = make('input', 'k-select-search')
  search.placeholder = 'Search models…'
  search.spellcheck = false
  search.setAttribute('aria-label', 'Search models')
  const list = make('div', 'k-select-options model-list')
  list.setAttribute('role', 'listbox')
  list.setAttribute('aria-label', 'Models')

  const choices = make('div', 'model-choices hidden')
  choices.append(search, list)

  // Below the list, so that it stays under the mouse while the list unfolds above it.
  const current = make('button', 'model-current')
  current.type = 'button'
  current.title = 'Choose another model'
  const currentName = make('span', 'model-name')
  current.append('Model', currentName, chevron())

  const thinking = make('div', 'model-thinking')
  const thinkingHead = make('div', 'model-thinking-head', 'Thinking')
  const thinkingLevel = make('span', 'model-thinking-level')
  thinkingHead.append(thinkingLevel)
  const track = make('div', 'effort-track')
  const slider = make('input', '')
  slider.type = 'range'
  slider.min = '0'
  slider.step = '1'
  slider.setAttribute('aria-label', 'Thinking')
  const stops = make('div', 'effort-stops')
  stops.setAttribute('aria-hidden', 'true')
  track.append(slider, stops)
  thinking.append(thinkingHead, track)

  const problem = make('p', 'model-note problem hidden', 'That could not be saved. Please try again.')
  problem.setAttribute('role', 'status')
  card.append(choices, current, thinking, problem)
  root.append(trigger, card)

  let models: Model[] = []
  let selected = ''
  let level = ''
  /** What is on screen, so that nothing is built again under the cursor. */
  let shown = ''
  let loads = 0
  let saving = 0
  let sliding = false
  /** Where the list was put when it unfolded. */
  let placed: { focus: Element | null, top: number } = { focus: null, top: 0 }

  const isOpen = () => !card.classList.contains('hidden')
  const isUnfolded = () => choices.dataset.open === 'true'
  const levelName = (id: string) => EFFORT_LABELS[id] ?? id

  /* ------------------------------------------------------------- drawing */

  function renderTrigger() {
    const model = models.find((m) => m.key === selected)
    const name = model?.name || 'Model'
    const thinks = model && model.levels.length > 1 && level && level !== 'default' ? levelName(level) : ''
    trigger.title = `${[name, thinks].filter(Boolean).join(' · ')} (Ctrl+Shift+M)`
    if (triggerName.textContent === name && triggerLevel.textContent === thinks) return
    resize(trigger, () => {
      triggerName.textContent = name
      triggerLevel.textContent = thinks
    }, 'width')
  }

  function option(m: Model): HTMLElement {
    const el = make('button', `k-option model-option${m.key === selected ? ' selected' : ''}`)
    el.type = 'button'
    el.title = `${m.providerName} · ${m.id}`
    el.setAttribute('role', 'option')
    el.setAttribute('aria-selected', String(m.key === selected))
    const check = make('span', 'k-option-check')
    if (m.key === selected) check.append(uiIcon('check'))
    el.append(make('span', 'model-name', m.name), check)
    el.addEventListener('click', () => {
      // Keep the level where the new model has it too.
      const next = [level, 'default', 'medium'].find((id) => m.levels.includes(id)) ?? m.levels[0] ?? ''
      void save(m.key, next, true)
    })
    return el
  }

  function renderList() {
    if (!models.length) {
      const add = make('button', 'k-btn', 'Add a model')
      add.type = 'button'
      add.addEventListener('click', () => { close(); bridge.openSettingsTab?.('connections') })
      list.replaceChildren(make('p', 'model-note', 'There is no model yet.'), add)
      return
    }
    const words = search.value.toLowerCase().split(/\s+/).filter(Boolean)
    const found = models.filter((m) => words.every((word) => `${m.name} ${m.id} ${m.providerName}`.toLowerCase().includes(word)))
    const grouped = new Set(models.map((m) => m.providerName)).size > 1
    const nodes: HTMLElement[] = []
    let group = ''
    for (const m of found) {
      if (grouped && m.providerName !== group) {
        group = m.providerName
        // For an own server its address says enough.
        nodes.push(make('div', 'model-group', group.replace(/^Custom · /, '')))
      }
      nodes.push(option(m))
    }
    if (!found.length) nodes.push(make('p', 'model-note', `No model matches “${search.value.trim()}”.`))
    list.replaceChildren(...nodes)
  }

  function renderThinking() {
    const model = models.find((m) => m.key === selected)
    const levels = model?.levels ?? []
    currentName.textContent = model?.name ?? ''
    thinking.classList.toggle('hidden', levels.length < 2)
    // Without a slider there is only the list to see, so it needs no row to unfold it.
    current.classList.toggle('hidden', levels.length < 2)
    if (levels.length < 2) return
    if (stops.childElementCount !== levels.length) stops.replaceChildren(...levels.map(() => document.createElement('span')))
    slider.max = String(levels.length - 1)
    if (!sliding) slider.value = String(Math.max(0, levels.indexOf(level)))
    paintSlider()
  }

  function paintSlider() {
    const levels = models.find((m) => m.key === selected)?.levels ?? []
    const at = Number(slider.value)
    // Without a choice the service decides.
    thinkingLevel.textContent = level || sliding ? levelName(levels[at] ?? '') : 'Automatic'
    slider.setAttribute('aria-valuetext', thinkingLevel.textContent)
    slider.style.setProperty('--progress', `${at / Math.max(1, levels.length - 1) * 100}%`)
  }

  /* ------------------------------------------------------- open and close */

  function open() {
    problem.classList.add('hidden')
    renderThinking()
    const unfolded = current.classList.contains('hidden')
    choices.dataset.open = String(unfolded)
    choices.classList.toggle('hidden', !unfolded)
    current.setAttribute('aria-expanded', String(unfolded))
    card.classList.remove('hidden')
    trigger.setAttribute('aria-expanded', 'true')
    if (unfolded) showModels()
    else current.focus({ preventScroll: true })
    // opencode only knows its models while it runs, so the open card starts it.
    refresh(true)
  }

  /** The whole list, at the chosen model. */
  function showModels() {
    search.value = ''
    search.classList.toggle('hidden', models.length < SEARCH_FROM)
    renderList()
    const at = list.querySelector<HTMLElement>('.selected') ?? list.querySelector<HTMLElement>('button')
    at?.scrollIntoView({ block: 'center' })
    ;(models.length < SEARCH_FROM ? at : search)?.focus({ preventScroll: true })
    placed = { focus: document.activeElement, top: list.scrollTop }
  }

  /** Another list while the card is open, mostly opencode's. Whoever has already moved in it keeps the place. */
  function replaceModels() {
    const focus = document.activeElement as HTMLElement | null
    const { scrollTop } = list
    if (!search.value && focus === placed.focus && scrollTop === placed.top) return showModels()
    const at = focus && list.contains(focus) ? focus.title : null
    search.classList.toggle('hidden', !search.value && models.length < SEARCH_FROM)
    renderList()
    list.scrollTop = scrollTop
    if (at !== null) ([...list.querySelectorAll<HTMLElement>('.model-option')].find((el) => el.title === at) ?? search).focus({ preventScroll: true })
  }

  function unfold(on: boolean) {
    current.setAttribute('aria-expanded', String(on))
    fold(card, choices, on, showModels)
    if (!on) current.focus({ preventScroll: true })
  }
  current.addEventListener('click', () => unfold(!isUnfolded()))

  function close(write = false) {
    if (!isOpen()) return
    card.classList.add('hidden')
    trigger.setAttribute('aria-expanded', 'false')
    if (write) document.getElementById('standalone-input')?.focus()
  }

  trigger.addEventListener('click', () => (isOpen() ? close(true) : open()))
  // On the press: whoever selects text in the search may let go beside the card.
  document.addEventListener('pointerdown', (e) => { if (!e.composedPath().includes(root)) close() })
  root.addEventListener('focusout', (e) => {
    if (e.relatedTarget && !root.contains(e.relatedTarget as Node)) close()
  })
  // Before everybody else, so that Esc closes the card and does not stop an answer.
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && isOpen()) {
      e.preventDefault()
      e.stopPropagation()
      close(true)
    } else if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'm') {
      e.preventDefault()
      trigger.click()
    }
  }, true)

  card.addEventListener('keydown', (e) => {
    if (e.target === slider) return
    const options = [...list.querySelectorAll<HTMLElement>('.model-option')]
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      if (!isUnfolded()) return unfold(true)
      const next = options.indexOf(document.activeElement as HTMLElement) + (e.key === 'ArrowDown' ? 1 : -1)
      if (next < 0) (search.classList.contains('hidden') ? options[0] : search)?.focus()
      else options[Math.min(next, options.length - 1)]?.focus()
    } else if (e.key === 'Enter' && e.target === search && !e.isComposing) {
      e.preventDefault()
      if (search.value.trim()) options[0]?.click()
    }
  })
  search.addEventListener('input', () => resize(card, renderList))

  /* ------------------------------------------------------ load and save */

  slider.addEventListener('input', () => { sliding = true; paintSlider() })
  slider.addEventListener('change', () => {
    sliding = false
    saveLevel()
  })
  // Back on the stop where it began there is no `change`.
  slider.addEventListener('lostpointercapture', () => {
    if (!sliding) return
    sliding = false
    refresh()
  })
  // Nor when the first choice is the stop where the slider already is.
  slider.addEventListener('click', () => { if (!level && !saving) saveLevel() })

  function saveLevel() {
    const levels = models.find((m) => m.key === selected)?.levels ?? []
    void save(selected, levels[Number(slider.value)] ?? '')
  }

  async function save(key: string, nextLevel: string, picked = false) {
    saving++
    const result = await bridge.selectChatModel?.(key, nextLevel).catch(() => null)
    saving--
    // Closed first, so that the card does not change while it fades.
    if (picked && result?.ok) close(true)
    if (!result?.ok) shown = ''
    if (problem.classList.contains('hidden') !== !!result?.ok) resize(card, () => problem.classList.toggle('hidden', !!result?.ok))
    refresh()
  }

  /** `start`: the card is open and wants the current list from opencode. */
  async function load(start: boolean) {
    const turn = ++loads
    const cfg = await bridge.getConfig()
    const rows = [...(await bridge.listChatModels?.({ start }) ?? [])].sort((a, b) => a.providerName.localeCompare(b.providerName))
    // A later call or a change on its way knows better. It did not wait for opencode, though.
    if (turn !== loads || saving || sliding) {
      if (start && isOpen()) refresh()
      return
    }
    const address = (url: string | undefined) => (url ?? '').replace(/\/$/, '')
    const local = cfg.chat?.backend === 'opencode'
    // Without a chosen model opencode's automatic one is active: it carries the levels.
    const active = local
      ? rows.find((m) => m.protocol === 'opencode' && (cfg.chat?.opencodeModel ? m.id === cfg.chat.opencodeModel : m.automatic))
      : rows.find((m) => m.id === cfg.chat?.model && m.protocol === cfg.chat?.protocol && address(m.baseUrl) === address(cfg.chat?.baseUrl))
    const saved = (local ? cfg.chat?.opencodeEffort || 'default' : cfg.chat?.reasoningLevel) ?? ''
    const state = JSON.stringify([rows, active?.key, saved])
    if (state === shown) return
    const sameList = JSON.stringify(rows) === JSON.stringify(models) && active?.key === selected
    shown = state
    models = rows
    selected = active?.key ?? ''
    // A level of the model before it says nothing about this one.
    level = active?.levels.includes(saved) ? saved : ''
    renderTrigger()
    if (!isOpen()) return
    if (!sameList) {
      resize(card, () => {
        renderThinking()
        // The new model has no slider, so the row that unfolds the list is gone.
        if (isUnfolded()) replaceModels()
        else if (current.classList.contains('hidden')) {
          choices.dataset.open = 'true'
          choices.classList.remove('hidden')
          showModels()
        }
      })
    } else renderThinking()
  }
  const refresh = (start = false) => void load(start).catch(() => {})
  bridge.onConfigChanged(whenVisible(() => refresh()))
  refresh()
}
