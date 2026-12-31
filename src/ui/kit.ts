import { chevron, uiIcon } from './icons'
import { leave } from './motion'
/**
 * UI-Kit: Template-Objekte zum Mitnehmen. Jede Fabrik baut ein in sich
 * geschlossenes DOM-Stueck — kein natives <select>, kein confirm(), kein
 * Browser-Chrome. Kopierfaehig in jedes Fenster des Hauses.
 */

/* ------------------------------------------------------------- risky */

/** Words for something that destroys or opens a lot: a red sign in front of them. See DESIGN.md, "Risky". */
export function sayRisky(el: HTMLElement, text: string, risky = true): void {
  el.classList.toggle('risky', risky)
  el.replaceChildren(...(risky ? [uiIcon('warn', 14)] : []), text)
}

/* ------------------------------------------------------------ select */

export interface SelectOption {
  value: string
  label: string
  description?: string
  /** Opens a lot, such as everything without a question. */
  risky?: boolean
}

export interface SelectHandle {
  el: HTMLElement
  getValue(): string
  setValue(v: string): void
}

export function createSelect(cfg: {
  options: SelectOption[]
  value?: string
  onChange?: (value: string) => void
}): SelectHandle {
  const root = document.createElement('div')
  root.className = 'k-select'
  // for the search in Settings: the list itself is only built when it opens
  root.dataset.search = cfg.options.map((o) => o.label).join(' ')

  const trigger = document.createElement('button')
  trigger.type = 'button'
  trigger.className = 'k-select-trigger'
  trigger.setAttribute('aria-haspopup', 'listbox')
  trigger.setAttribute('aria-expanded', 'false')
  const labelSpan = document.createElement('span')
  labelSpan.className = 'k-select-value'
  const caret = document.createElement('span')
  caret.className = 'k-select-caret'
  caret.append(chevron())
  const valueWindow = document.createElement('span')
  valueWindow.className = 'k-select-value-window'
  valueWindow.append(labelSpan)
  trigger.append(valueWindow, caret)

  const menu = document.createElement('div')
  menu.className = 'k-select-menu hidden'
  const search = document.createElement('input')
  // Not 'search': the browser puts an X of its own into such a field.
  search.type = 'text'
  search.className = 'k-select-search'
  search.placeholder = 'Search…'
  search.setAttribute('aria-label', 'Search options')
  const list = document.createElement('ul')
  list.className = 'k-select-options'
  list.setAttribute('role', 'listbox')
  const searchable = cfg.options.length > 8
  if (searchable) menu.append(search)
  menu.append(list)
  menu.addEventListener('click', e => e.stopPropagation())
  search.addEventListener('input', renderMenu)

  let value = cfg.value ?? cfg.options[0]?.value ?? ''
  let open = false

  function showValue(el: HTMLElement, v: string) {
    const option = cfg.options.find((o) => o.value === v)
    sayRisky(el, option?.label ?? v, !!option?.risky)
  }

  function renderMenu() {
    list.replaceChildren(
      ...cfg.options.filter(o => (o.label + ' ' + (o.description || '')).toLocaleLowerCase().includes(search.value.toLocaleLowerCase())).map((o) => {
        const li = document.createElement('li')
        li.className = `k-option${o.value === value ? ' selected' : ''}`
        const copy = document.createElement('span')
        copy.className = 'k-option-copy'
        const title = document.createElement('span')
        sayRisky(title, o.label, !!o.risky)
        copy.append(title)
        if (o.description) {
          const description = document.createElement('small')
          description.textContent = o.description
          copy.append(description)
        }
        const check = document.createElement('span')
        check.className = 'k-option-check'
        if (o.value === value) check.append(uiIcon('check'))
        check.setAttribute('aria-hidden', 'true')
        li.append(copy, check)
        li.tabIndex = -1
        li.setAttribute('role', 'option')
        li.setAttribute('aria-selected', String(o.value === value))
        li.addEventListener('click', (e) => {
          e.stopPropagation()
          setValue(o.value)
          setOpen(false)
          cfg.onChange?.(o.value)
          trigger.focus()
        })
        return li
      })
    )
    if (list.childElementCount) return
    const empty = document.createElement('li')
    empty.className = 'k-select-empty'
    empty.setAttribute('role', 'presentation')
    empty.textContent = 'Nothing found'
    list.append(empty)
  }

  function setOpen(next: boolean) {
    open = next
    trigger.setAttribute('aria-expanded', String(open))
    root.classList.toggle('open', open)
    menu.classList.toggle('hidden', !open)
    if (open) {
      search.value = ''
      renderMenu()
      clampMenuToViewport()
      showSelected()
      if (searchable) search.focus({ preventScroll: true })
    }
  }

  /** A long list opens at the chosen option. Not `scrollIntoView`, that would move the page too. */
  function showSelected() {
    const on = list.querySelector<HTMLElement>('.selected')
    if (on) list.scrollTop += on.getBoundingClientRect().top - list.getBoundingClientRect().top - (list.clientHeight - on.offsetHeight) / 2
  }

  /** Keep the menu inside the page that scrolls, or the window: open upwards when there is no room below. */
  function clampMenuToViewport() {
    // Measured from the trigger: the menu itself is still moving while it fades in.
    const rect = trigger.getBoundingClientRect()
    const page = root.closest('.main-content, .step')?.getBoundingClientRect()
    // 6px between button and list, the rest keeps it clear of the edge. A page fades there.
    const edge = page ? 26 : 14
    const spaceBelow = (page?.bottom ?? window.innerHeight) - rect.bottom - edge
    const spaceAbove = rect.top - (page?.top ?? 0) - edge
    // It hangs on the right end of the button. In a narrow window the sidebar would cover its left side.
    if (page && root.closest('.main-content')) menu.style.maxWidth = `${Math.min(320, rect.right - page.left - 8)}px`
    menu.style.maxHeight = '280px'
    const up = menu.offsetHeight > spaceBelow && spaceAbove > spaceBelow
    menu.classList.toggle('up', up)
    menu.style.maxHeight = `${Math.max(120, Math.min(280, up ? spaceAbove : spaceBelow))}px`
  }

  trigger.addEventListener('click', (e) => {
    e.stopPropagation()
    setOpen(!open)
  })

  root.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && open) {
      // closes the list, not the window around it
      e.stopPropagation()
      setOpen(false)
      trigger.focus()
      return
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      if (!open) setOpen(true)
      const items = Array.from(menu.querySelectorAll<HTMLElement>('.k-option'))
      const current = items.indexOf(document.activeElement as HTMLElement)
      const next = current < 0 ? Math.max(0, items.findIndex(o => o.getAttribute('aria-selected') === 'true'))
        : (current + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length
      items[next]?.focus()
    }
    if ((e.key === 'Enter' || e.key === ' ') && document.activeElement?.classList.contains('k-option')) {
      e.preventDefault()
      ;(document.activeElement as HTMLElement).click()
    }
  })

  // Klick irgendwoanders schliesst das Menue
  document.addEventListener('click', () => setOpen(false))
  root.addEventListener('focusout', e => { if (!root.contains(e.relatedTarget as Node)) setOpen(false) })

  function setValue(v: string) {
    const previous = labelSpan.textContent
    const before = value
    value = v
    showValue(labelSpan, v)
    if (previous && previous !== labelSpan.textContent && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      valueWindow.querySelector('.k-select-value-old')?.remove()
      const old = document.createElement('span')
      old.className = 'k-select-value-old'
      old.setAttribute('aria-hidden', 'true')
      showValue(old, before)
      valueWindow.append(old)
      const leaving = old.animate([{ transform: 'translateY(0)', opacity: 1 }, { transform: 'translateY(-100%)', opacity: 0 }], { duration: 260, easing: 'cubic-bezier(.2,.8,.2,1)' })
      leaving.onfinish = () => old.remove()
      labelSpan.getAnimations().forEach(a => a.cancel())
      labelSpan.animate([{ transform: 'translateY(100%)', opacity: 0 }, { transform: 'translateY(0)', opacity: 1 }], { duration: 260, easing: 'cubic-bezier(.2,.8,.2,1)' })
    }
  }

  root.append(trigger, menu)
  setValue(value)
  return { el: root, getValue: () => value, setValue }
}

