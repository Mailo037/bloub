// The introduction for new people: a card in the middle of the screen, and the real
// Bloub standing on its edge. At the end he hops off to his place on the desktop.
// This file moves the two windows. What the card shows is in src/onboarding.ts.
const { ipcMain, screen, systemPreferences } = require('electron')

const CARD_W = 480
const CARD_H = 520
const MARGIN = 12

/** The middle of the pet window, which is where Bloub is. */
const MIDDLE = 310
/** Radius of his body, as a part of the size people choose. The rest is room for his moves. */
const BODY = 0.316
/** On the card he is never bigger than this. src/pet.ts shrinks him to it. */
const MAX_BALL = 200
/** How far he stands into the card, so that he touches it while he breathes. */
const FEET = 6
/** Half of the room he needs on the desktop, with the bar below him. */
const DESK_W = 182
const DESK_H = 130

/** Pixels someone has to pull before he comes off the card. */
const LOOSE = 24

/** Seconds: getting ready to jump, and shaking it off after the landing. */
const CROUCH = 0.2
const SETTLE = 0.5

/** Rounds. Electron stops with an error at -0, which is what Math.round(-0.3) returns. */
const whole = (value) => Math.round(value) + 0
const clamp = (value, low, high) => Math.min(Math.max(value, low), Math.max(low, high))

/** The card, so that card and Bloub together are in the middle of the screen. */
function cardBounds(area, ball) {
  const body = 2 * BODY * Math.min(ball, MAX_BALL) - FEET
  const width = Math.min(CARD_W, area.width - 2 * MARGIN)
  const height = Math.floor(Math.min(CARD_H, area.height - body - 3 * MARGIN))
  return {
    x: whole(area.x + (area.width - width) / 2),
    y: whole(area.y + (area.height - body - height) / 2 + body),
    width,
    height
  }
}

/** Where the pet window has to be for Bloub to stand in the middle of the card's upper edge. */
function onCard(card, ball) {
  return [
    whole(card.x + card.width / 2 - MIDDLE),
    whole(card.y + FEET - BODY * Math.min(ball, MAX_BALL) - MIDDLE)
  ]
}

/** His place on the desktop. If the card is in the way, the place beside it. */
function besideCard(card, [homeX, homeY], area) {
  const x = homeX + MIDDLE
  const y = homeY + MIDDLE
  const covered = x + DESK_W > card.x && x - DESK_W < card.x + card.width && y + DESK_H > card.y && y - DESK_H < card.y + card.height
  if (!covered) return [homeX, homeY]
  const right = card.x + card.width + MARGIN + DESK_W
  const left = card.x - MARGIN - DESK_W
  const middle = whole(card.y + card.height / 2 - MIDDLE)
  if (right + DESK_W <= area.x + area.width) return [whole(right - MIDDLE), middle]
  if (left - DESK_W >= area.x) return [whole(left - MIDDLE), middle]
  return [homeX, homeY]
}

/** A point on the way of a jump: up, over the highest point and down again. `t` runs from 0 to 1. */
function jump([x0, y0], [x1, y1], height, t) {
  const along = 0.7 * t + 0.3 * t * t * (3 - 2 * t)
  return [whole(x0 + (x1 - x0) * along), whole(y0 + (y1 - y0) * t - 4 * height * t * (1 - t))]
}

