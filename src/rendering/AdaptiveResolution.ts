/** Share of the time between two frames that graphics work may fill. */
const TARGET = 0.85;
/** Lower the resolution only above this. The gap from TARGET stops the picture from see-sawing. */
const TOO_SLOW = 0.97;
/** Seconds of measurements behind each decision. */
const WINDOW = 1.2;
/** Seconds to ignore after a change, while measurements still include old frames. */
const SETTLE = 0.7;
const STEP = 0.04;

/**
 * Keeps movement smooth on computers that slow down when they get hot, by drawing
 * slightly fewer pixels when the graphics chip falls behind and more when it recovers.
 */
export class AdaptiveResolution {
  /** Multiplier for the preset's resolution, from MINIMUM to 1. */
  factor = 1;
  static readonly MINIMUM = 0.64;
  /** Milliseconds between two frames at the wanted frame rate. */
  budget = 1000 / 60;

  private sum = 0;
  private count = 0;
  private elapsed = -SETTLE;
  private comfortableWindows = 0;

  reset(): void {
    this.factor = 1;
    this.comfortableWindows = 0;
    this.startWindow();
  }

  private startWindow(): void {
    this.sum = 0;
    this.count = 0;
    this.elapsed = -SETTLE;
  }

  /**
   * Call once per frame.
   * @param gpuMilliseconds recent graphics time, or null if the browser cannot measure it
   * @returns true when `factor` changed
   */
  update(frameSeconds: number, gpuMilliseconds: number | null): boolean {
    if (gpuMilliseconds === null) return false;
    this.elapsed += frameSeconds;
    if (this.elapsed < 0) return false;
    this.sum += gpuMilliseconds;
    this.count += 1;
    if (this.elapsed < WINDOW) return false;

    const average = this.sum / this.count;
    const next = this.decide(average);
    this.startWindow();
    if (Math.abs(next - this.factor) < STEP / 2) return false;
    this.factor = next;
    return true;
  }

  private decide(average: number): number {
    if (average > TOO_SLOW * this.budget) {
      this.comfortableWindows = 0;
      // Work grows with the number of pixels, which is the square of this factor.
      const ideal = this.factor * Math.sqrt((TARGET * this.budget) / average);
      const stepped = Math.floor(ideal / STEP + 1e-6) * STEP;
      return Math.max(AdaptiveResolution.MINIMUM, stepped);
    }
    // Sharpen again one small step at a time, after two calm spells. A lightly loaded chip
    // lowers its own speed to save power, so waiting for very low times would wait forever.
    if (average < TARGET * this.budget) this.comfortableWindows += 1;
    else this.comfortableWindows = 0;
    if (this.comfortableWindows < 2) return this.factor;
    this.comfortableWindows = 0;
    return Math.min(1, this.factor + STEP);
  }
}
