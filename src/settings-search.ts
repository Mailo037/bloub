/**
 * The search of the settings window. It looks at every page at once and shows the
 * settings that fit, with their controls, so nobody has to know where something is.
 *
 * One setting is one child of a `.well-body`. It is found by its texts, by the title of
 * its section, by the name of its page and by the extra words in `data-search`.
 */
import { uiIcon } from './ui/icons'

/** Lower case, without accents, so "größe" and "grosse" mean the same. */
const fold = (text: string) =>
  text.toLowerCase().replace(/ß/g, 'ss').normalize('NFD').replace(/[\u0300-\u036f]/g, '')

const wordsOf = (text: string): string[] => fold(text).match(/[\p{L}\p{N}]+/gu) ?? []

/** Parts a person does not see, or typed in themselves. */
const SKIPPED = '.hidden, .k-select-menu, #dictation-history, #grant-list, #chat-saved-models, script'

function textNodes(root: Element): Text[] {
  const nodes: Text[] = []
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode: (node) => node instanceof Element
      ? (node.matches(SKIPPED) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP)
      : NodeFilter.FILTER_ACCEPT
  })
  while (walker.nextNode()) nodes.push(walker.currentNode as Text)
  return nodes
}

const textOf = (el: Element | null) => (el ? textNodes(el).map((node) => node.data).join(' ') : '')

/** Number of typing mistakes between two words. Two swapped letters count as one. */
function mistakes(a: string, b: string): number {
  let before: number[] = []
  let last = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const row = [i]
    for (let j = 1; j <= b.length; j++) {
      const same = a[i - 1] === b[j - 1]
      let cost = Math.min(last[j]! + 1, row[j - 1]! + 1, last[j - 1]! + (same ? 0 : 1))
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) cost = Math.min(cost, before[j - 2]! + 1)
      row.push(cost)
    }
    before = last
    last = row
  }
  return last[b.length]!
}

type Fits = (wanted: string, word: string) => boolean

/** Start of the word. From four letters on also inside, for words like "Tastenkürzel". */
const exact: Fits = (wanted, word) => word.startsWith(wanted) || (wanted.length > 3 && word.includes(wanted))
const forgiving: Fits = (wanted, word) => {
  if (wanted.length < 4 || wanted.length > 32) return false
  const allowed = wanted.length < 8 ? 1 : 2
  return [wanted.length - 1, wanted.length, wanted.length + 1].some((n) => mistakes(wanted, word.slice(0, n)) <= allowed)
}

interface Row {
  el: HTMLElement
  well: HTMLElement
  pane: HTMLElement
  /** Name and extra words. A hit here beats one in the explanation below the name. */
  name: string[]
  hint: string[]
  section: string[]
  page: string[]
}

const NAME = '.setting-copy > span:first-child, .setting-copy > label, .k-switch-label, .spec-key, .resource-copy > span, .recall-stat-label'

function collect(): Row[] {
  const rows: Row[] = []
  for (const pane of document.querySelectorAll<HTMLElement>('.pane')) {
    const page = wordsOf(textOf(pane.querySelector('.pane-intro h2')))
    for (const well of pane.querySelectorAll<HTMLElement>('.well')) {
      if (well.classList.contains('hidden')) continue
      const section = [...wordsOf(textOf(well.querySelector('.well-head'))), ...wordsOf(well.dataset.search ?? '')]
      const note = wordsOf(textOf(well.querySelector('.well-note')))
      for (const el of well.querySelectorAll<HTMLElement>(':scope > .well-body > *')) {
        if (el.classList.contains('hidden')) continue
        // `closest` can also end at a page that is not open, which does not count
        const shown = (part: Element) => !el.contains(part.closest(SKIPPED))
        const names = [...el.querySelectorAll(NAME)].filter(shown).map(textOf).join(' ')
        const extra = [el, ...el.querySelectorAll<HTMLElement>('[data-search]')].map((part) => part.dataset.search ?? '').join(' ')
        rows.push({ el, well, pane, page, section, name: wordsOf(`${names} ${extra}`), hint: [...wordsOf(textOf(el)), ...note] })
      }
    }
  }
  return rows
}

/** 3: the name fits. 2: only the section or the page fits. 1: the explanation fits. 0: nothing. */
function rank(row: Row, wanted: string[], fits: Fits): number {
  const inside = (word: string, words: string[]) => words.some((candidate) => fits(word, candidate))
  let own = false
  for (const word of wanted) {
    if (inside(word, row.name)) own = true
    else if (!inside(word, row.section) && !inside(word, row.page)) return wanted.every((w) =>
      inside(w, row.name) || inside(w, row.section) || inside(w, row.page) || inside(w, row.hint)) ? 1 : 0
  }
  return own ? 3 : 2
}

function find(rows: Row[], wanted: string[], fits: Fits): Row[] {
  const ranked = rows.map((row) => ({ row, points: rank(row, wanted, fits) }))
  const named = ranked.filter(({ points }) => points > 1)
  return (named.length ? named : ranked.filter(({ points }) => points > 0)).map(({ row }) => row)
}

