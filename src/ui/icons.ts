/**
 * Icons that are built in code. Same drawing rules as the inline ones in the
 * HTML files: 24 grid, 1.8 stroke, round caps and joins, `currentColor`.
 * See docs/ICONS.md.
 */
const PATHS = {
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  chevron: '<path d="m6 9 6 6 6-6"/>',
  'chevron-right': '<path d="m9 6 6 6-6 6"/>',
  'chevron-left': '<path d="m15 6-6 6 6 6"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="3"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
  retry: '<path d="M20.5 12a8.5 8.5 0 1 1-2.5-6"/><path d="M20.5 3.5v5h-5"/>',
  menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
  more: '<path d="M5 12h.01M12 12h.01M19 12h.01" stroke-width="3"/>',
  edit: '<path d="M4 20h4L19.5 8.5a2.1 2.1 0 0 0-3-3L5 17Z"/><path d="m14.5 7.5 3 3"/>',
  sparkle: '<path d="M12 4c.6 4.6 3.4 7.4 8 8-4.6.6-7.4 3.4-8 8-.6-4.6-3.4-7.4-8-8 4.6-.6 7.4-3.4 8-8Z"/>',
  archive: '<path d="M4 5h16v4H4zM6 9v8a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V9M10 13h4"/>',
  warn: '<circle cx="12" cy="12" r="9"/><path d="M12 7.5v5"/><path d="M12 16.3h.01" stroke-width="2.6"/>',
  trash: '<path d="M5 7h14M10 4h4M7 7l.8 11a2 2 0 0 0 2 2h4.4a2 2 0 0 0 2-2L17 7M10 11v5M14 11v5"/>',
  open: '<path d="M4 6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-7l-5 4v-4a2 2 0 0 1-2-2Z"/>',
  folder: '<path d="M4 7a2 2 0 0 1 2-2h3.5l2.5 2.5h6a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2Z"/>',
  file: '<path d="M13.5 3.5H8a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V8Z"/><path d="M13.5 3.5V8H18"/>',
  undo: '<path d="M8 5 4 9l4 4"/><path d="M4 9h10a5.5 5.5 0 0 1 0 11h-3"/>',
  send: '<path d="M12 19V5m-6 6 6-6 6 6"/>',
  stop: '<rect x="7" y="7" width="10" height="10" rx="2.5" fill="currentColor"/>',
  voice: '<path d="M4 10.5v3M8 7.5v9M12 4.5v15M16 7.5v9M20 10.5v3"/>',
  mic: '<rect x="9" y="3" width="6" height="11" rx="3" fill="currentColor"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/>',
  'mic-off': '<path d="M9 9.5V11a3 3 0 0 0 4.5 2.6M15 10V6a3 3 0 0 0-5.7-1.3M5.5 11a6.5 6.5 0 0 0 9.6 5.7M18.5 11a6.5 6.5 0 0 1-.7 2.9M12 17.5V21M4 4l16 16"/>'
} as const

export type IconName = keyof typeof PATHS

export function uiIcon(name: IconName, size = 16): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  const attributes = {
    viewBox: '0 0 24 24', width: size, height: size, fill: 'none', stroke: 'currentColor',
    'stroke-width': 1.8, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true'
  }
  for (const [key, value] of Object.entries(attributes)) svg.setAttribute(key, String(value))
  svg.innerHTML = PATHS[name]
  return svg
}

export function chevron(direction: 'down' | 'right' = 'down'): SVGSVGElement {
  return uiIcon(direction === 'down' ? 'chevron' : 'chevron-right', 14)
}

/** Several icons on one spot. The first one shows, `show(name)` blends to another. */
export function iconStack<Name extends IconName>(names: readonly Name[], size = 14): { el: HTMLElement; show(name: Name): void } {
  const el = document.createElement('i')
  el.className = 'icon-swap'
  el.setAttribute('aria-hidden', 'true')
  const icons = names.map((name) => uiIcon(name, size))
  const show = (name: Name) => icons.forEach((icon, i) => icon.classList.toggle('hidden', names[i] !== name))
  el.append(...icons)
  show(names[0]!)
  return { el, show }
}

/** Two icons on one spot. `show(true)` blends to the second one. */
export function iconSwap(first: IconName, second: IconName, size = 14): { el: HTMLElement; show(second: boolean): void } {
  const stack = iconStack([first, second], size)
  return { el: stack.el, show: (other) => stack.show(other ? second : first) }
}
