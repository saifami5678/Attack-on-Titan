/**
 * The heartbeat of the program.
 *
 * Drawing happens as often as the computer can manage, but the simulation always
 * moves in equal steps of 1/60 s. That way physics behaves identically on a slow
 * laptop and a fast desktop; a slow frame simply runs several steps in a row.
 */
export const FIXED_STEP_SECONDS = 1 / 60;

/** After a long hiccup, time beyond this is dropped instead of being "caught up". */
const MAX_STEPS_PER_FRAME = 6;

export interface LoopCallbacks {
  /** One fixed simulation step. */
  fixedUpdate(stepSeconds: number): void;
  /**
   * Once per drawn frame.
   * @param frameSeconds real time since the previous frame
   * @param blend 0..1, how far we are between the last two fixed steps
   */
  frameUpdate(frameSeconds: number, blend: number): void;
  onError(error: unknown): void;
}

/** The timing arithmetic on its own, so it can be tested without a browser. */
export class StepAccumulator {
  private pending = 0;

  /** Adds frame time and returns how many fixed steps should run now. */
  add(frameSeconds: number): number {
    this.pending += Math.max(0, frameSeconds);
    let steps = Math.floor(this.pending / FIXED_STEP_SECONDS + 1e-9);
    this.pending = Math.max(0, this.pending - steps * FIXED_STEP_SECONDS);
    if (steps > MAX_STEPS_PER_FRAME) {
      steps = MAX_STEPS_PER_FRAME;
      this.pending = 0;
    }
    return steps;
  }

  get blend(): number {
    return Math.min(1, this.pending / FIXED_STEP_SECONDS);
  }
}

/**
 * The shortest time to leave between two pictures for a frame rate. Screens show a new
 * picture only at fixed moments, so this allows for moments that come slightly early.
 */
export function frameSpacing(picturesPerSecond: number): number {
  return picturesPerSecond >= 60 ? 0 : 1 / picturesPerSecond - 1 / 240;
}

export class GameLoop {
  /**
   * Shortest time between two drawn frames. Zero draws as often as possible; a longer
   * time leaves the computer free for something else.
   */
  minimumFrameSeconds = 0;
  private readonly accumulator = new StepAccumulator();
  private requestId: number | null = null;
  private previousTime: number | null = null;

  constructor(private readonly callbacks: LoopCallbacks) {}

  start(): void {
    if (this.requestId !== null) return;
    this.previousTime = null;
    this.requestId = requestAnimationFrame(this.tick);
  }

  stop(): void {
    if (this.requestId !== null) cancelAnimationFrame(this.requestId);
    this.requestId = null;
  }

  private readonly tick = (now: number): void => {
    this.requestId = requestAnimationFrame(this.tick);
    const frameSeconds =
      this.previousTime === null ? 0 : Math.max(0, (now - this.previousTime) / 1000);
    if (this.previousTime !== null && frameSeconds < this.minimumFrameSeconds) return;
    this.previousTime = now;
    try {
      const steps = this.accumulator.add(frameSeconds);
      for (let i = 0; i < steps; i += 1) this.callbacks.fixedUpdate(FIXED_STEP_SECONDS);
      this.callbacks.frameUpdate(frameSeconds, this.accumulator.blend);
    } catch (error) {
      // A broken frame would fail again 60 times a second, so stop and report once.
      this.stop();
      this.callbacks.onError(error);
    }
  };
}
