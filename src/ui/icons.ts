import { LINE, PATHS, iconMarkup, type IconName } from './icon-paths'

export { iconMarkup, type IconName }

/** One icon as an element. The drawings are in icon-paths.ts. */
export function uiIcon(name: IconName, size = 16): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  for (const [key, value] of Object.entries({ ...LINE, width: size, height: size })) svg.setAttribute(key, String(value))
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
