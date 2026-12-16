/**
 * The recordings the world uses, where they are, and how they are prepared after loading:
 * loops are made seamless, and every recording is brought to an even loudness, so that the
 * levels in the rest of the code mean the same thing for every file.
 *
 * Their origins and licences are listed in the SOURCES.md files in public/assets/audio.
 */
import { activeLoudness, levelFactor, makeSeamless, peakOf } from './SoundMath';

export interface Recording {
  /** Path inside public/assets/audio. */
  file: string;
  /** Plays over and over: the end is blended into the start. */
  loop?: boolean;
  /** Only this part of the file is used, in seconds. */
  from?: number;
  to?: number;
}

const range = (count: number, name: (index: number) => string): string[] =>
  Array.from({ length: count }, (_, index) => name(index));

const two = (index: number): string => String(index + 1).padStart(2, '0');

export const AMBIENCE = {
  dawnChorus: { file: 'ambience/dawn-chorus.mp3', loop: true },
  leaves: { file: 'ambience/wind-in-trees.mp3', loop: true },
  // The recording fades in and out; the steady middle is used.
  crickets: { file: 'ambience/crickets.mp3', loop: true, from: 6, to: 25 },
  stream: { file: 'ambience/stream.mp3', loop: true, from: 0.15, to: 4.95 },
  lake: { file: 'ambience/lake-shore.mp3', loop: true, from: 0.1 },
  river: { file: 'ambience/river-bank.mp3', loop: true, from: 0.1 },
} as const satisfies Record<string, Recording>;

export type AmbienceName = keyof typeof AMBIENCE;

/** Birds of the day; the sparrow's file holds two songs with a long pause, so one is used. */
export const DAY_BIRDS: readonly Recording[] = [
  { file: 'birds/hermit-thrush.mp3' },
  { file: 'birds/robin.mp3' },
  { file: 'birds/sparrow.mp3', to: 5 },
  { file: 'birds/warbler.mp3' },
  { file: 'birds/nuthatch.mp3' },
];

export const NIGHT_BIRDS = {
  owl: { file: 'birds/owl.mp3' },
  poorwill: { file: 'birds/poorwill.mp3' },
} as const satisfies Record<string, Recording>;

export const FOOTSTEPS = {
  grass: range(6, (i) => `footsteps/grass-${i < 3 ? 'l' : 'r'}${(i % 3) + 1}.ogg`),
  stone: range(6, (i) => `footsteps/stone-${i < 3 ? 'l' : 'r'}${(i % 3) + 1}.ogg`),
  dirt: range(10, (i) => `footsteps/dirt-${i}.ogg`),
  snow: range(8, (i) => `footsteps/snow-${two(i)}.flac`),
  gravel: range(8, (i) => `footsteps/gravel-${two(i)}.flac`),
} as const;

export const SPLASHES = range(8, (i) => `water/splash-${two(i)}.ogg`);

export interface MusicPiece {
  file: string;
  title: string;
  /** Brings the pieces to the same loudness, measured on the files (about -26 dB). */
  level: number;
}

export const MUSIC: readonly MusicPiece[] = [
  { file: 'music/forget-me-not.ogg', title: 'Forget Me Not (Kistol)', level: 1 },
  { file: 'music/calm-track.ogg', title: 'Calm Track (pmiller)', level: 0.31 },
  { file: 'music/lifewave-2k.mp3', title: 'Lifewave 2k (The Cynic Project)', level: 0.8 },
  { file: 'music/contemplation.mp3', title: 'Contemplation (Joth)', level: 1.6 },
];

export function audioUrl(file: string): string {
  return new URL(`assets/audio/${file}`, document.baseURI).href;
}

/** Loops are heard as a steady background, single sounds stand out more. */
const LOOP_LOUDNESS = 0.1;
const SINGLE_LOUDNESS = 0.2;
/** Seconds over which the end of a loop is blended into its start. */
const LOOP_BLEND = 1.5;

/**
 * Loads and prepares recordings, each only once. Everything is mixed down to one channel:
 * the sounds are placed in the world by the code, and this halves the memory they need.
 */
export class SoundLibrary {
  private readonly loaded = new Map<string, Promise<AudioBuffer>>();
  private readonly failures: string[] = [];
  private ready = 0;

  constructor(private readonly context: BaseAudioContext) {}

  get count(): number {
    return this.ready;
  }

  /** Files that could not be loaded, with the reason. */
  get failed(): readonly string[] {
    return this.failures;
  }

  load(recording: Recording): Promise<AudioBuffer> {
    const key = `${recording.file}|${recording.from ?? ''}|${recording.to ?? ''}`;
    let promise = this.loaded.get(key);
    if (!promise) {
      promise = this.fetchAndPrepare(recording);
      promise.then(
        () => {
          this.ready += 1;
        },
        (error: unknown) => {
          this.failures.push(`${recording.file}: ${error instanceof Error ? error.message : String(error)}`);
        },
      );
      this.loaded.set(key, promise);
    }
    return promise;
  }

  private async fetchAndPrepare(recording: Recording): Promise<AudioBuffer> {
    const response = await fetch(audioUrl(recording.file));
    if (!response.ok) throw new Error(`the server answered ${response.status}`);
    const decoded = await this.context.decodeAudioData(await response.arrayBuffer());
    return this.prepare(decoded, recording);
  }

  private prepare(decoded: AudioBuffer, recording: Recording): AudioBuffer {
    const rate = decoded.sampleRate;
    const start = Math.min(decoded.length - 1, Math.round((recording.from ?? 0) * rate));
    const end = Math.min(decoded.length, Math.round((recording.to ?? Infinity) * rate));
    if (end - start < rate * 0.05) throw new Error('the chosen part is too short');

    // One channel: the average of all of them.
    const mono = new Float32Array(end - start);
    for (let channel = 0; channel < decoded.numberOfChannels; channel += 1) {
      const data = decoded.getChannelData(channel);
      for (let i = start; i < end; i += 1) mono[i - start] += data[i] / decoded.numberOfChannels;
    }
    let [samples] = recording.loop ? makeSeamless([mono], LOOP_BLEND * rate) : [mono];
    const wanted = recording.loop ? LOOP_LOUDNESS : SINGLE_LOUDNESS;
    const factor = levelFactor(activeLoudness([samples], Math.round(rate * 0.05)), peakOf([samples]), wanted);
    for (let i = 0; i < samples.length; i += 1) samples[i] *= factor;
    if (!recording.loop) samples = fadeEnds(samples, rate);

    const buffer = this.context.createBuffer(1, samples.length, rate);
    buffer.copyToChannel(samples, 0);
    return buffer;
  }
}

/** A few milliseconds of fade at both ends, so that a cut-out part starts and ends without a click. */
function fadeEnds(samples: Float32Array<ArrayBuffer>, rate: number): Float32Array<ArrayBuffer> {
  const fade = Math.min(Math.floor(samples.length / 4), Math.round(rate * 0.004));
  for (let i = 0; i < fade; i += 1) {
    const t = i / fade;
    samples[i] *= t;
    samples[samples.length - 1 - i] *= t;
  }
  return samples;
}
