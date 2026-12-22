import { SeededRandom, hashText } from '../world/WorldSeed';

/*
 * The sounds of the knives, made in code like those of the grapple gear, so that no
 * recording has to be found, licensed or downloaded.
 */

/** Seconds that each sound lasts. */
export const SWISH_SECONDS = 0.3;
export const CUT_SECONDS = 0.34;
export const GLANCE_SECONDS = 0.22;

export type KnifeSound = 'swish' | 'cut' | 'glance';

/** Scales a sound so that its loudest moment is at `peak`, and lets it fade out at the end. */
function finish(samples: Float32Array<ArrayBuffer>, rate: number, peak: number): Float32Array<ArrayBuffer> {
  let loudest = 0;
  for (const value of samples) loudest = Math.max(loudest, Math.abs(value));
  const scale = peak / Math.max(1e-6, loudest);
  const tail = Math.round(0.02 * rate);
  for (let i = 0; i < samples.length; i += 1) samples[i] *= scale * Math.min(1, (samples.length - 1 - i) / tail);
  return samples;
}

/** Noise through a band-pass filter whose middle and width may change while it sounds. */
class BandPass {
  private low = 0;
  private band = 0;

  constructor(private readonly rate: number) {}

  /** A state-variable filter; `damping` 2 is wide, 0.2 narrow. */
  next(input: number, frequency: number, damping: number): number {
    const f = 2 * Math.sin((Math.PI * Math.min(frequency, this.rate / 6)) / this.rate);
    const high = input - this.low - damping * this.band;
    this.band += f * high;
    this.low += f * this.band;
    return this.band;
  }
}

/**
 * A blade through the air: a breathy whoosh that rises as the blade speeds up and falls away
 * after it has passed. Peaks at 0.7.
 */
function swishSamples(rate: number, variant: number): Float32Array<ArrayBuffer> {
  const random = new SeededRandom(hashText(`knife swish/${variant}`));
  const samples = new Float32Array(Math.round(SWISH_SECONDS * rate));
  const air = new BandPass(rate);
  const middle = 0.11 + random.range(-0.01, 0.01);
  for (let i = 0; i < samples.length; i += 1) {
    const t = i / rate;
    const fast = Math.exp(-(((t - middle) / 0.045) ** 2));
    const white = random.next() * 2 - 1;
    samples[i] = air.next(white, 700 + 2600 * fast, 0.9) * fast;
  }
  return finish(samples, rate, 0.7);
}

/**
 * A cut into a Titan's neck: a heavy, muffled thwack, like a blade into a thick hide, with a
 * short hiss after it. Nothing wet. Peaks at 0.85.
 */
function cutSamples(rate: number): Float32Array<ArrayBuffer> {
  const random = new SeededRandom(hashText('knife cut'));
  const samples = new Float32Array(Math.round(CUT_SECONDS * rate));
  const thud = new BandPass(rate);
  const steam = new BandPass(rate);
  let phase = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const t = i / rate;
    const white = random.next() * 2 - 1;
    phase += (2 * Math.PI * (95 + 70 * Math.exp(-t / 0.03))) / rate;
    const body = Math.sin(phase) * Math.exp(-t / 0.07);
    const knock = thud.next(white, 520, 1.2) * Math.exp(-t / 0.018) * 2.5;
    const hiss = steam.next(white, 4200, 1.6) * Math.min(1, t / 0.04) * Math.exp(-t / 0.12) * 0.35;
    samples[i] = body + knock + hiss;
  }
  return finish(samples, rate, 0.85);
}

/** A blade that strikes a Titan anywhere else and glances off: a dull slap with a faint ring. Peaks at 0.7. */
function glanceSamples(rate: number): Float32Array<ArrayBuffer> {
  const random = new SeededRandom(hashText('knife glance'));
  const samples = new Float32Array(Math.round(GLANCE_SECONDS * rate));
  const slap = new BandPass(rate);
  const ring = new BandPass(rate);
  for (let i = 0; i < samples.length; i += 1) {
    const t = i / rate;
    const white = random.next() * 2 - 1;
    samples[i] = slap.next(white, 900, 1.4) * Math.exp(-t / 0.012) * 3 + ring.next(white, 3100, 0.05) * Math.exp(-t / 0.06) * 0.8;
  }
  return finish(samples, rate, 0.7);
}

/** The samples of one knife sound; swishes come in a few variants. */
export function knifeSamples(kind: KnifeSound, rate: number, variant = 0): Float32Array<ArrayBuffer> {
  if (kind === 'swish') return swishSamples(rate, variant);
  return kind === 'cut' ? cutSamples(rate) : glanceSamples(rate);
}
