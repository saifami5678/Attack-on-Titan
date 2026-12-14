import { Vector3 } from 'three';

/** Moves the view smoothly from where it was to wherever it has to be now. */
export class ViewGlide {
  private readonly from = new Vector3();
  private elapsed = 1;
  private duration = 1;
  private pitchLeft = 0;

  get active(): boolean {
    return this.elapsed < this.duration;
  }

  /**
   * @param pitchChange how far the view should tilt on the way, in radians
   */
  begin(from: Vector3, seconds: number, pitchChange = 0): void {
    this.from.copy(from);
    this.elapsed = 0;
    this.duration = Math.max(0.01, seconds);
    this.pitchLeft = pitchChange;
  }

  stop(): void {
    this.elapsed = this.duration;
    this.pitchLeft = 0;
  }

  /**
   * @param view where the view belongs; receives the place on the way there
   * @returns how far to tilt the view in this frame
   */
  apply(seconds: number, view: Vector3): number {
    if (!this.active) return 0;
    const before = this.eased;
    this.elapsed = Math.min(this.duration, this.elapsed + seconds);
    const now = this.eased;
    view.lerpVectors(this.from, view, now);
    const share = before < 1 ? (now - before) / (1 - before) : 1;
    const tilt = this.pitchLeft * share;
    this.pitchLeft -= tilt;
    return tilt;
  }

  /** Starts gently and arrives gently. */
  private get eased(): number {
    const t = this.elapsed / this.duration;
    return t * t * t * (t * (t * 6 - 15) + 10);
  }
}
