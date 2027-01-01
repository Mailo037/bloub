// Electron's `nativeImage` and `desktopCapturer`. The pixels lie here, the host does the work on them.
const fs = require('node:fs')

/** `ask` waits for the host, `request` doesn't. `idOf` gives the number of a screen for its name. */
function createPictures({ ask, request, idOf }) {
  class Picture {
    #size
    #pixels
    constructor(size, pixels) { this.#size = size; this.#pixels = pixels }
    isEmpty() { return !this.#pixels?.length }
    getSize() { return { ...this.#size } }
    getAspectRatio() { return this.#size.height ? this.#size.width / this.#size.height : 1 }
    toBitmap() { return Buffer.from(this.#pixels ?? []) }
    #as(more) { return this.isEmpty() ? Buffer.alloc(0) : Buffer.from(ask({ op: 'picture.encode', ...this.#size, data: this.#pixels.toString('base64'), ...more }), 'base64') }
    toJPEG(quality) { return this.#as({ quality }) }
    toPNG() { return this.#as() }
    crop({ x, y, width, height }) {
      const part = Buffer.alloc(width * height * 4)
      for (let row = 0; row < height; row++) {
        const from = ((y + row) * this.#size.width + x) * 4
        this.#pixels.copy(part, row * width * 4, from, from + width * 4)
      }
      return new Picture({ width, height }, part)
    }
    resize({ width, height }) {
      const to = { width: width ?? Math.round(height * this.getAspectRatio()), height: height ?? Math.round(width / this.getAspectRatio()) }
      return new Picture(to, Buffer.from(ask({ op: 'picture.resize', ...this.#size, data: this.#pixels.toString('base64'), to }), 'base64'))
    }
  }
  const empty = () => new Picture({ width: 0, height: 0 }, null)
  /** A file is only ever used as an icon, and the host has its own. So all that counts is whether it is there. */
  const fromFile = (file) => Object.assign(empty(), { isEmpty: () => !fs.existsSync(file) })

  return {
    nativeImage: {
      createEmpty: empty,
      createFromPath: fromFile,
      createFromBitmap: (pixels, { width, height }) => new Picture({ width, height }, pixels)
    },
    desktopCapturer: {
      async getSources({ thumbnailSize = { width: 150, height: 150 } } = {}) {
        const all = await request({ op: 'picture.screens', ...thumbnailSize })
        return all.map(({ name, width, height, data }, i) => {
          const id = idOf(name, i)
          return { id: `screen:${id}:0`, name: name || `Screen ${i + 1}`, display_id: String(id), thumbnail: new Picture({ width, height }, Buffer.from(data, 'base64')) }
        })
      }
    },
    /** What DevTools give: a finished PNG. */
    fromPng: (data) => ({ isEmpty: () => !data, toPNG: () => Buffer.from(data, 'base64') })
  }
}

module.exports = { createPictures }