/* ---------------------------------------------------------- segmented */

export function createSegmented(cfg: {
  options: SelectOption[]
  value?: string
  onChange?: (value: string) => void
}): SelectHandle {
  const root = document.createElement('div')
  root.className = 'k-seg'
  root.setAttribute('role', 'radiogroup')

  let value = cfg.value ?? cfg.options[0]?.value ?? ''

  function paint() {
    for (const btn of root.querySelectorAll<HTMLButtonElement>('.k-seg-btn')) {
      const on = btn.dataset.value === value
      btn.classList.toggle('on', on)
      btn.setAttribute('aria-checked', on ? 'true' : 'false')
    }
  }

  for (const o of cfg.options) {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'k-seg-btn'
    btn.dataset.value = o.value
    btn.textContent = o.label
    btn.setAttribute('role', 'radio')
    btn.addEventListener('click', () => {
      if (value === o.value) return
      value = o.value
      paint()
      cfg.onChange?.(o.value)
    })
    root.appendChild(btn)
  }

  function setValue(v: string) {
    value = v
    paint()
  }

  paint()
  return { el: root, getValue: () => value, setValue }
}

/* ------------------------------------------------------------ switch */

export interface SwitchHandle {
  el: HTMLElement
  getValue(): boolean
  setValue(v: boolean): void
}

