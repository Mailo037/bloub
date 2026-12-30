/**
 * The focus ring belongs to people who move through a window with Tab. Browsers
 * also draw it after Esc or Enter and when a script moves the focus, where it
 * looks like a stray outline. So it only shows between a Tab and the next click.
 */
const root = document.documentElement
window.addEventListener('keydown', (e) => { if (e.key === 'Tab') root.classList.add('tabbing') }, true)
window.addEventListener('pointerdown', () => root.classList.remove('tabbing'), true)
