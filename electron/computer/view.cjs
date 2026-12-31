// Turns what the Windows helper read into the text the model gets: the windows, and every
// button, field and line in the one in front, each with a number and its place in the picture.

const oneLine = (text) => String(text ?? '').replace(/\s+/g, ' ').trim()

/** Text from the screen can not end the block it stands in, and not start one. */
const quote = (text) => `"${oneLine(text).replace(/[<>]/g, (c) => (c === '<' ? '‹' : '›')).replace(/"/g, "'")}"`

const windowName = (id) => `w${id}`

/** 'w3' or 3 -> 3, NaN for anything else. */
function windowId(text) {
  const found = /^w?(\d+)$/i.exec(String(text).trim())
  return found ? Number(found[1]) : NaN
}

function windowLine(window) {
  const state = window.minimized ? ', minimized' : window.hung ? ', does not respond' : window.elevated ? ', runs as administrator' : ''
  return `${windowName(window.id)} ${quote(window.title)} (${window.process || 'unknown program'}${state})`
}

function elementLine(element, place) {
  const at = place ? ` ${place.x},${place.y}` : ''
  const words = [element.id ? `[${element.id}]` : '-', element.type]
  if (element.name) words.push(quote(element.name))
  else if (element.help) words.push(`(${quote(element.help)})`)
  if (element.value) words.push(`= ${quote(element.value)}`)
  return `${words.join(' ')}${at}${element.flags?.length ? ` {${element.flags.join(', ')}}` : ''}`
}

/**
 * `toPicture(rect)` gives the middle of a rectangle in the picture, or null when it lies
 * outside. `vision`: the model gets the picture too. `notes` are lines from Bloub itself.
 */
function describe({ active, windows = [], read, find, picture, mouse, toPicture, vision = true, notes = [] }) {
  const lines = []
  if (active) {
    lines.push(`Window in front: ${windowLine(active)}`)
  } else {
    lines.push('No window is open in front.')
  }
  const others = windows.filter((window) => window.id !== active?.id)
  if (others.length > 0) {
    lines.push(`Other windows: ${others.slice(0, 14).map(windowLine).join('; ')}${others.length > 14 ? ` and ${others.length - 14} more` : ''}`)
  }
  if (picture) lines.push(`${vision ? 'Picture and positions' : 'Positions'}: ${picture.width}x${picture.height}, 0,0 is the top left corner.${mouse ? ` The mouse is at ${mouse.x},${mouse.y}.` : ''}`)
  if (read) {
    const popup = read.elements.filter((element) => element.popup)
    const rest = read.elements.filter((element) => !element.popup)
    const line = (element) => elementLine(element, toPicture?.(element.rect))
    if (popup.length > 0) lines.push('Open menu or list on top:', ...popup.map(line))
    if (find) lines.push(rest.length + popup.length > 0 ? `Found for ${quote(find)}:` : `Nothing found for ${quote(find)}.`)
    else if (rest.length > 0) lines.push('In the window ([number] type "name" = "value" x,y {state}):')
    else if (popup.length === 0) lines.push(`This window does not say what is in it. ${vision ? 'Use the picture and positions.' : 'You get no picture either, so do not guess where something is.'}`)
    lines.push(...rest.map(line))
    if (read.cut) lines.push('There is more. Scroll, or use pc_look with `find` to search for words.')
  }
  const own = notes.filter(Boolean)
  return `${own.length > 0 ? `${own.join('\n')}\n` : ''}<screen>\n${lines.join('\n')}\n</screen>`
}

module.exports = { describe, windowName, windowId, quote }
