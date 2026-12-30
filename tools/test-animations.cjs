// Checks every avatar state without a browser: finite numbers, decor inside the
// frame, no jump on the way back to idle. Also makes sure each animation the AI
// can ask for really exists. Run with: node tools/test-animations.cjs
const path = require('node:path')
const assert = require('node:assert/strict')
const { ALL_TOOLS } = require('../electron/chat/tools.cjs')

async function main() {
  const { createServer } = await import('vite')
  const server = await createServer({
    root: path.join(__dirname, '..'),
    configFile: false,
    logLevel: 'error',
    server: { middlewareMode: true },
    optimizeDeps: { noDiscovery: true }
  })
  try {
    const { STATES, STATE_BY_ID, POSES } = await server.ssrLoadModule('/vendor/bot/states.ts')
    const { EXTRA_STATES, EXTRA_POSES } = await server.ssrLoadModule('/vendor/bot/states-extra.ts')
    const { BotEngine } = await server.ssrLoadModule('/vendor/bot/engine.ts')
    const { RAYON, DEMI_VIEWBOX } = await server.ssrLoadModule('/vendor/bot/repere.ts')
    const { EXPRESSION_BY_ID } = await server.ssrLoadModule('/vendor/bot/expressions.ts')

    assert.equal(new Set(STATES.map((s) => s.id)).size, STATES.length, 'state ids are unique')
    for (const state of STATES) assert.ok(Number.isFinite(POSES[state.id]), `${state.id} has a preview pose`)
    for (const id of Object.keys(EXTRA_POSES)) assert.ok(STATE_BY_ID.has(id), `${id} is registered`)

    const numbers = (text) => (text.match(/-?\d+(\.\d+)?/g) || []).map(Number)
    for (const { id, duration } of EXTRA_STATES) {
      const engine = new BotEngine(RAYON, 'idle', null, EXPRESSION_BY_ID.get('neutre'))
      engine.setState(id, 1)
      let back = false
      let last = null
      for (let t = 0; t <= duration + 1; t += 1 / 60) {
        if (!back && t >= duration) { engine.setState('idle', 1 + t); back = true }
        const frame = engine.sample(1 + t)
        const at = `${id} at ${t.toFixed(2)} s`
        const text = JSON.stringify(frame)
        assert.ok(!text.includes('NaN') && !text.includes('Infinity'), `${at}: finite numbers`)
        for (const dot of frame.dots) {
          assert.ok([dot.x, dot.y, dot.r, dot.opacity].every(Number.isFinite), `${at}: finite decor`)
          if (dot.opacity > 0.3) {
            assert.ok(Math.max(Math.abs(dot.x), Math.abs(dot.y)) <= DEMI_VIEWBOX, `${at}: decor inside the frame`)
          }
        }
        const body = numbers(frame.bodyPath)
        assert.ok(body.every((v) => Math.abs(v) <= DEMI_VIEWBOX), `${at}: body inside the frame`)
        // the first path point is a good probe for a body that jumps between two frames
        if (last) {
          const step = Math.hypot(body[0] - last[0], body[1] - last[1])
          assert.ok(step < 0.26 * RAYON, `${at}: body moves smoothly (${step.toFixed(1)})`)
        }
        last = body
      }
    }
    console.log(`PASS ${EXTRA_STATES.length} new animations stay smooth and inside the frame (${STATES.length} states in total)`)

    // Every shape a user can pick, sampled over the whole move: the eyes stay on the body.
    const { SHAPES } = await server.ssrLoadModule('/vendor/bot/skins.ts')
    const inside = (x, y, points) => {
      let hit = false
      for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
        const [xi, yi] = points[i], [xj, yj] = points[j]
        if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit
      }
      return hit
    }
    for (const { id, duration } of EXTRA_STATES) {
      if (id === 'spin') continue // shows the back of its head on purpose
      for (const shape of SHAPES) {
        const engine = new BotEngine(RAYON, 'idle', shape.radii, EXPRESSION_BY_ID.get('neutre'))
        engine.setState(id, 1)
        let off = 0, faceless = 0, frames = 0, back = false
        for (let t = 0.5; t <= duration + 0.4; t += 1 / 20) {
          if (!back && t >= duration) { engine.setState('idle', 1 + t); back = true }
          const frame = engine.sample(1 + t)
          const raw = frame.bodyPath.match(/[A-Z][^A-Z]*/g).map((part) => numbers(part).slice(-2)).filter((pair) => pair.length === 2)
          const eyes = [
            ...frame.eyes.filter((eye) => eye.alpha > 0.3).map((eye) => numbers(eye.matrix).slice(-2)),
            ...frame.dots.filter((dot) => dot.color === 'paper' && dot.opacity > 0.3).map((dot) => [dot.x, dot.y])
          ]
          frames++
          if (!eyes.length) faceless++
          // a turning head may show an eye right on the rim, so allow a little
          const cx = raw.reduce((sum, p) => sum + p[0], 0) / raw.length
          const cy = raw.reduce((sum, p) => sum + p[1], 0) / raw.length
          if (eyes.some(([x, y]) => !inside(cx + (x - cx) * 0.92, cy + (y - cy) * 0.92, raw))) off++
        }
        assert.ok(off <= frames * 0.1, `${id} on ${shape.id}: eyes leave the body in ${off} of ${frames} frames`)
        assert.ok(faceless <= 2, `${id} on ${shape.id}: no face in ${faceless} frames`)
      }
    }
    console.log(`PASS eyes stay on the body for all ${SHAPES.length} shapes`)

    const { liveliness } = await server.ssrLoadModule('/vendor/bot/face.ts')
    const blinks = (from) => {
      let count = 0
      for (let t = from, shut = false; t < from + 60; t += 1 / 60) {
        const closed = liveliness(t).lid < 0.5
        if (closed && !shut) count++
        shut = closed
      }
      return count
    }
    for (const minute of [0, 14, 15, 30, 600]) assert.ok(blinks(minute * 60) >= 10, `still blinks after ${minute} min`)
    console.log('PASS Bloub keeps blinking for hours')

    const animate = ALL_TOOLS.find((tool) => tool.name === 'pet_animate')
    const ids = animate.parameters.properties.animation.enum.filter((id) => id !== 'stop')
    for (const id of ids) assert.ok(STATE_BY_ID.has(id), `pet_animate offers "${id}" but no such state exists`)
    for (const id of Object.keys(EXTRA_POSES)) assert.ok(ids.includes(id), `pet_animate offers "${id}"`)
    console.log(`PASS all ${ids.length} animations of pet_animate exist`)
  } finally {
    await server.close()
  }
}

main().catch((error) => { console.error('FAIL', error.message); process.exit(1) })