export function createSwitch(cfg: {
  checked?: boolean
  onChange?: (checked: boolean) => void
  label?: string
  /** Kurze Erklaerung unter dem Label: was der Schalter bewirkt */
  description?: string
  /** Opens a lot when it is on, such as every file. */
  risky?: boolean
}): SwitchHandle {
  const el = document.createElement('span')
  el.className = `k-switch${cfg.risky ? ' risky-switch' : ''}${cfg.checked ? ' on' : ''}`
  el.setAttribute('role', 'switch')
  el.tabIndex = 0
  const track = document.createElement('span')
  track.className = 'k-track'
  const knob = document.createElement('span')
  knob.className = 'k-knob'
  track.appendChild(knob)
  el.appendChild(track)
  if (cfg.description) {
    const copy = document.createElement('span')
    copy.className = 'k-switch-copy'
    const label = document.createElement('span')
    label.className = 'k-switch-label'
    sayRisky(label, cfg.label ?? '', !!cfg.risky)
    const description = document.createElement('small')
    description.className = 'k-switch-desc'
    description.textContent = cfg.description
    copy.append(label, description)
    el.appendChild(copy)
    if (cfg.label) el.setAttribute('aria-label', cfg.label)
    el.setAttribute('aria-description', cfg.description)
  } else if (cfg.label) {
    const label = document.createElement('span')
    sayRisky(label, cfg.label, !!cfg.risky)
    el.appendChild(label)
  }

  let checked = !!cfg.checked
  el.setAttribute('aria-checked', checked ? 'true' : 'false')
  const toggle = () => {
    checked = !checked
    el.classList.toggle('on', checked)
    el.setAttribute('aria-checked', checked ? 'true' : 'false')
    cfg.onChange?.(checked)
  }
  el.addEventListener('click', toggle)
  // Tastatur: Leertaste/Enter schalten wie ein Klick
  el.addEventListener('keydown', (e) => {
    if (e.key === ' ' || e.key === 'Enter') {
      e.preventDefault()
      toggle()
    }
  })

  return {
    el,
    getValue: () => checked,
    setValue: (v: boolean) => {
      checked = v
      el.classList.toggle('on', checked)
      el.setAttribute('aria-checked', checked ? 'true' : 'false')
    }
  }
}

/* ----------------------------------------------------------- hotkey */

/** "Super+Alt+X" as people know it: "Win + Alt + X". */
export function keyLabel(keys: string): string {
  const names: Record<string, string> = { Super: 'Win', Return: 'Enter', Plus: '+' }
  return keys.split('+').filter(Boolean).map((key) => names[key] ?? key).join(' + ')
}

const NAMED_KEYS: Record<string, string> = {
  ' ': 'Space', '+': 'Plus', Enter: 'Return', ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right',
  Tab: 'Tab', Backspace: 'Backspace', Delete: 'Delete', Insert: 'Insert', Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown'
}

