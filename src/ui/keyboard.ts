/**
 * The focus ring belongs to people who move through a window with the keyboard.
 * Browsers also draw it after Esc or Enter and when a script moves the focus, where
 * it looks like a stray outline. So it only shows between a key that moves the focus and
 * the next click: Tab, an arrow, or the key that opens a menu. In a text field an arrow
 * moves the caret, there it only counts when the focus leaves the field with it.
 */
const root = document.documentElement
let leavesField = false
window.addEventListener('keydown', (e) => {
  const moves = e.key.startsWith('Arrow') || e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)
  leavesField = moves && !!(e.target as Element).closest?.('input, textarea')
  if (e.key === 'Tab' || (moves && !leavesField)) root.classList.add('tabbing')
}, true)
window.addEventListener('focusin', (e) => {
  if (leavesField && !(e.target as Element).matches('input, textarea')) root.classList.add('tabbing')
  leavesField = false
}, true)
window.addEventListener('pointerdown', () => {
  leavesField = false
  root.classList.remove('tabbing')
}, true)

// In a list with the focus the mouse takes it along, so one row is lit and not two.
// Whoever types a name or a search keeps the focus there.
window.addEventListener('pointermove', (e) => {
  const hit = (e.target as Element | null)?.closest?.('.menu-item, .k-option, .history-item')
  const row = hit?.matches('.history-item') ? hit.querySelector<HTMLElement>('.history-item-content') : hit as HTMLElement | null | undefined
  const active = document.activeElement
  if (!hit || !row || !active || row === active || !active.matches('.menu-item, .k-option, .history-item-content, .history-item .more, [role="menu"], [role="listbox"]')) return
  // The chat list stays open. Without a ring nobody would see which chat Enter opens.
  if (hit.matches('.history-item') && (hit.contains(active) || !root.classList.contains('tabbing'))) return
  if (hit.closest('[role="menu"], [role="listbox"], .history-list')?.contains(active)) row.focus({ preventScroll: true })
}, { passive: true })
