import { afterEach, describe, expect, it, vi } from 'vitest';
import { FIXED_STEP_SECONDS, GameLoop, StepAccumulator, frameSpacing } from '../../src/core/GameLoop';
import { moonDirection, moonIllumination, sunDirection } from '../../src/simulation/Celestial';
import { SECONDS_PER_DAY, SimulationClock } from '../../src/simulation/SimulationClock';
import { SimulationManager } from '../../src/simulation/SimulationManager';

function createClock(timeScale = 1): SimulationClock {
  return new SimulationClock({
    startHour: 9,
    startDayOfYear: 0,
    realSecondsPerDay: 1440,
    timeScale,
  });
}

describe('SimulationClock', () => {
  it('advances one simulated minute per real second at normal speed', () => {
    const clock = createClock();
    expect(clock.advance(1)).toBeCloseTo(60);
    expect(clock.reading).toEqual({ day: 1, hour: 9, minute: 1 });
  });

  it('runs faster in proportion to the time scale', () => {
    const clock = createClock(10);
    clock.advance(6);
    expect(clock.hourOfDay).toBeCloseTo(10);
  });

  it('does not move at all while paused, then continues from the same moment', () => {
    const clock = createClock();
    clock.advance(5);
    const before = clock.elapsedSeconds;
    clock.setPaused(true);
    expect(clock.advance(100)).toBe(0);
    expect(clock.elapsedSeconds).toBe(before);
    clock.setPaused(false);
    clock.advance(1);
    expect(clock.elapsedSeconds).toBeCloseTo(before + 60);
  });

  it('rolls over midnight into the next day', () => {
    const clock = createClock();
    clock.advance(16 * 60);
    expect(clock.reading).toEqual({ day: 2, hour: 1, minute: 0 });
  });

  it('can jump to another hour without changing the day, even while paused', () => {
    const clock = createClock();
    clock.advance(24 * 60);
    clock.setPaused(true);
    clock.setHourOfDay(18.5);
    expect(clock.reading).toEqual({ day: 2, hour: 18, minute: 30 });
  });

  it('counts jumps made by hand, but not time passing, however fast', () => {
    const clock = createClock(1000);
    clock.advance(30);
    expect(clock.jumps).toBe(0);
    clock.setHourOfDay(3);
    clock.setElapsedSeconds(5000);
    expect(clock.jumps).toBe(2);
  });

  it('rejects impossible speeds', () => {
    const clock = createClock();
    expect(() => clock.setTimeScale(0)).toThrow(RangeError);
    expect(() => clock.setTimeScale(Number.NaN)).toThrow(RangeError);
  });
});

describe('SimulationManager', () => {
  it('updates systems while running and never while paused', () => {
    const manager = new SimulationManager(createClock());
    const step = vi.fn();
    manager.addSystem({ name: 'test', step });
    manager.step(FIXED_STEP_SECONDS);
    expect(step).toHaveBeenCalledTimes(1);
    expect(step.mock.calls[0][1]).toBeCloseTo(1);

    manager.clock.setPaused(true);
    for (let i = 0; i < 50; i += 1) manager.step(FIXED_STEP_SECONDS);
    expect(step).toHaveBeenCalledTimes(1);
    expect(manager.stepCount).toBe(1);
  });

  it('refuses two systems with the same name', () => {
    const manager = new SimulationManager(createClock());
    manager.addSystem({ name: 'same', step: () => {} });
    expect(() => manager.addSystem({ name: 'same', step: () => {} })).toThrow();
  });
});

describe('StepAccumulator', () => {
  it('runs the same number of steps per second at any frame rate', () => {
    for (const framesPerSecond of [20, 30, 60, 144]) {
      const accumulator = new StepAccumulator();
      let steps = 0;
      for (let i = 0; i < framesPerSecond * 4; i += 1) steps += accumulator.add(1 / framesPerSecond);
      expect(Math.abs(steps - 240)).toBeLessThanOrEqual(1);
    }
  });

  it('drops lost time after a long stall instead of racing to catch up', () => {
    const accumulator = new StepAccumulator();
    expect(accumulator.add(10)).toBe(6);
    expect(accumulator.add(0)).toBe(0);
  });
});

describe('GameLoop', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('draws rarely when asked to, and at full speed again afterwards', () => {
    let next: FrameRequestCallback = () => {};
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      next = callback;
      return 1;
    });
    vi.stubGlobal('cancelAnimationFrame', () => {});
    let frames = 0;
    let now = 0;
    const onError = vi.fn();
    const loop = new GameLoop({ fixedUpdate: () => {}, frameUpdate: () => (frames += 1), onError });
    const framesIn = (seconds: number): number => {
      const before = frames;
      for (let i = 0; i < seconds * 60; i += 1) next((now += 1000 / 60));
      return frames - before;
    };
    loop.start();
    expect(framesIn(3)).toBe(180);
    loop.minimumFrameSeconds = 0.5;
    const rare = framesIn(3);
    expect(rare).toBeGreaterThanOrEqual(5);
    expect(rare).toBeLessThanOrEqual(6);
    loop.minimumFrameSeconds = frameSpacing(60);
    expect(framesIn(3)).toBe(180);
    loop.minimumFrameSeconds = frameSpacing(30);
    expect(framesIn(3)).toBe(90);
    expect(onError).not.toHaveBeenCalled();
  });
});

describe('sun and moon', () => {
  it('puts the sun high in the south at noon and below the horizon at midnight', () => {
    const noon = sunDirection(12, 90);
    expect(noon.y).toBeGreaterThan(0.9);
    expect(noon.z).toBeGreaterThan(0);
    expect(sunDirection(0, 90).y).toBeLessThan(0);
  });

  it('raises the sun in the east and sets it in the west', () => {
    expect(sunDirection(6.5, 0).x).toBeGreaterThan(0.9);
    expect(sunDirection(17.5, 0).x).toBeLessThan(-0.9);
  });

  it('gives longer days in summer than in winter', () => {
    const daylight = (day: number): number => {
      let hours = 0;
      for (let hour = 0; hour < 24; hour += 0.1) if (sunDirection(hour, day).y > 0) hours += 0.1;
      return hours;
    };
    expect(daylight(90)).toBeGreaterThan(14.5);
    expect(daylight(270)).toBeLessThan(9.5);
  });

  it('always returns unit directions', () => {
    for (let hour = 0; hour < 24; hour += 1.7) {
      const sun = sunDirection(hour, 40);
      const moon = moonDirection(hour, 40, hour / 24);
      expect(Math.hypot(sun.x, sun.y, sun.z)).toBeCloseTo(1, 6);
      expect(Math.hypot(moon.x, moon.y, moon.z)).toBeCloseTo(1, 6);
    }
  });

  it('keeps moon illumination between new and full', () => {
    const values = Array.from({ length: 30 }, (_, day) => moonIllumination(day));
    expect(Math.min(...values)).toBeLessThan(0.02);
    expect(Math.max(...values)).toBeGreaterThan(0.98);
    expect(SECONDS_PER_DAY).toBe(86_400);
  });
});
