/** Wait for the fade that the last class change started. */
export async function faded(el: HTMLElement): Promise<void> {
  // A hidden window runs no animation and a cancelled one rejects. Both count as done.
  await Promise.allSettled(el.getAnimations().map((animation) => animation.finished))
}

/** Change what is inside `el` and let its height or width follow with a curve instead of a jump. */
export function resize(el: HTMLElement, change: () => void, side: 'height' | 'width' = 'height'): void {
  const size = () => (side === 'height' ? el.offsetHeight : el.offsetWidth)
  // Measured at its new size the page may be too short for a moment and lose its place.
  const page = el.closest('.step')
  const top = page?.scrollTop ?? 0
  const from = size()
  change()
  for (const animation of el.getAnimations()) if (animation.id === 'resize') animation.cancel()
  el.classList.remove('resizing')
  const to = size()
  if (!from || from === to || matchMedia('(prefers-reduced-motion: reduce)').matches) return
  const tokens = getComputedStyle(document.documentElement)
  // The build shortens 260ms to .26s
  const time = tokens.getPropertyValue('--t-move').trim()
  el.classList.add('resizing')
  el.animate({ [side]: [`${from}px`, `${to}px`] }, {
    id: 'resize',
    duration: parseFloat(time) * (time.endsWith('ms') ? 1 : 1000),
    easing: tokens.getPropertyValue('--ease').trim()
  }).finished.then(() => el.classList.remove('resizing'), () => {})
  if (page && page.scrollTop !== top) page.scrollTop = top
}

/** Open or close `part` inside `el`. While it closes it stays in place until `el` has covered it. */
export function fold(el: HTMLElement, part: HTMLElement, open: boolean, opened?: () => void): void {
  part.dataset.open = String(open)
  resize(el, () => {
    part.classList.toggle('hidden', !open)
    if (open) opened?.()
  })
  const closing = !open && el.getAnimations().find((animation) => animation.id === 'resize')
  if (!closing) return
  part.classList.remove('hidden')
  const done = () => { if (part.dataset.open === 'false') part.classList.add('hidden') }
  closing.finished.then(done, done)
}

/** Fade an element out through its `.leaving` style, then take it out of the page. */
export function leave(el: HTMLElement): void {
  if (el.classList.contains('leaving')) return
  el.classList.add('leaving')
  el.inert = true
  void faded(el).then(() => el.remove())
}
