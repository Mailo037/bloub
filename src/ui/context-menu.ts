import { uiIcon, type IconName } from './icons'
import { leave } from './motion'

/**
 * The one right-click menu of all Bloub windows. The same list of actions is
 * used for right click, long press and the "..." button of an item.
 */
export interface MenuItem {
  label: string
  icon: IconName
  /** Extra class, for tests and styling. */
  id?: string
  danger?: boolean
  run: () => void
}

let current: { el: HTMLElement; anchor: HTMLElement | null; origin: Element | null; owner: HTMLElement | null } | null = null

export function closeMenu(restoreFocus = false): void {
  if (!current) return
  const { el, anchor, origin, owner } = current
  current = null
  owner?.classList.remove('menu-open')
  anchor?.setAttribute('aria-expanded', 'false')
  if (restoreFocus) (anchor ?? (origin as HTMLElement | null))?.focus()
  leave(el)
}

export const isMenuOpen = () => !!current

/** Open a menu at a point, or below an anchor button. `owner` is what the actions are for, it keeps its highlight meanwhile. */
export function openMenu(items: MenuItem[], at: { x: number; y: number } | HTMLElement, label = 'Actions', owner: HTMLElement | null = null): void {
  const anchor = at instanceof HTMLElement ? at : null
  const toggled = !!anchor && current?.anchor === anchor
  closeMenu()
  if (toggled || !items.length) return

  const el = document.createElement('div')
  el.className = 'menu'
  el.tabIndex = -1
  el.setAttribute('role', 'menu')
  el.setAttribute('aria-label', label)
  // Destructive actions always sit at the bottom.
  for (const item of [...items].sort((a, b) => Number(!!a.danger) - Number(!!b.danger))) {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = `menu-item${item.danger ? ' danger' : ''}${item.id ? ` ${item.id}` : ''}`
    button.setAttribute('role', 'menuitem')
    button.append(uiIcon(item.icon), item.label)
    button.addEventListener('click', () => {
      closeMenu()
      item.run()
    })
    el.append(button)
  }
  document.body.append(el)
  current = { el, anchor, origin: document.activeElement, owner }
  owner?.classList.add('menu-open')
  anchor?.setAttribute('aria-expanded', 'true')

  // offsetWidth and offsetHeight ignore the fade-in movement.
  const rect = anchor?.getBoundingClientRect()
  const point = rect ? { x: rect.right - el.offsetWidth, y: rect.bottom + 4 } : (at as { x: number; y: number })
  const below = point.y + el.offsetHeight + 8 <= window.innerHeight
  const top = below ? point.y : (rect ? rect.top - 4 : point.y) - el.offsetHeight
  el.classList.toggle('up', !below)
  el.style.left = `${Math.max(8, Math.min(point.x, window.innerWidth - el.offsetWidth - 8))}px`
  el.style.top = `${Math.max(8, top)}px`
  // With the mouse no row is chosen yet. The keyboard starts at the first one.
  const first = document.documentElement.classList.contains('tabbing') && el.querySelector<HTMLElement>('button')
  ;(first || el).focus({ preventScroll: true })
}

/** Right click and long press on `target` open the menu for whatever was hit. */
export function attachMenu(target: HTMLElement, itemsFor: (hit: Element) => MenuItem[] | null, label?: string): void {
  let pressed = false
  target.addEventListener('contextmenu', (e) => {
    const items = itemsFor(e.target as Element)
    if (!items?.length) return
    e.preventDefault()
    e.stopPropagation()
    // Some touch screens send this event after a long press as well.
    if (pressed) return
    openMenu(items, { x: e.clientX, y: e.clientY }, label, target)
  })
  let timer: ReturnType<typeof setTimeout> | undefined
  let start = { x: 0, y: 0 }
  const cancel = () => clearTimeout(timer)
  // The finger lifting after a long press must not also click the item below it.
  // A `button.click()` from the menu has no pointer type and must get through.
  const swallow = (e: Event) => {
    if ((e as PointerEvent).pointerType !== 'touch') return
    e.preventDefault()
    e.stopPropagation()
  }
  target.addEventListener('pointerdown', (e) => {
    pressed = false
    target.removeEventListener('click', swallow, true)
    if (e.pointerType !== 'touch') return
    const hit = e.target as Element
    start = { x: e.clientX, y: e.clientY }
    cancel()
    timer = setTimeout(() => {
      const items = itemsFor(hit)
      if (!items?.length) return
      pressed = true
      target.addEventListener('click', swallow, { capture: true, once: true })
      openMenu(items, start, label, target)
    }, 480)
  })
  target.addEventListener('pointermove', (e) => { if (Math.hypot(e.clientX - start.x, e.clientY - start.y) > 10) cancel() })
  target.addEventListener('pointerup', cancel)
  target.addEventListener('pointercancel', cancel)
}

if (typeof document !== 'undefined') {
  document.addEventListener('pointerdown', (e) => {
    const target = e.target as Node
    if (current && !current.el.contains(target) && !current.anchor?.contains(target)) closeMenu()
  }, true)
  window.addEventListener('blur', () => closeMenu())
  window.addEventListener('resize', () => closeMenu())
  // Not `scroll`: the chat scrolls by itself while an answer streams in.
  document.addEventListener('wheel', () => closeMenu(), { capture: true, passive: true })
  document.addEventListener('keydown', (e) => {
    if (!current) return
    const buttons = Array.from(current.el.querySelectorAll<HTMLElement>('button'))
    const index = buttons.indexOf(document.activeElement as HTMLElement)
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const next = e.key === 'ArrowDown' ? index + 1 : Math.max(index, 0) - 1
      buttons.at(next % buttons.length)?.focus()
    } else if (e.key === 'Escape') closeMenu(true)
    else if (e.key === 'Tab') { closeMenu(); return }
    else return
    e.preventDefault()
    // An open menu owns these keys: Esc must not also close the drawer or stop an answer.
    e.stopPropagation()
  }, true)
}
