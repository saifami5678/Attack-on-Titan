import { describe, expect, it, vi } from 'vitest';
import {
  Configuration,
  DEFAULT_SETTINGS,
  SETTING_RANGES,
  sanitizeSettings,
} from '../../src/core/Configuration';
import { EventBus } from '../../src/core/EventBus';
import { AdaptiveResolution } from '../../src/rendering/AdaptiveResolution';
import { MemoryBackend, SaveManager } from '../../src/storage/SaveManager';
import { WorldStore } from '../../src/storage/WorldStore';
import type { WorldData } from '../../src/workers/protocol';
import { compassName, fromRegionLocal, regionAddressAt, toRegionLocal } from '../../src/world/WorldCoordinates';

describe('settings', () => {
  it('falls back to defaults for missing or damaged data', () => {
    expect(sanitizeSettings(undefined)).toEqual(DEFAULT_SETTINGS);
    expect(sanitizeSettings('nonsense')).toEqual(DEFAULT_SETTINGS);
    expect(sanitizeSettings({ quality: 'ultra', walkSpeed: 'fast', worldSeed: '   ' })).toEqual(
      DEFAULT_SETTINGS,
    );
  });

  it('keeps numbers inside their allowed range', () => {
    const settings = sanitizeSettings({ walkSpeed: 9999, fieldOfView: -5, timeScale: Number.NaN });
    expect(settings.walkSpeed).toBe(SETTING_RANGES.walkSpeed.max);
    expect(settings.fieldOfView).toBe(SETTING_RANGES.fieldOfView.min);
    expect(settings.timeScale).toBe(DEFAULT_SETTINGS.timeScale);
  });

  it('knows who the player is and how they are seen', () => {
    expect(sanitizeSettings({ character: 'man', view: 'first' })).toMatchObject({ character: 'man', view: 'first' });
    expect(sanitizeSettings({ character: 'dragon', view: 7 })).toEqual(DEFAULT_SETTINGS);
  });

  it('drops the unnaturally fast movement saved before people had a visible body', () => {
    const old = new Configuration({ walkSpeed: 3.2, sprintMultiplier: 2.2, jumpHeight: 1.1, fieldOfView: 80 });
    expect(old.settings.walkSpeed).toBe(DEFAULT_SETTINGS.walkSpeed);
    expect(old.settings.jumpHeight).toBe(DEFAULT_SETTINGS.jumpHeight);
    expect(old.settings.fieldOfView).toBe(80);
    // Settings saved by this version keep whatever the player chose.
    const current = new Configuration({ ...DEFAULT_SETTINGS, walkSpeed: 3.2 });
    expect(current.settings.walkSpeed).toBe(3.2);
  });

  it('reports only what actually changed', () => {
    const configuration = new Configuration(null);
    const listener = vi.fn();
    configuration.onChange(listener);
    configuration.update({ walkSpeed: DEFAULT_SETTINGS.walkSpeed });
    expect(listener).not.toHaveBeenCalled();
    configuration.update({ walkSpeed: 5, headBob: DEFAULT_SETTINGS.headBob });
    expect([...listener.mock.calls[0][1]]).toEqual(['walkSpeed']);
  });

  it('survives a save and reload', async () => {
    const backend = new MemoryBackend();
    const onError = vi.fn();
    const first = new Configuration(null);
    const saves = new SaveManager(backend, onError);
    first.onChange((settings) => saves.scheduleSettingsSave(settings, 0));
    first.update({ quality: 'balanced', worldSeed: 'Highlands', observerSpeed: 120 });
    await saves.flush();

    const reloaded = new Configuration(await new SaveManager(backend, onError).loadSettings());
    expect(reloaded.settings).toEqual(first.settings);
    expect(onError).not.toHaveBeenCalled();
  });

  it('reports a failed save instead of hiding it', async () => {
    const onError = vi.fn();
    const saves = new SaveManager(
      { get: async () => undefined, set: async () => Promise.reject(new Error('disk full')) },
      onError,
    );
    saves.scheduleSettingsSave({ a: 1 });
    await saves.flush();
    expect(onError).toHaveBeenCalledOnce();
  });
});

