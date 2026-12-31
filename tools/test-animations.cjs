// Checks every avatar state without a browser: finite numbers, decor inside the
// frame, nothing that jumps, starts or stops hard, eyes on the body. Also makes
// sure each animation the AI can ask for really exists. Run with: node tools/test-animations.cjs
const path = require('node:path')
const assert = require('node:assert/strict')
const { fork } = require('node:child_process')
const { ALL_TOOLS } = require('../electron/chat/tools.cjs')

// The slow checks share the work between processes: `motion`, and `shapes 0` to `shapes 2`.
const PARTS = [['motion'], ['shapes', '0'], ['shapes', '1'], ['shapes', '2']]
const [part, share] = process.argv.slice(2)

function runParts() {
  return Promise.all(PARTS.map((args) => new Promise((resolve, reject) => {
    fork(__filename, args).on('exit', (code) => (code ? reject(new Error(`in part "${args.join(' ')}"`)) : resolve()))
  })))
}

async function main() {
  const { createServer } = await import('vite')
  const server = await createServer({
    root: path.join(__dirname, '..'),
    configFile: false,
    logLevel: 'error',
    server: { middlewareMode: true, ws: false, hmr: false },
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

    const numbers = (text) => text.split(/[^\d.e-]+/).filter(Boolean).map(Number)
    const neutral = EXPRESSION_BY_ID.get('neutre')
    const visible = (dot) => dot.opacity > 0.3
    if (part === 'motion') {
      for (const { id, duration } of EXTRA_STATES) {
        const engine = new BotEngine(RAYON, 'idle', null, neutral)
        engine.setState(id, 1)
        let back = false
        for (let t = 0; t <= duration + 1; t += 1 / 60) {
          if (!back && t >= duration) { engine.setState('idle', 1 + t); back = true }
          const frame = engine.sample(1 + t)
          const at = `${id} at ${t.toFixed(2)} s`
          for (const dot of frame.dots.filter(visible)) {
            assert.ok(Math.max(Math.abs(dot.x), Math.abs(dot.y)) <= DEMI_VIEWBOX, `${at}: decor inside the frame (${dot.x.toFixed(0)}, ${dot.y.toFixed(0)})`)
          }
          assert.ok(numbers(frame.bodyPath).every((v) => Math.abs(v) <= DEMI_VIEWBOX), `${at}: body inside the frame`)
        }
      }
      console.log(`PASS ${EXTRA_STATES.length} own animations stay inside the frame`)

      // His time stands still while nobody sees him, but the states go on: a night of check-ins.
      const hidden = new BotEngine(RAYON, 'idle', null, neutral)
      for (let i = 0; i < 20_000; i++) hidden.setState(i % 2 ? 'idle' : 'thinking', 5)
      const once = new BotEngine(RAYON, 'idle', null, neutral)
      once.setState('thinking', 5)
      once.setState('idle', 5)
      assert.deepEqual(hidden.sample(5.1), once.sample(5.1), 'a thousand changes in one moment are one')
      console.log('PASS states do not pile up while he is hidden')

      // Nothing jumps: from one frame to the next eyes, body and decor may only go so
      // far, and no eye may start or stop at full speed. In px on a ball of radius 100.
      const LIMIT = { eyes: 18, eyesKick: 6, body: 15, decor: 0.6 }
      const px = 100 / RAYON
      const look = (frame) => {
        const points = frame.bodyPath.match(/[MC][^MCZ]*/g).map((part) => numbers(part).slice(-2))
        const xs = points.map((p) => p[0] * px), ys = points.map((p) => p[1] * px)
        return {
          box: [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)],
          eyes: frame.eyes.map((eye) => ({ at: numbers(eye.matrix).slice(-2).map((v) => v * px), alpha: eye.alpha })),
          dots: frame.dots.map((dot) => ({ x: dot.x * px, y: dot.y * px, alpha: dot.opacity }))
        }
      }
      /** Plays `cues` ([second, state]) and checks every step between two frames, from second `from` on. */
      const smoothly = (name, cues, until, from = 0) => {
        const engine = new BotEngine(RAYON, 'idle', null, neutral)
        const todo = [...cues]
        let last = null
        for (let n = 0; n / 60 <= until; n++) {
          const t = n / 60
          while (todo.length && t >= todo[0][0]) engine.setState(todo.shift()[1], 1 + t)
          if (t < from) continue
          const frame = engine.sample(1 + t)
          const at = `${name} at ${t.toFixed(2)} s`
          const text = JSON.stringify(frame)
          assert.ok(!text.includes('null,null') && !text.includes('NaN') && !text.includes('Infinity'), `${at}: finite numbers`)
          const now = look(frame)
          if (last) {
            const grown = Math.max(...now.box.map((v, i) => Math.abs(v - last.box[i])))
            assert.ok(grown <= LIMIT.body, `${at}: the body jumps (${grown.toFixed(1)} px)`)
            if (now.eyes.length === last.eyes.length) {
              now.steps = now.eyes.map((eye, i) => {
                const was = last.eyes[i]
                return eye.alpha > 0.3 && was.alpha > 0.3 ? [eye.at[0] - was.at[0], eye.at[1] - was.at[1]] : null
              })
              now.steps.forEach((step, i) => {
                if (!step) return
                const far = Math.hypot(...step)
                assert.ok(far <= LIMIT.eyes, `${at}: the eyes jump (${far.toFixed(1)} px)`)
                const before = last.steps?.[i]
                if (!before) return
                const kick = Math.hypot(step[0] - before[0], step[1] - before[1])
                assert.ok(kick <= LIMIT.eyesKick, `${at}: the eyes start or stop too hard (${kick.toFixed(1)} px)`)
              })
            }
            // what is new or gone has to be nearly invisible in that frame
            const near = (dot, others) => others.some((o) => Math.hypot(o.x - dot.x, o.y - dot.y) < 45)
            for (const dot of now.dots) if (dot.alpha > LIMIT.decor) assert.ok(near(dot, last.dots), `${at}: decor pops up`)
            for (const dot of last.dots) if (dot.alpha > LIMIT.decor) assert.ok(near(dot, now.dots), `${at}: decor vanishes`)
          }
          last = now
        }
      }
      const moves = STATES.filter((state) => state.id !== 'idle')
      for (const { id, duration } of moves) {
        const length = Math.min(duration, 6)
        smoothly(id, [[0.2, id], [0.2 + length, 'idle']], length + 1.6)
        // someone clicks in the middle of it, twice
        const middle = 0.2 + length * 0.45
        smoothly(`${id}, interrupted`, [[0.2, id], [middle, 'wave'], [middle + 0.15, 'excited'], [middle + 0.4, 'idle']], middle + 1.6, middle - 0.1)
      }
      console.log(`PASS nothing jumps in ${moves.length} states, also when they are interrupted`)
      return
    }

    if (part === 'shapes') {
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
      // spin shows the back of its head and absorb is swallowed, both on purpose
      for (const { id, duration } of STATES.filter((state) => state.baseBody && !['spin', 'absorb'].includes(state.id))) {
        for (const shape of SHAPES.filter((_, i) => i % 3 === Number(share))) {
          const engine = new BotEngine(RAYON, 'idle', shape.radii, EXPRESSION_BY_ID.get('neutre'))
          engine.setState(id, 1)
          let off = 0, faceless = 0, frames = 0, back = false
          for (let t = 0.5; t <= duration + 0.4; t += 1 / 8) {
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
      console.log(`PASS eyes stay on the body, part ${Number(share) + 1} of 3 of the ${SHAPES.length} shapes`)
      return
    }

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
    await runParts()
  } finally {
    await server.close()
  }
}

main().catch((error) => { console.error('FAIL', error.message); process.exit(1) })
