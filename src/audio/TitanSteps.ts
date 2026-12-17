import { SeededRandom, hashText } from '../world/WorldSeed';

/** Seconds that one footfall of a Titan lasts, rumble included. */
export const THUD_SECONDS = 1.6;

/**
 * One heavy footfall, made in code: a short knock where the foot meets the ground, a deep
 * tone that sinks as the ground gives, and a rumble that dies away. Each variant is a
 * little different. Peaks at 0.9.
 */
export function titanStepSamples(rate: number, variant: number): Float32Array<ArrayBuffer> {
  const random = new SeededRandom(hashText(`titan step/${variant}`));
  const length = Math.round(THUD_SECONDS * rate);
  const samples = new Float32Array(length);
  const high = 58 + random.range(-6, 6);
  const low = 31 + random.range(-3, 3);
  let phase = 0;
  const knock = [0, 0];
  const rumble = [0, 0];
  // Low-pass filters of two stages each: the knock keeps sounds below about 220 Hz, the rumble below 45 Hz.
  const knockShare = 1 - Math.exp((-2 * Math.PI * 220) / rate);
  const rumbleShare = 1 - Math.exp((-2 * Math.PI * 45) / rate);
  for (let i = 0; i < length; i += 1) {
    const t = i / rate;
    const frequency = low + (high - low) * Math.exp(-t / 0.18);
    phase += (2 * Math.PI * frequency) / rate;
    const attack = Math.min(1, t / 0.008);
    const tone = Math.sin(phase) * attack * Math.exp(-t / 0.3);
    // Noise through a gentle low-pass: the knock is brief, the rumble long and darker.
    const white = random.next() * 2 - 1;
    knock[0] += (white - knock[0]) * knockShare;
    knock[1] += (knock[0] - knock[1]) * knockShare;
    rumble[0] += (white - rumble[0]) * rumbleShare;
    rumble[1] += (rumble[0] - rumble[1]) * rumbleShare;
    samples[i] = tone + 9 * knock[1] * attack * Math.exp(-t / 0.05) + 16 * rumble[1] * Math.exp(-t / 0.55);
  }
  let peak = 0;
  for (const value of samples) peak = Math.max(peak, Math.abs(value));
  const scale = 0.9 / Math.max(1e-6, peak);
  // The last few milliseconds fade to nothing, so the end makes no click.
  const tail = Math.round(0.02 * rate);
  for (let i = 0; i < length; i += 1) samples[i] *= scale * Math.min(1, (length - 1 - i) / tail);
  return samples;
}
