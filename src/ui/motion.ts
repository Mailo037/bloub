/** Wait for the fade that the last class change started. */
export async function faded(el: HTMLElement): Promise<void> {
  // A hidden window runs no animation and a cancelled one rejects. Both count as done.
  await Promise.allSettled(el.getAnimations().map((animation) => animation.finished))
}

/** Fade an element out through its `.leaving` style, then take it out of the page. */
export function leave(el: HTMLElement): void {
  if (el.classList.contains('leaving')) return
  el.classList.add('leaving')
  el.inert = true
  void faded(el).then(() => el.remove())
}