const IDEAS = ['Shortcut', 'Model', 'Key', 'Voice', 'Folders', 'Color', 'Updates']

export function setupSettingsSearch(showPage: (id: string) => void): { clear(): boolean; focus(): void } {
  const input = document.getElementById('search-input') as HTMLInputElement
  const bar = document.getElementById('search-bar')!
  const status = document.getElementById('search-status')!
  const pages = document.getElementById('scroll')!
  const empty = document.getElementById('search-empty')!
  const emptyTitle = document.getElementById('search-empty-title')!
  const panes = [...document.querySelectorAll<HTMLElement>('.pane')]
  const tabs = [...document.querySelectorAll<HTMLElement>('#tabs [data-tab]')]
  /** The page that was open before the search. */
  let before: string | null = null

  const reset = document.createElement('button')
  reset.type = 'button'
  reset.id = 'search-clear'
  reset.className = 'icon-btn'
  reset.title = 'Clear search'
  reset.setAttribute('aria-label', 'Clear search')
  reset.append(uiIcon('close', 14))
  reset.addEventListener('click', () => {
    clear()
    input.focus()
  })
  bar.append(reset)

  document.getElementById('search-ideas')!.append(...IDEAS.map((idea) => {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'k-action-btn'
    button.textContent = idea
    button.addEventListener('click', () => {
      input.value = idea
      run()
      input.focus()
    })
    return button
  }))

  /** Marks the words that were found, without touching the page itself. */
  function mark(rows: Row[], wanted: string[], fits: Fits) {
    const ranges: Range[] = []
    const places = new Set<Element>()
    for (const { el, well } of rows) {
      places.add(el)
      const head = well.querySelector('.well-head')
      if (head) places.add(head)
    }
    for (const node of [...places].flatMap(textNodes)) {
      for (const match of node.data.matchAll(/[\p{L}\p{N}]+/gu)) {
        if (!wanted.some((word) => fits(word, fold(match[0])))) continue
        const range = new Range()
        range.setStart(node, match.index)
        range.setEnd(node, match.index + match[0].length)
        ranges.push(range)
      }
    }
    CSS.highlights.set('settings-search', new Highlight(...ranges))
  }

  function run() {
    const wanted = wordsOf(input.value)
    bar.classList.toggle('filled', !!input.value)
    if (!wanted.length) {
      leaveSearch()
      return
    }
    before ??= tabs.find((tab) => tab.classList.contains('on'))?.dataset.tab ?? null

    const rows = collect()
    let fits = exact
    let hits = find(rows, wanted, fits)
    if (!hits.length) hits = find(rows, wanted, fits = forgiving)

    const shown = new Set(hits.map((row) => row.el))
    const wells = new Set(hits.map((row) => row.well))
    for (const row of rows) row.el.classList.toggle('search-hidden', !shown.has(row.el))
    for (const well of document.querySelectorAll<HTMLElement>('.well')) well.classList.toggle('search-hidden', !wells.has(well))
    for (const pane of panes) {
      const count = hits.filter((row) => row.pane === pane).length
      pane.classList.toggle('hidden', !count)
      const tab = tabs.find((candidate) => pane.id === `pane-${candidate.dataset.tab}`)
      if (tab) tab.dataset.hits = String(count)
    }
    for (const tab of tabs) tab.classList.remove('on')
    mark(hits, wanted, fits)
    pages.classList.add('searching')
    pages.scrollTo({ top: 0, behavior: 'instant' })
    emptyTitle.textContent = `Nothing found for “${input.value.trim()}”`
    empty.classList.toggle('hidden', hits.length > 0)
    status.textContent = hits.length ? `${hits.length} ${hits.length === 1 ? 'setting' : 'settings'} found` : 'Nothing found'
  }

  function leaveSearch() {
    if (before === null) return
    const page = before
    before = null
    pages.classList.remove('searching')
    empty.classList.add('hidden')
    status.textContent = ''
    CSS.highlights.delete('settings-search')
    for (const el of document.querySelectorAll('.search-hidden')) el.classList.remove('search-hidden')
    for (const tab of tabs) delete tab.dataset.hits
    showPage(page)
  }

  /** Ends the search. Says whether there was one. */
  function clear(): boolean {
    const active = before !== null || !!input.value || document.activeElement === input
    input.value = ''
    bar.classList.remove('filled')
    if (active) input.blur()
    leaveSearch()
    return active
  }

  input.addEventListener('input', run)
  input.addEventListener('keydown', (e) => {
    // Not with Enter: pressed twice, it would flip the first switch it finds.
    if (e.key !== 'ArrowDown' || before === null) return
    const controls = pages.querySelectorAll<HTMLElement>('.well-body > :not(.search-hidden, .hidden) :is(button, input, [tabindex="0"]):not(:disabled)')
    const first = [...controls].find((control) => control.checkVisibility())
    if (!first) return
    e.preventDefault()
    // The arrows move the focus on from here, so show where it is.
    document.documentElement.classList.add('tabbing')
    first.focus()
  })

  return {
    clear,
    focus() {
      input.focus()
      input.select()
    }
  }
}
