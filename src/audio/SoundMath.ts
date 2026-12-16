/**
 * The calculations behind the sounds, kept apart from the Web Audio nodes so that they can
 * be tested without a browser: how loud and from where water is heard, when birds sing,
 * how strong the wind is, which footsteps belong to which ground.
 */
import type { GroundKind } from '../world/GroundRules';

export function smoothstep(from: number, to: number, value: number): number {
  const t = Math.min(1, Math.max(0, (value - from) / (to - from)));
  return t * t * (3 - 2 * t);
}

/**
 * Turns a recording into a loop without a click: the last `fadeSamples` are blended into the
 * first ones with an equal-power crossfade, and the loop becomes that much shorter.
 * Equal power keeps the loudness steady when the two blended parts are unrelated noise,
 * which wind, water and birdsong are.
 */
export function makeSeamless(
  channels: readonly Float32Array[],
  fadeSamples: number,
): Float32Array<ArrayBuffer>[] {
  const length = channels[0]?.length ?? 0;
  const fade = Math.max(1, Math.min(Math.floor(fadeSamples), Math.floor(length / 2)));
  return channels.map((source) => {
    const loop = source.slice(0, length - fade);
    for (let i = 0; i < fade; i += 1) {
      const t = (i + 0.5) / fade;
      loop[i] = source[i] * Math.sin(t * Math.PI * 0.5) + source[length - fade + i] * Math.cos(t * Math.PI * 0.5);
    }
    return loop;
  });
}

/**
 * Loudness of the loud parts of a recording (root mean square of its loudest fifth,
 * measured in windows of `window` samples), so that a bird call with long pauses
 * counts as loud as one without.
 */
export function activeLoudness(channels: readonly Float32Array[], window: number): number {
  const length = channels[0]?.length ?? 0;
  const powers: number[] = [];
  for (let start = 0; start < length; start += window) {
    const end = Math.min(length, start + window);
    let sum = 0;
    for (const channel of channels) {
      for (let i = start; i < end; i += 1) sum += channel[i] * channel[i];
    }
    powers.push(sum / ((end - start) * channels.length));
  }
  if (powers.length === 0) return 0;
  powers.sort((a, b) => b - a);
  const loudest = powers.slice(0, Math.max(1, Math.ceil(powers.length / 5)));
  return Math.sqrt(loudest.reduce((total, power) => total + power, 0) / loudest.length);
}

export function peakOf(channels: readonly Float32Array[]): number {
  let peak = 0;
  for (const channel of channels) {
    for (let i = 0; i < channel.length; i += 1) peak = Math.max(peak, Math.abs(channel[i]));
  }
  return peak;
}

/**
 * The factor that brings a recording to the wanted loudness without letting its loudest
 * moment go above `ceiling` (1 = the most a sound card can play).
 */
export function levelFactor(loudness: number, peak: number, wanted: number, ceiling = 0.9): number {
  if (loudness <= 0 || peak <= 0) return 1;
  return Math.min(wanted / loudness, ceiling / peak);
}

/** One point of a river, stream or shore that makes a sound. */
export interface SoundPoint {
  x: number;
  y: number;
  z: number;
  /** How much sound this stretch makes, per metre. 1 is a calm river bank. */
  strength: number;
  /** Metres of water or shore that this point stands for. */
  length: number;
  /** Sound comes from the water's edge, this far from the point. */
  radius: number;
}

/** How a spread-out source such as a river is heard from one place. */
export interface HeardSource {
  /** 1 = standing right beside a calm stretch. */
  loudness: number;
  /** Direction the sound comes from, as an average: shorter than 1 when it surrounds you. */
  direction: { x: number; y: number; z: number };
  /** Distance to the nearest part, in metres. */
  nearest: number;
}

/** Closer than this, a stretch of water sounds no louder. */
const CLOSEST = 2;

/**
 * Adds up the sound of every point of a river, stream or shore as it reaches the listener.
 * Each point spreads its sound over a sphere, so a long straight river gets quieter with
 * distance the way a real one does: half as loud (in power) at twice the distance.
 * Beyond `reach` the points are ignored, and they fade out before that.
 */
export function hearSpread(
  points: readonly SoundPoint[],
  x: number,
  y: number,
  z: number,
  reach: number,
): HeardSource {
  let power = 0;
  let dx = 0;
  let dy = 0;
  let dz = 0;
  let nearest = Infinity;
  const fadeFrom = reach * 0.6;
  for (const point of points) {
    const ax = point.x - x;
    const az = point.z - z;
    if (Math.abs(ax) > reach || Math.abs(az) > reach) continue;
    const ay = point.y - y;
    const centre = Math.hypot(ax, ay, az);
    const distance = Math.max(CLOSEST, centre - point.radius);
    if (distance > reach) continue;
    nearest = Math.min(nearest, distance);
    const fade = distance > fadeFrom ? 1 - smoothstep(fadeFrom, reach, distance) : 1;
    const share = (point.strength * point.length * fade) / (distance * distance);
    power += share;
    if (centre > 0.01) {
      dx += (ax / centre) * share;
      dy += (ay / centre) * share;
      dz += (az / centre) * share;
    }
  }
  if (power <= 0) return { loudness: 0, direction: { x: 0, y: 0, z: 0 }, nearest };
  // Standing CLOSEST metres from a long, even stretch of strength 1 gives power π / CLOSEST.
  const loudness = Math.sqrt(power / (Math.PI / CLOSEST));
  return { loudness, direction: { x: dx / power, y: dy / power, z: dz / power }, nearest };
}

