import type { Look } from '../vendor/bot/engine'
import { PITCH } from '../vendor/ui/gaze'
import { Spring } from './spring'

/**
 * Eyes that follow something. The target may jump, for example from the text
 * cursor to the mouse, or disappear: the eyes do not. They swing over on a curve
 * (sideways is quicker than up and down), the body leans after them, and when
 * there is nothing left to look at they let go where they are.
 */
export class GazeFollower {
  private yaw = new Spring()
  private pitch = new Spring(PITCH)
  private mix = new Spring()
  private wander = new Spring(1)
  private leanX = new Spring()
  private leanY = new Spring()
  private goal = { yaw: 0, pitch: PITCH }

  /** How much the target decides at the moment, 0 to 1. */
  get hold(): number {
    return this.mix.value
  }

  /** True until everything has come to rest: keep drawing at full rate. */
  get moving(): boolean {
    return !(
      this.yaw.resting(this.goal.yaw, 0.05) &&
      this.pitch.resting(this.goal.pitch, 0.05) &&
      (this.mix.resting(0, 0.002) || this.mix.resting(1, 0.002))
    )
  }

  /**
   * `target` in degrees, or null for nothing to look at. `quick` above 1 for
   * things that must not lag, like being dragged. Returns the look for
   * `engine.setLook(look, now, 0)`, or null while the pose decides alone.
   */
  step(dt: number, target: { yaw: number; pitch: number } | null, quick = 1): Look | null {
    if (target) {
      // nothing shows yet, so start looking there right away
      if (this.mix.value < 0.01) {
        this.yaw.jump(target.yaw)
        this.pitch.jump(target.pitch)
      }
      this.goal = target
    }
    this.yaw.step(this.goal.yaw, dt, 13 * quick, 0.8)
    this.pitch.step(this.goal.pitch, dt, 9.5 * quick, 0.9)
    const mix = this.mix.step(target ? 1 : 0, dt, (target ? 9 : 5.5) * quick)
    this.wander.step(target ? 0 : 1, dt, 5)
    const leanX = this.leanX.step(target ? target.yaw * 0.0022 : 0, dt, 6.5 * quick, 0.55)
    const leanY = this.leanY.step(target ? (PITCH - target.pitch) * 0.0016 : 0, dt, 6 * quick, 0.6)
    if (!target && mix < 0.002) {
      this.mix.jump(0)
      if (Math.abs(leanX) + Math.abs(leanY) < 0.0005) return null
    }
    return { yaw: this.yaw.value, pitch: this.pitch.value, mix: Math.max(0, mix), spin: 0, wander: this.wander.value, leanX, leanY }
  }
}
