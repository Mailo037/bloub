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
