// Turns Electron's input events into those of DevTools. Only the tests press keys this way.
const KEYS = {
  Enter: ['Enter', 13, '\r'], Return: ['Enter', 13, '\r'], Escape: ['Escape', 27], Esc: ['Escape', 27], Tab: ['Tab', 9], Space: [' ', 32, ' '], Backspace: ['Backspace', 8], Delete: ['Delete', 46],
  Up: ['ArrowUp', 38], Down: ['ArrowDown', 40], Left: ['ArrowLeft', 37], Right: ['ArrowRight', 39], Home: ['Home', 36], End: ['End', 35], PageUp: ['PageUp', 33], PageDown: ['PageDown', 34],
  Shift: ['Shift', 16], Control: ['Control', 17], Ctrl: ['Control', 17], Alt: ['Alt', 18], Meta: ['Meta', 91], Super: ['Meta', 91]
}
const BITS = { alt: 1, control: 2, ctrl: 2, meta: 4, shift: 8 }
const MOUSE = { mouseMove: 'mouseMoved', mouseDown: 'mousePressed', mouseUp: 'mouseReleased', mouseWheel: 'mouseWheel' }

function key(name) {
  if (KEYS[name]) { const [as, number, text] = KEYS[name]; return { key: as, code: as === ' ' ? 'Space' : as, number, text } }
  const upper = name.toUpperCase()
  const code = /^[A-Z]$/.test(upper) ? `Key${upper}` : /^\d$/.test(name) ? `Digit${name}` : name
  return { key: name.length === 1 ? name.toLowerCase() : name, code, number: /^F\d+$/.test(upper) ? 111 + Number(upper.slice(1)) : upper.charCodeAt(0), text: name.length === 1 ? name : undefined }
}

/** `[method, params]` for DevTools, or null for what they don't know. `held`: the mouse button that is down. */
function input({ type, x = 0, y = 0, button, clickCount, deltaX = 0, deltaY = 0, keyCode = '', modifiers = [] }, held) {
  const bits = modifiers.reduce((all, name) => all | (BITS[name.toLowerCase()] ?? 0), 0)
  if (MOUSE[type]) {
    const pressed = type === 'mouseDown' || type === 'mouseUp'
    return ['Input.dispatchMouseEvent', {
      type: MOUSE[type], x, y, modifiers: bits,
      ...(pressed && { button: button ?? 'left', clickCount: clickCount ?? 1 }),
      ...(type === 'mouseMove' && held && { button: held, buttons: { left: 1, right: 2, middle: 4 }[held] }),
      // Electron counts up as more, pages count down as more.
      ...(type === 'mouseWheel' && { deltaX: -deltaX, deltaY: -deltaY })
    }]
  }
  const { key: name, code, number, text } = key(keyCode)
  if (type === 'char') return keyCode.length > 1 && !text ? null : ['Input.dispatchKeyEvent', { type: 'char', text: text ?? keyCode, modifiers: bits }]
  if (type !== 'keyDown' && type !== 'keyUp') return null
  return ['Input.dispatchKeyEvent', { type: type === 'keyDown' ? 'rawKeyDown' : 'keyUp', key: name, code, windowsVirtualKeyCode: number, nativeVirtualKeyCode: number, modifiers: bits }]
}

module.exports = { input }