/** Far-away sound loses its high notes in the air: the cut-off of a gentle low-pass, in Hz. */
export function airCutoff(distance: number): number {
  return 700 + 15_000 * Math.exp(-distance / 120);
}

/** The light and time of day that decide which animals are heard. */
export interface Daylight {
  /** Height of the sun: 1 straight above, 0 on the horizon, negative below it. */
  sunHeight: number;
  /** Hour of the day, 0 to 24. */
  hour: number;
  /** 0 in daylight, 1 in deep night. */
  night: number;
}

/** How busy the animals are, each from 0 to 1. */
export interface AnimalActivity {
  /** The great chorus of birds around sunrise. */
  dawnChorus: number;
  /** Single birds singing during the day. */
  dayBirds: number;
  /** Crickets in the grass, from dusk until late in the night. */
  crickets: number;
  /** Owls and nightjars. */
  nightBirds: number;
}

export function animalActivity({ sunHeight, hour, night }: Daylight): AnimalActivity {
  const morning = hour > 2 && hour < 12;
  // The chorus starts in the last of the night and is over once the sun stands high.
  const dawnChorus = morning ? smoothstep(-0.14, -0.02, sunHeight) * (1 - smoothstep(0.1, 0.32, sunHeight)) : 0;
  const daylight = smoothstep(-0.04, 0.12, sunHeight);
  // Birds sing most in the morning, rest in the heat of the day and sing again before dusk.
  const midday = smoothstep(0.55, 0.85, sunHeight);
  const dayBirds = daylight * (morning ? 1 : 0.7) * (1 - 0.55 * midday);
  const crickets = smoothstep(0.15, 0.6, night) * (hour > 3 && hour < 12 ? 1 - smoothstep(2.5, 4.5, hour) : 1);
  const nightBirds = smoothstep(0.5, 0.95, night);
  return { dawnChorus, dayBirds, crickets, nightBirds };
}

/** Where the listener is, as far as wind is concerned. */
export interface WindPlace {
  /** Height of the ground above the valley floor, in metres. */
  groundAboveValley: number;
  /** Height of the listener above the ground, in metres. */
  clearance: number;
  /** 0 = open land, 1 = under dense trees. */
  canopy: number;
  /** 0 = open land, 1 = deep inside the town's streets. */
  town: number;
}

/** Wind as heard: `breeze` in open land and `whistle` high up, both 0 to about 1. */
export function windStrength(place: WindPlace, gust: number): { breeze: number; whistle: number; leaves: number } {
  const height = smoothstep(0, 900, place.groundAboveValley) + 0.8 * smoothstep(10, 250, place.clearance);
  const shelter = 1 - 0.55 * place.canopy - 0.45 * place.town;
  const breeze = (0.28 + 0.55 * Math.min(1, height)) * shelter * (0.55 + 0.45 * gust);
  const whistle = smoothstep(0.45, 1.3, height) * gust;
  const leaves = place.canopy * (1 - smoothstep(4, 30, place.clearance)) * (0.45 + 0.55 * gust);
  return { breeze, whistle, leaves };
}

/** A slowly changing number from 0 to 1, the strength of the gusts at a moment. */
export function gustAt(seconds: number): number {
  const a = Math.sin(seconds * 0.21 + 1.3);
  const b = Math.sin(seconds * 0.067 + 4.1);
  const c = Math.sin(seconds * 0.53 + 0.4);
  return Math.min(1, Math.max(0, 0.5 + 0.28 * a + 0.22 * b + 0.12 * c));
}

export type StepSound = 'grass' | 'stone' | 'dirt' | 'snow' | 'gravel';

/** Which footsteps belong to a kind of ground. Floors, walls and bridges are stone. */
export function stepSoundFor(kind: GroundKind, onBuilding: boolean): StepSound | null {
  if (onBuilding) return 'stone';
  switch (kind) {
    case 'Meadow':
    case 'Mossy hillside':
      return 'grass';
    case 'Bare rock':
    case 'Cobbled street':
      return 'stone';
    case 'Dirt road':
    case 'Forest floor':
      return 'dirt';
    case 'Snow':
      return 'snow';
    case 'Loose stones':
      return 'gravel';
    case 'Under water':
      return null;
  }
}

/** How loud a footstep is: soft when walking, firm when running. */
export function stepLoudness(speed: number): number {
  return 0.35 + 0.5 * smoothstep(0.8, 5, speed);
}

/** Picks a number from 0 to `count` - 1 that differs from `last`, with `random` from 0 to 1. */
export function pickOther(count: number, last: number, random: number): number {
  if (count <= 1) return 0;
  const choice = Math.floor(random * (count - 1));
  return choice >= last && last >= 0 ? choice + 1 : choice;
}
