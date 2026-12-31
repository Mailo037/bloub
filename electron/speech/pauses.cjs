// Long recordings are read in parts. Cutting where nobody speaks keeps every word whole.
const RATE = 16000
const FRAME = RATE / 50

/** How loud each 20 ms are. */
function loudness(samples, from, to) {
  const frames = []
  for (let at = from; at + FRAME <= to; at += FRAME) {
    let sum = 0
    for (let i = at; i < at + FRAME; i++) sum += samples[i] * samples[i]
    frames.push(sum)
  }
  return frames
}

/** The middle of the quietest 300 ms between two places. */
function quietest(samples, from, to) {
  const frames = loudness(samples, from, to)
  const width = Math.min(15, frames.length)
  if (!width) return to
  let sum = frames.slice(0, width).reduce((a, b) => a + b, 0)
  let best = sum, at = 0
  for (let i = width; i < frames.length; i++) {
    sum += frames[i] - frames[i - width]
    // Later is better when it is equally quiet: fewer parts.
    if (sum <= best) { best = sum; at = i - width + 1 }
  }
  return from + Math.round((at + width / 2) * FRAME)
}

/** Parts of at most `maxSeconds`, cut at the quietest place in the second half of each. */
function splitAtPauses(samples, maxSeconds) {
  const max = maxSeconds * RATE
  const parts = []
  let from = 0
  while (samples.length - from > max) {
    const cut = quietest(samples, from + max / 2, from + max)
    parts.push(samples.subarray(from, cut))
    from = cut
  }
  parts.push(samples.subarray(from))
  return parts
}

module.exports = { splitAtPauses, RATE }
