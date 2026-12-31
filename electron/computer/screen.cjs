// Pictures of one screen for the model, and the way back from a place in the picture to a
// real pixel. Windows, the mouse and UI Automation count real pixels. Electron counts in
// its own scaled units, so everything goes through `physical()`.

// The largest wide picture that no AI service makes smaller by itself. Smaller would move
// every position the model gives back.
const BOX = { width: 1365, height: 768 }
const GLANCE = 160 // a tiny picture, only to see whether something still moves
const JPEG_QUALITY = 82

const middle = (rect) => ({ x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 })
const clamp = (value, low, high) => Math.min(high, Math.max(low, value))

function overlap(a, b) {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)
  return width > 0 && height > 0 ? width * height : 0
}

/** Which part of two tiny pictures differs, 0 to 1. */
function difference(a, b) {
  if (!a || !b || a.length !== b.length) return 1
  let different = 0
  for (let i = 0; i < a.length; i += 4) {
    if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) > 36) different++
  }
  return different / (a.length / 4)
}

/** How a picture of a screen maps to its pixels, and back. */
function mapping(area, size) {
  const sx = area.width / size.width
  const sy = area.height / size.height
  return {
    toScreen: ({ x, y }) => ({
      x: clamp(Math.round(area.x + (x + 0.5) * sx - 0.5), area.x, area.x + area.width - 1),
      y: clamp(Math.round(area.y + (y + 0.5) * sy - 0.5), area.y, area.y + area.height - 1)
    }),
    /** The middle of a rectangle or a point in the picture, null when it is on another screen. */
    toPicture: (rect) => {
      const at = middle({ width: 0, height: 0, ...rect })
      if (at.x < area.x || at.y < area.y || at.x >= area.x + area.width || at.y >= area.y + area.height) return null
      return { x: Math.floor((at.x - area.x) / sx), y: Math.floor((at.y - area.y) / sy) }
    }
  }
}

/** `screen` and `desktopCapturer` are Electron's. */
function createScreen({ screen, desktopCapturer }) {
  const physical = (display) => (typeof screen.dipToScreenRect === 'function'
    ? screen.dipToScreenRect(null, display.bounds)
    : Object.fromEntries(Object.entries(display.bounds).map(([key, value]) => [key, Math.round(value * (display.scaleFactor || 1))])))

  /** Without the taskbar, in real pixels. */
  const workArea = (display) => (typeof screen.dipToScreenRect === 'function' ? screen.dipToScreenRect(null, display.workArea) : display.workArea)

  /** The screen that shows most of a window, or the one with the mouse. */
  function displayFor(rect) {
    const displays = screen.getAllDisplays()
    const best = rect && displays.map((display) => ({ display, shared: overlap(physical(display), rect) })).sort((a, b) => b.shared - a.shared)[0]
    return best?.shared > 0 ? best.display : screen.getDisplayNearestPoint(screen.getCursorScreenPoint()) || screen.getPrimaryDisplay()
  }

  async function capture(display, width, height) {
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: Math.round(width), height: Math.round(height) } })
    const usable = sources.filter((source) => !source.thumbnail.isEmpty())
    let match = usable.find((source) => String(source.display_id) === String(display.id))
    // Some systems do not say which screen a picture belongs to. The shape tells.
    if (!match && usable.length > 0) {
      const ratio = width / height
      const off = (source) => Math.abs(source.thumbnail.getAspectRatio() - ratio)
      match = [...usable].sort((a, b) => off(a) - off(b))[0]
    }
    return match?.thumbnail ?? null
  }

  function sized(display, box) {
    const area = physical(display)
    const upright = area.height > area.width
    const scale = Math.min(1, (upright ? box.height : box.width) / area.width, (upright ? box.width : box.height) / area.height)
    return { area, width: area.width * scale, height: area.height * scale }
  }

  /** Raw pixels of a tiny picture, null when Windows gives none. */
  async function glance(display) {
    const { width, height } = sized(display, { width: GLANCE, height: GLANCE })
    return (await capture(display, width, height))?.toBitmap() ?? null
  }

  /** `region`: a part of the last picture, shown larger. Positions stay those of the whole picture. */
  async function picture(display, region) {
    const { area, width, height } = sized(display, BOX)
    const size = { width: Math.round(width), height: Math.round(height) }
    const map = mapping(area, size)
    if (!region) {
      const image = await capture(display, width, height)
      if (!image) return { ...map, size, image: null }
      const real = image.getSize()
      return { ...mapping(area, real), size: real, image: encode(image) }
    }
    const image = await capture(display, area.width, area.height)
    if (!image) return { ...map, size, image: null }
    const real = image.getSize()
    const sx = real.width / size.width
    const sy = real.height / size.height
    const x = clamp(Math.round(region.x * sx), 0, real.width - 8)
    const y = clamp(Math.round(region.y * sy), 0, real.height - 8)
    let part = image.crop({ x, y, width: clamp(Math.round(region.width * sx), 8, real.width - x), height: clamp(Math.round(region.height * sy), 8, real.height - y) })
    const cut = part.getSize()
    const scale = Math.min(BOX.width / cut.width, BOX.height / cut.height)
    if (scale < 1) part = part.resize({ width: Math.round(cut.width * scale) })
    return { ...map, size, image: encode(part) }
  }

  const encode = (image) => ({ mime: 'image/jpeg', data: image.toJPEG(JPEG_QUALITY).toString('base64'), ...image.getSize() })

  return { displayFor, physical, workArea, glance, picture }
}

module.exports = { createScreen, difference, mapping, overlap }
