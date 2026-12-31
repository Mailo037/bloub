/**
 * A value that follows its goal like something with weight: it needs a moment to
 * get going, and with `swing` below 1 it runs a little past the goal and comes
 * back. Solved exactly, so it behaves the same at 30 and at 144 frames per second.
 */
export class Spring {
  velocity = 0

  constructor(public value = 0) {}

  /**
   * One step of `dt` seconds. `speed`: how fast it reacts, about 5 is lazy and 20
   * is quick. `swing`: 1 arrives without overshoot, 0.4 wobbles.
   */
  step(goal: number, dt: number, speed: number, swing = 1): number {
    if (dt <= 0) return this.value
    const x = this.value - goal
    const v = this.velocity
    if (swing >= 1) {
      const c = v + speed * x
      const e = Math.exp(-speed * dt)
      this.value = goal + (x + c * dt) * e
      this.velocity = (v - speed * c * dt) * e
    } else {
      const decay = swing * speed
      const w = speed * Math.sqrt(1 - swing * swing)
      const b = (v + decay * x) / w
      const e = Math.exp(-decay * dt)
      const cos = Math.cos(w * dt)
      const sin = Math.sin(w * dt)
      this.value = goal + (x * cos + b * sin) * e
      this.velocity = ((b * w - decay * x) * cos - (x * w + decay * b) * sin) * e
    }
    return this.value
  }

  /** Be there at once, without any speed left. */
  jump(to: number) {
    this.value = to
    this.velocity = 0
  }

  /** At `goal` and not moving any more, within `slack`. */
  resting(goal: number, slack: number): boolean {
    return Math.abs(this.value - goal) < slack && Math.abs(this.velocity) < slack * 8
  }
}
