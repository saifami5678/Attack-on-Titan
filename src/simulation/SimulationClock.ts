/**
 * The world's own clock. It is completely separate from real time and from the
 * frame rate: it only moves when `advance` is called, and never while paused.
 */
export const SECONDS_PER_DAY = 86_400;
export const DAYS_PER_YEAR = 360;

export interface SimulationClockOptions {
  /** Hour of day (0-24) at which a new simulation starts. */
  startHour: number;
  /** Day of year (0-359) at which a new simulation starts. 0 = spring equinox. */
  startDayOfYear: number;
  /** Real seconds that one simulated day takes at timeScale 1. */
  realSecondsPerDay: number;
  timeScale: number;
}

export interface ClockReading {
  day: number;
  hour: number;
  minute: number;
}

export class SimulationClock {
  /** Simulated seconds since midnight on day zero. */
  private elapsed: number;
  private isPaused = false;
  private timesSet = 0;
  private scale: number;
  private realSecondsPerDay: number;
  private readonly startDayOfYear: number;

  constructor(options: SimulationClockOptions) {
    this.elapsed = options.startHour * 3600;
    this.scale = options.timeScale;
    this.realSecondsPerDay = options.realSecondsPerDay;
    this.startDayOfYear = options.startDayOfYear;
  }

  get paused(): boolean {
    return this.isPaused;
  }

  /** How often the time was set by hand, which tells a jump apart from time passing quickly. */
  get jumps(): number {
    return this.timesSet;
  }

  get timeScale(): number {
    return this.scale;
  }

  /** Simulated seconds since the simulation's first midnight. */
  get elapsedSeconds(): number {
    return this.elapsed;
  }

  /** Simulated seconds that pass per real second. */
  get rate(): number {
    return (SECONDS_PER_DAY / this.realSecondsPerDay) * this.scale;
  }

  /** Continuous hour of day, e.g. 13.5 = 1:30 in the afternoon. */
  get hourOfDay(): number {
    return (this.elapsed % SECONDS_PER_DAY) / 3600;
  }

  /** Continuous day of year, used for the sun's seasonal height. */
  get dayOfYear(): number {
    return (this.startDayOfYear + this.elapsed / SECONDS_PER_DAY) % DAYS_PER_YEAR;
  }

  get reading(): ClockReading {
    const totalMinutes = Math.floor(this.elapsed / 60);
    return {
      day: Math.floor(totalMinutes / 1440) + 1,
      hour: Math.floor(totalMinutes / 60) % 24,
      minute: totalMinutes % 60,
    };
  }

  /**
   * Moves time forward by a number of real seconds.
   * @returns the simulated seconds that passed (0 while paused).
   */
  advance(realSeconds: number): number {
    if (this.isPaused || !(realSeconds > 0)) return 0;
    const simulated = realSeconds * this.rate;
    this.elapsed += simulated;
    return simulated;
  }

  setPaused(paused: boolean): void {
    this.isPaused = paused;
  }

  setTimeScale(scale: number): void {
    if (!(scale > 0) || !Number.isFinite(scale)) {
      throw new RangeError(`Time scale must be a positive number, got ${scale}`);
    }
    this.scale = scale;
  }

  setRealSecondsPerDay(seconds: number): void {
    if (!(seconds > 0) || !Number.isFinite(seconds)) {
      throw new RangeError(`Day length must be a positive number, got ${seconds}`);
    }
    this.realSecondsPerDay = seconds;
  }

  /** Jumps to an hour within the current day. Works while paused. */
  setHourOfDay(hour: number): void {
    const wrapped = ((hour % 24) + 24) % 24;
    const dayStart = Math.floor(this.elapsed / SECONDS_PER_DAY) * SECONDS_PER_DAY;
    this.elapsed = dayStart + wrapped * 3600;
    this.timesSet += 1;
  }

  /** Restores a saved time. */
  setElapsedSeconds(seconds: number): void {
    if (!(seconds >= 0) || !Number.isFinite(seconds)) {
      throw new RangeError(`Elapsed time must be zero or more, got ${seconds}`);
    }
    this.elapsed = seconds;
    this.timesSet += 1;
  }
}
