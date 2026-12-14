import { SeededRandom } from './WorldSeed';

/**
 * A repeating picture of random patterns. Shaders use it for colour variation in
 * the ground, gusts of wind and the shapes of clouds. It does not depend on the
 * world seed, because it is only a paintbrush, not part of the land itself.
 *
 * Red: broad soft patches. Green: puffy billows. Blue: medium patches. Alpha: fine grain.
 */
export const NOISE_TEXTURE_SIZE = 512;

/** Smooth noise that joins up with itself after `period` squares. */
function createTileable(seed: number): (x: number, y: number, period: number) => number {
  const random = new SeededRandom(seed);
  const angles = new Float32Array(4096);
  for (let i = 0; i < angles.length; i += 1) angles[i] = random.next() * Math.PI * 2;
  const cos = angles.map(Math.cos);
  const sin = angles.map(Math.sin);
  const pick = (x: number, y: number): number => (Math.imul(x, 73) + Math.imul(y, 1031)) & 4095;

  return (x, y, period) => {
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const fx = x - x0;
    const fy = y - y0;
    const left = x0 % period;
    const right = (x0 + 1) % period;
    const top = y0 % period;
    const bottom = (y0 + 1) % period;
    const a = pick(left + period, top);
    const b = pick(right + period, top);
    const c = pick(left + period, bottom);
    const d = pick(right + period, bottom);
    const u = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
    const v = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
    const n0 = cos[a] * fx + sin[a] * fy;
    const n1 = cos[b] * (fx - 1) + sin[b] * fy;
    const n2 = cos[c] * fx + sin[c] * (fy - 1);
    const n3 = cos[d] * (fx - 1) + sin[d] * (fy - 1);
    return (n0 + (n1 - n0) * u) * (1 - v) + (n2 + (n3 - n2) * u) * v;
  };
}

export function buildNoiseTexture(): Uint8Array<ArrayBuffer> {
  const size = NOISE_TEXTURE_SIZE;
  const output = new Uint8Array(size * size * 4);
  const channels: { seed: number; cells: number; layers: number; billowy: boolean }[] = [
    { seed: 11, cells: 4, layers: 6, billowy: false },
    { seed: 23, cells: 6, layers: 6, billowy: true },
    { seed: 37, cells: 12, layers: 5, billowy: false },
    { seed: 51, cells: 64, layers: 3, billowy: false },
  ];
  const values = new Float32Array(size * size);

  channels.forEach(({ seed, cells, layers, billowy }, channel) => {
    const noise = createTileable(seed);
    let low = Infinity;
    let high = -Infinity;
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        let sum = 0;
        let amplitude = 1;
        let period = cells;
        for (let layer = 0; layer < layers; layer += 1) {
          const value = noise((x / size) * period, (y / size) * period, period);
          sum += (billowy ? 0.5 - Math.abs(value) * 1.6 : value) * amplitude;
          amplitude *= 0.5;
          period *= 2;
        }
        values[y * size + x] = sum;
        if (sum < low) low = sum;
        if (sum > high) high = sum;
      }
    }
    for (let i = 0; i < values.length; i += 1) {
      output[i * 4 + channel] = Math.round(((values[i] - low) / (high - low)) * 255);
    }
  });
  return output;
}
