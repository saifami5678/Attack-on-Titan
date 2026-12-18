import { describe, expect, it } from 'vitest';
import {
  activeLoudness,
  animalActivity,
  hearSpread,
  levelFactor,
  makeSeamless,
  pickOther,
  stepLoudness,
  stepSoundFor,
  windStrength,
  type SoundPoint,
} from '../../src/audio/SoundMath';
import { AMBIENCE, DAY_BIRDS, FOOTSTEPS, MUSIC, NIGHT_BIRDS, SPLASHES } from '../../src/audio/SoundLibrary';
import { DEFAULT_SETTINGS, sanitizeSettings } from '../../src/core/Configuration';
import type { GroundKind } from '../../src/world/GroundRules';
import { SeededRandom } from '../../src/world/WorldSeed';
import { THUD_SECONDS, titanStepSamples } from '../../src/audio/TitanSteps';
import { BITE_SECONDS, SHOT_SECONDS, hookBiteSamples, hookShotSamples } from '../../src/audio/GearSounds';

const rms = (values: Float32Array, from = 0, to = values.length): number => {
  let sum = 0;
  for (let i = from; i < to; i += 1) sum += values[i] * values[i];
  return Math.sqrt(sum / (to - from));
};

describe('loops', () => {
  it('join their end to their start without a jump', () => {
    // A tone that does not fit its length a whole number of times would click when repeated.
    // This one ends at its highest point, having started at zero.
    const tone = Float32Array.from({ length: 4410 }, (_, i) => Math.sin(i * 0.037409));
    const [loop] = makeSeamless([tone], 441);
    expect(loop.length).toBe(4410 - 441);
    expect(Math.abs(tone[tone.length - 1] - tone[0])).toBeGreaterThan(0.5);
    // Across the joint the loop changes no more than from one sample to the next anywhere else.
    expect(Math.abs(loop[loop.length - 1] - loop[0])).toBeLessThan(0.08);
  });

  it('keep their loudness through the blended part', () => {
    const random = new SeededRandom(7);
    const noise = Float32Array.from({ length: 48_000 }, () => random.next() * 2 - 1);
    const [loop] = makeSeamless([noise], 4800);
    const whole = rms(loop);
    expect(rms(loop, 0, 4800) / whole).toBeGreaterThan(0.85);
    expect(rms(loop, 0, 4800) / whole).toBeLessThan(1.15);
  });
});

describe('evening out loudness', () => {
  it('counts the loud parts of a call with long pauses', () => {
    const call = new Float32Array(10_000);
    for (let i = 0; i < 2000; i += 1) call[i] = Math.sin(i * 0.3) * 0.5;
    expect(activeLoudness([call], 500)).toBeCloseTo(0.5 / Math.SQRT2, 1);
  });

  it('never makes a recording louder than the sound card can play', () => {
    expect(levelFactor(0.01, 0.6, 0.2)).toBeCloseTo(0.9 / 0.6);
    expect(levelFactor(0.1, 0.3, 0.2)).toBeCloseTo(2);
  });
});

describe('water heard from a distance', () => {
  const line = (distance: number): SoundPoint[] =>
    Array.from({ length: 1001 }, (_, i) => ({ x: (i - 500) * 2, y: 0, z: -distance, strength: 1, length: 2, radius: 0 }));

  it('sounds like a long river: quieter with distance, from its direction', () => {
    const near = hearSpread(line(2), 0, 0, 0, 1000);
    const far = hearSpread(line(8), 0, 0, 0, 1000);
    expect(near.loudness).toBeCloseTo(1, 1);
    // Four times as far from a long line: half as loud, not a quarter.
    expect(far.loudness / near.loudness).toBeCloseTo(0.5, 1);
    expect(near.direction.z).toBeLessThan(-0.6);
    expect(Math.abs(near.direction.x)).toBeLessThan(0.05);
  });

  it('comes from all around when standing between two arms of water', () => {
    const heard = hearSpread([...line(10), ...line(-10)], 0, 0, 0, 1000);
    expect(Math.hypot(heard.direction.x, heard.direction.z)).toBeLessThan(0.05);
  });

  it('is silent beyond its reach', () => {
    expect(hearSpread(line(400), 0, 0, 0, 300).loudness).toBe(0);
  });
});

