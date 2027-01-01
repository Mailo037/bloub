// What pages and the backend send each other. JSON has no bytes and no `undefined`, so
// recordings and samples travel as base64. Used by both sides: it must run in a page and in Node.
;(function (root) {
  const KINDS = { Uint8Array, Int16Array, Int32Array, Float32Array, Float64Array }
  const toText = (bytes) => {
    if (typeof Buffer === 'function') return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64')
    let text = ''
    for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000))
    return btoa(text)
  }
  const toBytes = (text) => {
    if (typeof Buffer === 'function') return new Uint8Array(Buffer.from(text, 'base64'))
    const raw = atob(text)
    const bytes = new Uint8Array(raw.length)
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i)
    return bytes
  }
  function pack(value) {
    return JSON.stringify(value, function (key) {
      const item = this[key] // JSON has already turned a Buffer into a list of numbers
      if (item instanceof ArrayBuffer) return { $bytes: 'ArrayBuffer', data: toText(new Uint8Array(item)) }
      if (ArrayBuffer.isView(item)) {
        const kind = KINDS[item.constructor.name] ? item.constructor.name : 'Uint8Array'
        return { $bytes: kind, data: toText(new Uint8Array(item.buffer, item.byteOffset, item.byteLength)) }
      }
      return item
    })
  }
  function unpack(text) {
    return JSON.parse(text, (_key, value) => {
      if (!value || typeof value !== 'object' || typeof value.$bytes !== 'string') return value
      const { buffer } = toBytes(value.data)
      return value.$bytes === 'ArrayBuffer' ? buffer : new (KINDS[value.$bytes] || Uint8Array)(buffer)
    })
  }
  const wire = { pack, unpack }
  if (typeof module === 'object' && module.exports) module.exports = wire
  else root.bloubWire = wire
})(globalThis)