/** What his body does during a jump: crouch, stretch, lean into it, land flat and swing out. */
function jumpBody(seconds, dx, r) {
  const lean = clamp(dx / 40, -14, 14)
  // He is drawn around his middle. This keeps his feet where they are while he is flat.
  const flat = (squash) => ({ squash, y: r * (1 - Math.sqrt(squash)) })
  const land = CROUCH + seconds
  return {
    kind: 'body',
    duration: land + SETTLE,
    bodyKeyframes: [
      { t: 0, rot: 0, ...flat(1) },
      { t: CROUCH * 0.75, rot: -lean * 0.4, ...flat(0.68) },
      { t: CROUCH + seconds * 0.2, rot: lean, squash: 1.28, y: 0 },
      { t: CROUCH + seconds * 0.55, rot: 0, squash: 1, y: 0 },
      { t: CROUCH + seconds * 0.9, rot: -lean * 0.4, squash: 1.18, y: 0 },
      { t: land + 0.07, rot: 0, ...flat(0.66) },
      { t: land + 0.22, rot: 0, ...flat(1.14) },
      { t: land + 0.36, rot: 0, ...flat(0.95) },
      { t: land + SETTLE, rot: 0, ...flat(1) }
    ]
  }
}

function prefersReducedMotion() {
  try {
    return systemPreferences.getAnimationSettings().prefersReducedMotion
  } catch {
    return false
  }
}

/**
 * `pet` moves the pet window and talks to it, `home` is where it belongs on the desktop,
 * `openCard` creates the window for the card and `done` is called when it has closed.
 */
