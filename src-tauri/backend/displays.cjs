// Windows and Tauri count real pixels. Electron, and so all of Bloub, counts in "dip":
// pixels divided by the scaling of the screen. This turns one into the other.
const round = (value) => Math.round(value) + 0
const overlap = (a, b) => Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y))
const distance = (area, { x, y }) => Math.hypot(Math.max(area.x - x, 0, x - area.x - area.width), Math.max(area.y - y, 0, y - area.y - area.height))
const middle = (rect) => ({ x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 })

/** One edge of a screen. What lies before the main screen is measured from its far end, so that two screens never overlap. */
const start = (from, length, scale, main) => round(from < 0 ? (from + length) / main - length / scale : from / main)

/** `monitors`: [{ id, name, scale, primary, px: rect, work: rect }] in real pixels. */
function createDisplays(monitors) {
  const main = monitors.find((monitor) => monitor.primary) ?? monitors[0]
  const all = monitors.map((monitor) => {
    const { px, work, scale } = monitor
    const bounds = { x: start(px.x, px.width, scale, main.scale), y: start(px.y, px.height, scale, main.scale), width: round(px.width / scale), height: round(px.height / scale) }
    const workArea = { x: round(bounds.x + (work.x - px.x) / scale), y: round(bounds.y + (work.y - px.y) / scale), width: round(work.width / scale), height: round(work.height / scale) }
    return { px, display: { id: monitor.id, label: monitor.name, scaleFactor: scale, rotation: 0, bounds, workArea, size: { width: bounds.width, height: bounds.height }, workAreaSize: { width: workArea.width, height: workArea.height } } }
  })
  const nearest = (point, area) => [...all].sort((a, b) => distance(area(a), point) - distance(area(b), point))[0]
  const inDip = (point) => nearest(point, (one) => one.display.bounds)
  const inPixels = (point) => nearest(point, (one) => one.px)
  const mainOne = all.find((one) => one.display.id === main.id)

  const toPixels = (rect, one = inDip(middle(rect))) => {
    const { bounds, scaleFactor: scale } = one.display
    return { x: round(one.px.x + (rect.x - bounds.x) * scale), y: round(one.px.y + (rect.y - bounds.y) * scale), width: round(rect.width * scale), height: round(rect.height * scale) }
  }
  const toDip = (rect, one = inPixels(middle(rect))) => {
    const { bounds, scaleFactor: scale } = one.display
    return { x: round(bounds.x + (rect.x - one.px.x) / scale), y: round(bounds.y + (rect.y - one.px.y) / scale), width: round(rect.width / scale), height: round(rect.height / scale) }
  }
  const point = ({ x, y }) => ({ x, y })
  return {
    all: all.map((one) => one.display),
    primary: mainOne.display,
    nearest: (at) => inDip(at).display,
    matching: (rect) => ([...all].sort((a, b) => overlap(b.display.bounds, rect) - overlap(a.display.bounds, rect)).find((one) => overlap(one.display.bounds, rect) > 0) ?? inDip(middle(rect))).display,
    toPixels,
    toDip,
    pointToPixels: (at) => point(toPixels({ ...at, width: 0, height: 0 })),
    pointToDip: (at) => point(toDip({ ...at, width: 0, height: 0 }))
  }
}

module.exports = { createDisplays }
