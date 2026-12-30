/**
 * Taktgeber fuer die Pet-Schleife.
 *
 * Das Pet-Fenster ist den ganzen Tag offen, deshalb zaehlt jedes gezeichnete
 * Bild. Eine nackte requestAnimationFrame-Schleife zeichnet so oft, wie der
 * Monitor es hergibt (144-mal pro Sekunde auf einem 144-Hz-Schirm) — auch dann,
 * wenn der Bloub nur ruhig atmet. Der Taktgeber passt das Tempo an:
 *
 *   full    jedes Monitor-Bild (Ziehen: der Bloub klebt am Cursor)
 *   smooth  mindestens 60 Bilder/s, darueber immer ein ganzer Teiler der
 *           Bildfrequenz (100 Hz -> 100, 120 Hz -> 60, 144 Hz -> 72), damit es
 *           nicht ruckelt
 *   calm    rund 30 Bilder/s ueber einen Timer; dazwischen schlaeft der
 *           Renderer wirklich, statt jedes Monitor-Bild abzuwarten
 *
 * Pausiert (Fenster ausgeblendet) wird gar nichts gezeichnet.
 */
export type FramePace = 'full' | 'smooth' | 'calm'

export interface FramePacer {
  start(): void
  /** Sofort das naechste Bild zeichnen, falls gerade im Ruhetakt gewartet wird. */
  wake(): void
  setPaused(paused: boolean): void
  readonly paused: boolean
}

/**
 * Kuerzester Bildabstand bei `smooth`. Liegt zwischen 1/120 s und 1/110 s: ein Bild
 * wird nur ausgelassen, wenn danach noch mindestens 60 pro Sekunde uebrig bleiben.
 */
const SMOOTH_MIN_MS = 8.8
/** Etwas unter 1/30 s: der Timer feuert eher zu spaet, das rAF danach rastet auf dem naechsten Monitor-Bild ein. */
const CALM_DELAY_MS = 31

/** `render` zeichnet ein Bild und liefert das Tempo bis zum naechsten. */
export function createFramePacer(render: (ms: number) => FramePace): FramePacer {
  let raf = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let last = -Infinity
  let pace: FramePace = 'smooth'
  let started = false
  let paused = false

  function request() {
    if (!raf) raf = requestAnimationFrame(onFrame)
  }

  function cancel() {
    if (raf) cancelAnimationFrame(raf)
    raf = 0
    clearTimeout(timer)
    timer = undefined
  }

  function onFrame(ms: number) {
    raf = 0
    if (pace !== 'full' && ms - last < SMOOTH_MIN_MS) {
      request()
      return
    }
    last = ms
    // Ein Fehler in einem Bild darf die Schleife nicht beenden.
    pace = 'smooth'
    try {
      pace = render(ms)
    } finally {
      if (!paused) {
        if (pace === 'calm') {
          timer = setTimeout(() => {
            timer = undefined
            request()
          }, CALM_DELAY_MS)
        } else request()
      }
    }
  }

  return {
    start() {
      started = true
      if (!paused) request()
    },
    wake() {
      if (timer === undefined) return
      clearTimeout(timer)
      timer = undefined
      request()
    },
    setPaused(next) {
      if (next === paused) return
      paused = next
      cancel()
      if (started && !paused) request()
    },
    get paused() {
      return paused
    }
  }
}