describe('animals', () => {
  it('sing a chorus around sunrise, and are quiet in the deep night', () => {
    const dawn = animalActivity({ sunHeight: -0.03, hour: 5.4, night: 0.1 });
    const noon = animalActivity({ sunHeight: 0.85, hour: 12.5, night: 0 });
    const midnight = animalActivity({ sunHeight: -0.6, hour: 0.5, night: 1 });
    expect(dawn.dawnChorus).toBeGreaterThan(0.6);
    expect(noon.dawnChorus).toBe(0);
    expect(noon.dayBirds).toBeGreaterThan(0.2);
    expect(midnight.dayBirds).toBe(0);
    expect(midnight.dawnChorus).toBe(0);
  });

  it('chirp as crickets and call as owls at night only', () => {
    const noon = animalActivity({ sunHeight: 0.85, hour: 12.5, night: 0 });
    const midnight = animalActivity({ sunHeight: -0.6, hour: 23.5, night: 1 });
    expect(noon.crickets).toBe(0);
    expect(noon.nightBirds).toBe(0);
    expect(midnight.crickets).toBeGreaterThan(0.9);
    expect(midnight.nightBirds).toBeGreaterThan(0.9);
  });

  it('do not sing the dawn chorus in the evening', () => {
    expect(animalActivity({ sunHeight: -0.03, hour: 19.2, night: 0.1 }).dawnChorus).toBe(0);
  });
});

describe('wind', () => {
  const open = { groundAboveValley: 50, clearance: 1.7, canopy: 0, town: 0 };

  it('blows harder high in the mountains and whistles there', () => {
    const valley = windStrength(open, 0.6);
    const summit = windStrength({ ...open, groundAboveValley: 1300 }, 0.6);
    expect(summit.breeze).toBeGreaterThan(valley.breeze * 1.8);
    expect(valley.whistle).toBe(0);
    expect(summit.whistle).toBeGreaterThan(0.2);
  });

  it('is softer under trees and in the streets, where the leaves rustle instead', () => {
    const forest = windStrength({ ...open, canopy: 1 }, 0.6);
    const streets = windStrength({ ...open, town: 1 }, 0.6);
    const meadow = windStrength(open, 0.6);
    expect(forest.breeze).toBeLessThan(meadow.breeze * 0.6);
    expect(streets.breeze).toBeLessThan(meadow.breeze * 0.7);
    expect(forest.leaves).toBeGreaterThan(0.5);
    expect(meadow.leaves).toBe(0);
  });
});

describe('footsteps', () => {
  it('have a sound for every kind of ground except water', () => {
    const kinds: GroundKind[] = ['Meadow', 'Mossy hillside', 'Loose stones', 'Bare rock', 'Snow', 'Cobbled street', 'Dirt road', 'Forest floor'];
    for (const kind of kinds) expect(stepSoundFor(kind, false)).not.toBeNull();
    expect(stepSoundFor('Under water', false)).toBeNull();
    expect(stepSoundFor('Meadow', true)).toBe('stone');
    expect(stepSoundFor('Cobbled street', false)).toBe('stone');
    expect(stepSoundFor('Snow', false)).toBe('snow');
  });

  it('are firmer when running than when walking', () => {
    expect(stepLoudness(5)).toBeGreaterThan(stepLoudness(1.5) * 1.5);
  });

  it('never repeat the same recording twice in a row', () => {
    const random = new SeededRandom(3);
    let last = -1;
    const seen = new Set<number>();
    for (let i = 0; i < 200; i += 1) {
      const next = pickOther(6, last, random.next());
      expect(next).not.toBe(last);
      expect(next).toBeGreaterThanOrEqual(0);
      expect(next).toBeLessThan(6);
      seen.add(next);
      last = next;
    }
    expect(seen.size).toBe(6);
  });
});

describe('sound files', () => {
  it('are all in the project, each folder with a list of where they come from', () => {
    // The paths of every file in the audio folder, as found by Vite (nothing is loaded).
    const present = new Set(
      Object.keys(import.meta.glob('../../public/assets/audio/**/*.{mp3,ogg,flac,md}', { query: '?url' })).map((path) =>
        path.replace('../../public/assets/audio/', ''),
      ),
    );
    const files = [
      ...Object.values(AMBIENCE).map((recording) => recording.file),
      ...DAY_BIRDS.map((recording) => recording.file),
      ...Object.values(NIGHT_BIRDS).map((recording) => recording.file),
      ...Object.values(FOOTSTEPS).flat(),
      ...SPLASHES,
      ...MUSIC.map((piece) => piece.file),
    ];
    for (const file of files) expect(present.has(file), file).toBe(true);
    for (const folder of new Set(files.map((file) => file.split('/')[0]))) {
      expect(present.has(`${folder}/SOURCES.md`), folder).toBe(true);
    }
  });
});

