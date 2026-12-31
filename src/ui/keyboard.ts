/**
 * The focus ring belongs to people who move through a window with the keyboard.
 * Browsers also draw it after Esc or Enter and when a script moves the focus, where
 * it looks like a stray outline. So it only shows between a Tab, or an arrow key
 * outside a text field, and the next click.
 */
const root = document.documentElement
window.addEventListener('keydown', (e) => {
  const moves = e.key === 'Tab' || (e.key.startsWith('Arrow') && !(e.target as Element).closest?.('input, textarea'))
  if (moves) root.classList.add('tabbing')
}, true)
window.addEventListener('pointerdown', () => root.classList.remove('tabbing'), true)