function createOnboarding({ openCard, pet, home, ballSize, beforeOpen, done }) {
  let card = null
  /** 'off', on the 'card', or on the 'desk'top while the card is still there. */
  let place = 'off'
  /** Someone has put him somewhere, so he stays there. */
  let free = false
  let pulled = 0
  /** The jump he is on or was on last: where to, and what happens there. */
  let goal = null
  let flight = null
  let slide = null

  const isOpen = () => !!card && !card.isDestroyed()
  const area = () => {
    const [x, y] = isOpen() ? [card.getBounds().x + CARD_W / 2, card.getBounds().y] : pet.position().map((v) => v + MIDDLE)
    return screen.getDisplayNearestPoint({ x: whole(x), y: whole(y) }).workArea
  }

  function setPlace(next) {
    if (next === place) return
    place = next
    pet.send('onboarding:place', place)
  }

  /** Jumps to a place that may still move. */
  function hop(target, landed) {
    goal = { target, landed }
    clearInterval(flight)
    const from = pet.position()
    const [x, y] = target()
    const distance = Math.hypot(x - from[0], y - from[1])
    if (distance < 2 || prefersReducedMotion()) {
      flight = null
      pet.move(x, y)
      return landed?.()
    }
    const seconds = clamp(0.4 + distance / 2200, 0.45, 0.9)
    const r = BODY * Math.min(ballSize(), MAX_BALL)
    const roof = Math.min(from[1], y) + MIDDLE - r - area().y
    const height = clamp(60 + distance * 0.16, 20, Math.min(170, roof))
    pet.send('pet:custom-anim', jumpBody(seconds, x - from[0], r))
    const start = performance.now() + CROUCH * 1000
    flight = setInterval(() => {
      const t = clamp((performance.now() - start) / 1000 / seconds, 0, 1)
      pet.move(...jump(from, target(), height, t))
      if (t < 1) return
      clearInterval(flight)
      flight = null
      landed?.()
    }, 1000 / 60)
  }

  const cardSpot = () => onCard(card.getBounds(), ballSize())
  const deskSpot = () => besideCard(card.getBounds(), home(), area())

  /** From now on he stays where he is put, like on every other day. */
  function release() {
    if (place === 'off') return
    clearInterval(flight)
    flight = null
    free = true
    setPlace(isOpen() ? 'desk' : 'off')
  }

  function stand(onTheCard) {
    if (!isOpen() || free) return
    pet.show()
    if (onTheCard) {
      setPlace('card')
      hop(cardSpot)
    } else {
      const spot = deskSpot()
      hop(() => spot, () => setPlace('desk'))
    }
  }

  function open() {
    pet.show()
    if (isOpen()) {
      card.show()
      card.focus()
      return
    }
    beforeOpen?.()
    const mine = card = openCard(cardBounds(area(), ballSize()))
    free = false
    pulled = 0
    stand(true)
    mine.on('move', update)
    // Without its page the card would be an empty box that nobody can close.
    let repairs = 0
    let broken = false
    const repair = () => setTimeout(() => {
      if (mine !== card || mine.isDestroyed()) return
      if (++repairs > 5) {
        // Nobody has seen it, so it comes again next time.
        broken = true
        return mine.destroy()
      }
      mine.webContents.reload()
      stand(true)
    }, repairs * 500)
    mine.webContents.on('render-process-gone', (_event, { reason }) => { if (reason !== 'clean-exit') repair() })
    // -3 only says that another load has taken over
    mine.webContents.on('did-fail-load', (_event, code, _text, _url, isMainFrame) => { if (isMainFrame && code !== -3) repair() })
    // A click on the card puts it in front of everything, also of the feet on its edge.
    mine.on('focus', () => pet.raise())
    mine.on('closed', () => {
      if (mine !== card) return
      card = null
      clearInterval(slide)
      if (free) setPlace('off')
      else {
        const spot = home()
        hop(() => spot, () => setPlace('off'))
      }
      if (!broken) done()
    })
  }

  /** The card was moved or he has another size: he stays on its edge. */
  function update() {
    if (isOpen() && place === 'card' && !flight && !pulled) pet.move(...cardSpot())
  }

  /** Makes room for the browser, which opens in the middle. */
  function aside() {
    if (!isOpen() || slide) return
    const from = card.getBounds()
    const { x, width } = area()
    const to = x + width - from.width - MARGIN
    // Whoever has moved the card knows where they want it.
    if (Math.abs(from.x + from.width / 2 - (x + width / 2)) > from.width / 2) return
    const start = performance.now()
    slide = setInterval(() => {
      const t = prefersReducedMotion() ? 1 : clamp((performance.now() - start) / 420, 0, 1)
      if (isOpen()) card.setPosition(whole(from.x + (to - from.x) * t * t * (3 - 2 * t)), from.y)
      if (t < 1 && isOpen()) return
      clearInterval(slide)
      slide = null
    }, 1000 / 60)
  }

  const tell = (what) => { if (isOpen()) card.webContents.send('onboarding:tried', what) }

  ipcMain.on('onboarding:open', open)
  ipcMain.on('onboarding:close', () => { if (isOpen()) card.close() })
  ipcMain.on('onboarding:stand', (_event, onTheCard) => stand(!!onTheCard))
  ipcMain.on('onboarding:play', (_event, id) => { if (isOpen()) pet.send('pet:play-state', String(id)) })
  ipcMain.on('onboarding:aside', aside)
  ipcMain.on('onboarding:tried', (_event, what) => tell(what))
  ipcMain.handle('onboarding:place', () => place)

  return {
    open,
    tell,
    update,
    release,
    window: () => (isOpen() ? card : null),
    /** Where the pet window starts when the introduction comes up by itself. */
    firstPosition: () => {
      const { workArea } = screen.getPrimaryDisplay()
      return onCard(cardBounds(workArea, ballSize()), ballSize())
    },
    /** He was pulled. True as long as he still belongs to the card, so the place is not saved. */
    dragged(dx, dy) {
      if (place === 'off') return false
      // The card must not cover him.
      if (!pulled) pet.raise()
      pulled += Math.hypot(dx, dy)
      if (free) return false
      clearInterval(flight)
      flight = null
      if (place === 'card' && pulled < LOOSE) return true
      release()
      return false
    },
    /** He was let go, also after a plain click. True if this is not his own place yet, so it is not saved. */
    dropped() {
      const placed = place !== 'off' && !free
      // Pulled a little, he goes on to where he was standing or jumping.
      if (placed && pulled) hop(goal.target, goal.landed)
      pulled = 0
      return placed
    }
  }
}

module.exports = { createOnboarding, cardBounds, onCard, besideCard, jump, jumpBody, BODY, FEET, MIDDLE }