describe('sound settings', () => {
  it('start with sound and music on, and keep volumes between silent and full', () => {
    expect(DEFAULT_SETTINGS.musicOn).toBe(true);
    expect(DEFAULT_SETTINGS.soundVolume).toBeGreaterThan(0);
    const settings = sanitizeSettings({ soundVolume: 3, musicVolume: -1, musicOn: 'yes' });
    expect(settings.soundVolume).toBe(1);
    expect(settings.musicVolume).toBe(0);
    expect(settings.musicOn).toBe(DEFAULT_SETTINGS.musicOn);
  });
});

describe('the footfalls of Titans', () => {
  it('are deep thuds that start at once, peak at 0.9 and end in silence', () => {
    const rate = 48_000;
    const samples = titanStepSamples(rate, 0);
    expect(samples.length).toBe(Math.round(THUD_SECONDS * rate));
    let peak = 0;
    let at = 0;
    samples.forEach((value, i) => {
      expect(Number.isFinite(value)).toBe(true);
      if (Math.abs(value) > peak) [peak, at] = [Math.abs(value), i];
    });
    expect(peak).toBeCloseTo(0.9, 5);
    expect(at / rate).toBeLessThan(0.1);
    expect(Math.abs(samples[samples.length - 1])).toBeLessThan(1e-6);
    // Deep: neighbouring samples hardly differ.
    let power = 0;
    let change = 0;
    for (let i = 1; i < samples.length; i += 1) {
      power += samples[i] * samples[i];
      change += (samples[i] - samples[i - 1]) ** 2;
    }
    const frequency = (Math.sqrt(change / power) * rate) / (2 * Math.PI);
    console.info(`A Titan's footfall: most of its sound lies around ${frequency.toFixed(0)} Hz`);
    expect(frequency).toBeLessThan(250);
    // Every variant is a little different, and the same each time.
    expect(titanStepSamples(rate, 1)[2000]).not.toBe(samples[2000]);
    expect(titanStepSamples(rate, 0)[2000]).toBe(samples[2000]);
  });
});

/** Typical frequency of a sound, from how much neighbouring samples differ. */
function typicalFrequency(samples: Float32Array, rate: number): number {
  let power = 0;
  let change = 0;
  for (let i = 1; i < samples.length; i += 1) {
    power += samples[i] * samples[i];
    change += (samples[i] - samples[i - 1]) ** 2;
  }
  return (Math.sqrt(change / power) * rate) / (2 * Math.PI);
}

describe('the sounds of the grapple gear', () => {
  it('are made in code, peak at 0.8, end in silence and are the same each time', () => {
    const rate = 48_000;
    const sounds = [
      { name: 'shot', samples: hookShotSamples(rate, 0), seconds: SHOT_SECONDS },
      { name: 'bite', samples: hookBiteSamples(rate, true), seconds: BITE_SECONDS },
      { name: 'slip', samples: hookBiteSamples(rate, false), seconds: BITE_SECONDS },
    ];
    for (const { samples, seconds } of sounds) {
      expect(samples.length).toBe(Math.round(seconds * rate));
      let peak = 0;
      for (const value of samples) {
        expect(Number.isFinite(value)).toBe(true);
        peak = Math.max(peak, Math.abs(value));
      }
      expect(peak).toBeCloseTo(0.8, 5);
      expect(Math.abs(samples[samples.length - 1])).toBeLessThan(1e-6);
    }
    const [shot, bite, slip] = sounds.map(({ samples }) => typicalFrequency(samples, rate));
    console.info(`Hook leaving the reel ${shot.toFixed(0)} Hz, biting in ${bite.toFixed(0)} Hz, slipping off ${slip.toFixed(0)} Hz`);
    // A hook that bites sounds dull; one that slips off rings thin and high.
    expect(slip).toBeGreaterThan(bite * 2);
    expect(shot).toBeGreaterThan(800);
    expect(hookShotSamples(rate, 1)[3000]).not.toBe(sounds[0].samples[3000]);
    expect(hookShotSamples(rate, 0)[3000]).toBe(sounds[0].samples[3000]);
  });
});