describe('the kept world', () => {
  const world = (seed: string): WorldData => ({ seed, heights: new Float32Array([1, 2, 3]) }) as unknown as WorldData;

  it('comes back only for the same seed and the same code', async () => {
    const storage = new MemoryBackend();
    const store = new WorldStore(storage, 'v1');
    expect(await store.load('A')).toBeNull();
    await store.save(world('A'));
    expect((await store.load('A'))?.heights).toEqual(new Float32Array([1, 2, 3]));
    expect(await store.load('B')).toBeNull();
    expect(await new WorldStore(storage, 'v2').load('A')).toBeNull();
  });

  it('does not stop the game when the storage fails', async () => {
    const note = vi.spyOn(console, 'info').mockImplementation(() => {});
    const broken = { get: () => Promise.reject(new Error('no')), set: () => Promise.reject(new Error('full')) };
    const store = new WorldStore(broken, 'v1');
    await store.save(world('A'));
    expect(await store.load('A')).toBeNull();
    expect(note).toHaveBeenCalledTimes(2);
    note.mockRestore();
  });
});

describe('automatic sharpness', () => {
  /** Pretends to be a graphics chip that needs the given time for a full-size picture. */
  const run = (adaptive: AdaptiveResolution, fullSizeMilliseconds: number, seconds: number): number => {
    let changes = 0;
    for (let time = 0; time < seconds; time += 1 / 60) {
      if (adaptive.update(1 / 60, fullSizeMilliseconds * adaptive.factor ** 2)) changes += 1;
    }
    return changes;
  };

  it('leaves a fast computer alone', () => {
    const adaptive = new AdaptiveResolution();
    expect(run(adaptive, 8, 30)).toBe(0);
    expect(adaptive.factor).toBe(1);
  });

  it('lowers the resolution until the frame rate recovers, then stays put', () => {
    const adaptive = new AdaptiveResolution();
    run(adaptive, 24, 20);
    expect(24 * adaptive.factor ** 2).toBeLessThan(16.7);
    expect(adaptive.factor).toBeGreaterThan(AdaptiveResolution.MINIMUM);
    expect(run(adaptive, 24, 60)).toBe(0);
  });

  it('never goes below its minimum, and sharpens again once the chip cools', () => {
    const adaptive = new AdaptiveResolution();
    run(adaptive, 200, 10);
    expect(adaptive.factor).toBe(AdaptiveResolution.MINIMUM);
    run(adaptive, 9, 60);
    expect(adaptive.factor).toBe(1);
  });

  it('allows twice the graphics work at 30 pictures per second', () => {
    const adaptive = new AdaptiveResolution();
    adaptive.budget = 1000 / 30;
    expect(run(adaptive, 27, 30)).toBe(0);
    run(adaptive, 45, 20);
    expect(adaptive.factor).toBeLessThan(1);
    expect(45 * adaptive.factor ** 2).toBeLessThan(33.4);
  });

  it('recovers even though a lightly loaded chip slows itself down', () => {
    const adaptive = new AdaptiveResolution();
    run(adaptive, 60, 5);
    expect(adaptive.factor).toBeLessThan(1);
    for (let time = 0; time < 60; time += 1 / 60) adaptive.update(1 / 60, 13);
    expect(adaptive.factor).toBe(1);
  });

  it('does nothing when the browser cannot measure the graphics chip', () => {
    const adaptive = new AdaptiveResolution();
    for (let i = 0; i < 1000; i += 1) expect(adaptive.update(1 / 60, null)).toBe(false);
  });
});

describe('EventBus', () => {
  it('delivers events until unsubscribed', () => {
    const bus = new EventBus<{ ping: number }>();
    const listener = vi.fn();
    const stop = bus.on('ping', listener);
    bus.emit('ping', 1);
    stop();
    bus.emit('ping', 2);
    expect(listener).toHaveBeenCalledOnce();
    expect(listener).toHaveBeenCalledWith(1);
  });
});

describe('world coordinates', () => {
  it('finds the region and cell for a position', () => {
    expect(regionAddressAt(0, 0)).toEqual({ regionX: 0, regionZ: 0, cellX: 8, cellZ: 8 });
    expect(regionAddressAt(-2048, 2047)).toEqual({ regionX: 0, regionZ: 0, cellX: 0, cellZ: 15 });
    expect(regionAddressAt(2048, -2049)).toEqual({ regionX: 1, regionZ: -1, cellX: 0, cellZ: 15 });
  });

  it('splits far positions into a region and a small local part without losing precision', () => {
    const world = 1_234_567.25;
    const { region, local } = toRegionLocal(world);
    expect(Math.abs(local)).toBeLessThanOrEqual(2048);
    expect(fromRegionLocal(region, local)).toBe(world);
    expect(Math.fround(local)).toBe(local);
  });

  it('names compass directions', () => {
    expect(compassName(0)).toBe('N');
    expect(compassName(359)).toBe('N');
    expect(compassName(95)).toBe('E');
    expect(compassName(-90)).toBe('W');
  });
});