/** The pressed key under the name Electron uses for shortcuts, or nothing for a key it cannot use. */
function keyName(e: KeyboardEvent): string {
  if (e.code.startsWith('Numpad')) return ''
  if (/^[a-z0-9]$/i.test(e.key)) return e.key.toUpperCase()
  // Shift, Alt and AltGr turn "2" into another sign, the key itself stays the same.
  const plain = /^(?:Key|Digit)([A-Z0-9])$/.exec(e.code)?.[1]
  if (plain) return plain
  if (/^F\d{1,2}$/.test(e.key) || /^[-.,;=/\\[\]'`]$/.test(e.key)) return e.key
  return NAMED_KEYS[e.key] ?? ''
}

export interface HotkeyHandle {
  el: HTMLElement
  getValue(): string
  setValue(keys: string): void
}

/** Shows a key combination. Click it and press other keys to change it, Esc keeps the old one. */
export function createHotkey(cfg: {
  label: string
  value?: string
  /** Backspace leaves it without keys. */
  clearable?: boolean
  onChange?: (keys: string) => void
}): HotkeyHandle {
  const el = document.createElement('button')
  el.type = 'button'
  el.className = 'k-hotkey'
  let value = cfg.value ?? ''
  let recording = false

  function show(text: string) {
    el.textContent = text
    el.setAttribute('aria-label', `${cfg.label}: ${text}`)
  }

  function rest() {
    recording = false
    el.classList.remove('listening')
    show(value ? keyLabel(value) : 'None')
    el.title = 'Click, then press the new keys'
  }

  function ask() {
    show('Press the new keys')
    el.title = cfg.clearable ? 'Backspace for none, Esc keeps the old keys' : 'Esc keeps the old keys'
  }

  function set(keys: string) {
    value = keys
    rest()
    cfg.onChange?.(keys)
  }

  el.addEventListener('click', () => {
    if (recording) return
    recording = true
    el.classList.add('listening')
    ask()
  })
  el.addEventListener('blur', () => { if (recording) rest() })
  el.addEventListener('keydown', (e) => {
    if (!recording) return
    e.preventDefault()
    e.stopPropagation()
    const held = [e.metaKey && 'Super', e.ctrlKey && 'Ctrl', e.altKey && 'Alt', e.shiftKey && 'Shift'].filter(Boolean) as string[]
    if (!held.length && e.key === 'Escape') return rest()
    if (!held.length && e.key === 'Backspace' && cfg.clearable) return set('')
    if (['Meta', 'Control', 'Alt', 'Shift', 'AltGraph'].includes(e.key)) return show(`${keyLabel(held.join('+'))} + …`)
    const key = keyName(e)
    if (!key) return show('This key does not work')
    // A letter alone would fire while typing.
    if (!held.some((name) => name !== 'Shift') && !/^F\d/.test(key)) return show('Add Ctrl, Alt or Win')
    set([...held, key].join('+'))
  })
  el.addEventListener('keyup', (e) => {
    if (!recording) return
    e.preventDefault()
    e.stopPropagation()
    if (!e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && el.textContent?.endsWith('…')) ask()
  })

  rest()
  return {
    el,
    getValue: () => value,
    setValue(keys) {
      value = keys
      if (!recording) rest()
    }
  }
}

/* --------------------------------------------------------- feedback */

/** How it went, next to the button that started it. The colour says it, not a sign in the text. */
export function feedback(el: HTMLElement, text: string, state?: 'ok' | 'err'): void {
  el.textContent = text
  el.classList.toggle('ok', state === 'ok')
  el.classList.toggle('err', state === 'err')
}

/* ----------------------------------------------------------- dialog */

/** Asks before something that cannot be undone. Enter presses the focused button, Esc cancels. */
export function confirmDialog(cfg: {
  title: string
  message?: string
  okLabel?: string
  danger?: boolean
}): Promise<boolean> {
  return new Promise((resolve) => {
    const overlay = document.createElement('div')
    overlay.className = 'k-overlay'
    const box = document.createElement('div')
    box.className = 'k-dialog'
    box.setAttribute('role', 'alertdialog')
    box.setAttribute('aria-modal', 'true')
    box.setAttribute('aria-label', cfg.title)
    const h = document.createElement('h3')
    sayRisky(h, cfg.title, !!cfg.danger)
    box.appendChild(h)
    if (cfg.message) {
      const p = document.createElement('p')
      p.textContent = cfg.message
      box.appendChild(p)
    }
    const actions = document.createElement('div')
    actions.className = 'k-dialog-actions'
    const cancel = document.createElement('button')
    cancel.type = 'button'
    cancel.className = 'k-btn'
    cancel.textContent = 'Cancel'
    const ok = document.createElement('button')
    ok.type = 'button'
    ok.className = `k-btn ${cfg.danger ? 'danger' : 'primary'}`
    ok.textContent = cfg.okLabel ?? 'Ok'
    actions.append(cancel, ok)
    box.appendChild(actions)
    overlay.appendChild(box)

    const before = document.activeElement as HTMLElement | null
    const done = (result: boolean) => {
      leave(overlay)
      document.removeEventListener('keydown', onKey, true)
      before?.focus()
      resolve(result)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopImmediatePropagation()
        done(false)
      }
      // two buttons, so Tab always means the other one
      if (e.key === 'Tab') {
        e.preventDefault()
        ;(document.activeElement === ok ? cancel : ok).focus()
      }
    }
    cancel.addEventListener('click', () => done(false))
    ok.addEventListener('click', () => done(true))
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) done(false)
    })
    document.addEventListener('keydown', onKey, true)
    document.body.appendChild(overlay)
    ok.focus()
  })
}
