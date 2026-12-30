/**
 * Icons that are built in code. Same drawing rules as the inline ones in the
 * HTML files: 24 grid, 1.8 stroke, round caps and joins, `currentColor`.
 * See docs/ICONS.md.
 */
const PATHS = {
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  chevron: '<path d="m6 9 6 6 6-6"/>',
  'chevron-right': '<path d="m9 6 6 6-6 6"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="3"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
  retry: '<path d="M20.5 12a8.5 8.5 0 1 1-2.5-6"/><path d="M20.5 3.5v5h-5"/>',
  more: '<path d="M5 12h.01M12 12h.01M19 12h.01" stroke-width="3"/>',
  edit: '<path d="M4 20h4L19.5 8.5a2.1 2.1 0 0 0-3-3L5 17Z"/><path d="m14.5 7.5 3 3"/>',
  sparkle: '<path d="M12 4c.6 4.6 3.4 7.4 8 8-4.6.6-7.4 3.4-8 8-.6-4.6-3.4-7.4-8-8 4.6-.6 7.4-3.4 8-8Z"/>',
  archive: '<path d="M4 5h16v4H4zM6 9v8a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V9M10 13h4"/>',
  trash: '<path d="M5 7h14M10 4h4M7 7l.8 11a2 2 0 0 0 2 2h4.4a2 2 0 0 0 2-2L17 7M10 11v5M14 11v5"/>',
  open: '<path d="M4 6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-7l-5 4v-4a2 2 0 0 1-2-2Z"/>',
  undo: '<path d="M8 5 4 9l4 4"/><path d="M4 9h10a5.5 5.5 0 0 1 0 11h-3"/>'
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

/** Two icons on one spot. `show(true)` blends to the second one. */
export function iconSwap(first: IconName, second: IconName, size = 14): { el: HTMLElement; show(second: boolean): void } {
  const el = document.createElement('i')
  el.className = 'icon-swap'
  el.setAttribute('aria-hidden', 'true')
  const a = uiIcon(first, size)
  const b = uiIcon(second, size)
  b.classList.add('hidden')
  el.append(a, b)
  return {
    el,
    show(second) {
      a.classList.toggle('hidden', second)
      b.classList.toggle('hidden', !second)
    }
  }
}
