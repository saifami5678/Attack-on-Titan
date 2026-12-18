import { SeededRandom, hashText } from '../world/WorldSeed';

/*
 * The sounds of the grapple gear, made in code like the Titans' footsteps, so that no
 * recording has to be found, licensed or downloaded.
 */

/** Seconds that the sound of a hook leaving its reel lasts. */
export const SHOT_SECONDS = 0.42;
/** Seconds that the sound of a hook biting, or slipping off, lasts. */
export const BITE_SECONDS = 0.3;

/** Scales a sound so that its loudest moment is at `peak`, and lets it fade out at the end. */
function finish(samples: Float32Array<ArrayBuffer>, rate: number, peak: number): Float32Array<ArrayBuffer> {
  let loudest = 0;
  for (const value of samples) loudest = Math.max(loudest, Math.abs(value));
  const scale = peak / Math.max(1e-6, loudest);
  const tail = Math.round(0.02 * rate);
  for (let i = 0; i < samples.length; i += 1) samples[i] *= scale * Math.min(1, (samples.length - 1 - i) / tail);
  return samples;
}

/**
 * A two-pole resonance that rings at a frequency which may change while it rings. Noise
 * fed through it sounds like a whistle or a ring of metal.
 */
class Resonance {
  private a = 0;
  private b = 0;

  constructor(private readonly rate: number) {}

  next(input: number, frequency: number, sharpness: number): number {
    const radius = Math.exp((-Math.PI * frequency) / (sharpness * this.rate));
    const angle = (2 * Math.PI * frequency) / this.rate;
    const out = input * (1 - radius) + 2 * radius * Math.cos(angle) * this.a - radius * radius * this.b;
    this.b = this.a;
    this.a = out;
    return out;
  }
}

/**
 * A hook leaving its reel: a quick run of clicks from the reel's catch, and the hiss of the
 * wire paying out, which sinks as the hook flies further away. Peaks at 0.8.
 */
export function hookShotSamples(rate: number, variant: number): Float32Array<ArrayBuffer> {
  const random = new SeededRandom(hashText(`gear shot/${variant}`));
  const samples = new Float32Array(Math.round(SHOT_SECONDS * rate));
  const whistle = new Resonance(rate);
  const start = 3400 + random.range(-250, 250);
  const end = 1300 + random.range(-120, 120);
  let clickPhase = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const t = i / rate;
    const white = random.next() * 2 - 1;
    const pitch = end + (start - end) * Math.exp(-t / 0.12);
    const hiss = whistle.next(white, pitch, 9) * Math.min(1, t / 0.006) * Math.exp(-t / 0.13);
    // The catch clicks quickly at first and slower as the reel spins down.
    clickPhase += (90 * Math.exp(-t / 0.15) + 25) / rate;
    const click = clickPhase % 1 < 0.04 ? white * Math.exp(-t / 0.2) : 0;
    samples[i] = hiss * 3 + click * 0.5;
  }
  return finish(samples, rate, 0.8);
}

/**
 * A hook arriving. One that bites into wood or stone makes a short, dull knock; one that
 * glances off a Titan's smooth skin or finds nothing makes a thin metallic ring. Peaks at 0.8.
 */
export function hookBiteSamples(rate: number, grips: boolean): Float32Array<ArrayBuffer> {
  const random = new SeededRandom(hashText(`gear bite/${grips ? 'grips' : 'slips'}`));
  const samples = new Float32Array(Math.round(BITE_SECONDS * rate));
  const ring = new Resonance(rate);
  let phase = 0;
  const dull = [0, 0];
  const dullShare = 1 - Math.exp((-2 * Math.PI * 1400) / rate);
  for (let i = 0; i < samples.length; i += 1) {
    const t = i / rate;
    const white = random.next() * 2 - 1;
    if (grips) {
      phase += (2 * Math.PI * (150 + 90 * Math.exp(-t / 0.02))) / rate;
      dull[0] += (white - dull[0]) * dullShare;
      dull[1] += (dull[0] - dull[1]) * dullShare;
      samples[i] = Math.sin(phase) * Math.exp(-t / 0.05) + 3 * dull[1] * Math.exp(-t / 0.012);
    } else {
      samples[i] = ring.next(white, 2300, 60) * 12 * Math.exp(-t / 0.08) + white * 0.25 * Math.exp(-t / 0.01);
    }
  }
  return finish(samples, rate, 0.8);
}
