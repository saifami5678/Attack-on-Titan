import type { SeededRandom } from './WorldSeed';

/** Eight evenly spread directions. Written as constants so every computer gets identical values. */
const DIAGONAL = 0.7071067811865476;
const GRADIENT_X = new Float64Array([1, DIAGONAL, 0, -DIAGONAL, -1, -DIAGONAL, 0, DIAGONAL]);
const GRADIENT_Y = new Float64Array([0, DIAGONAL, 1, DIAGONAL, 0, -DIAGONAL, -1, -DIAGONAL]);

/**
 * Smooth 2D random noise (Perlin noise), the raw ingredient of natural-looking land.
 * Uses only basic arithmetic, so results are the same on every machine.
 */
export class GradientNoise {
  private readonly table = new Uint8Array(512);

  constructor(random: SeededRandom) {
    const order = new Uint8Array(256);
    for (let i = 0; i < 256; i += 1) order[i] = i;
    for (let i = 255; i > 0; i -= 1) {
      const j = random.integer(i + 1);
      const swap = order[i];
      order[i] = order[j];
      order[j] = swap;
    }
    for (let i = 0; i < 512; i += 1) this.table[i] = order[i & 255];
  }

  /** Roughly -1 to 1. */
  sample(x: number, y: number): number {
    const table = this.table;
    const floorX = Math.floor(x);
    const floorY = Math.floor(y);
    const fx = x - floorX;
    const fy = y - floorY;
    const cellX = floorX & 255;
    const cellY = floorY & 255;

    const row0 = table[cellX] + cellY;
    const row1 = table[cellX + 1] + cellY;
    const g00 = table[row0] & 7;
    const g10 = table[row1] & 7;
    const g01 = table[row0 + 1] & 7;
    const g11 = table[row1 + 1] & 7;

    const n00 = GRADIENT_X[g00] * fx + GRADIENT_Y[g00] * fy;
    const n10 = GRADIENT_X[g10] * (fx - 1) + GRADIENT_Y[g10] * fy;
    const n01 = GRADIENT_X[g01] * fx + GRADIENT_Y[g01] * (fy - 1);
    const n11 = GRADIENT_X[g11] * (fx - 1) + GRADIENT_Y[g11] * (fy - 1);

    const u = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
    const v = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
    const bottom = n00 + (n10 - n00) * u;
    const top = n01 + (n11 - n01) * u;
    return (bottom + (top - bottom) * v) * 1.5;
  }

  /** Several layers of noise, each finer and fainter than the last. Roughly -1 to 1. */
  fractal(x: number, y: number, layers: number, gain = 0.5): number {
    let sum = 0;
    let amplitude = 1;
    let total = 0;
    for (let i = 0; i < layers; i += 1) {
      sum += this.sample(x, y) * amplitude;
      total += amplitude;
      amplitude *= gain;
      // Rotating between layers hides the noise's underlying square grid.
      const nextX = (x * 0.8 - y * 0.6) * 2.03 + 17.3;
      y = (x * 0.6 + y * 0.8) * 2.03 - 9.1;
      x = nextX;
    }
    return sum / total;
  }

  /**
   * Noise folded at zero so it forms sharp connected ridgelines, like mountain crests.
   * Fine detail is concentrated on the ridges, leaving valleys smoother. 0 to 1.
   */
  ridged(x: number, y: number, layers: number, gain = 0.5): number {
    let sum = 0;
    let amplitude = 0.5;
    let total = 0;
    let weight = 1;
    for (let i = 0; i < layers; i += 1) {
      const folded = 1 - Math.min(1, Math.abs(this.sample(x, y)));
      const crest = folded * folded * weight;
      sum += crest * amplitude;
      total += amplitude;
      weight = Math.min(1, crest * 1.8);
      amplitude *= gain;
      const nextX = (x * 0.8 - y * 0.6) * 2.07 + 31.7;
      y = (x * 0.6 + y * 0.8) * 2.07 + 11.9;
      x = nextX;
    }
    return sum / total;
  }
}

export function smoothstep(edge0: number, edge1: number, value: number): number {
  const t = Math.min(1, Math.max(0, (value - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/**
 * Turns a smooth rise into steps one unit high: steep in the middle of each step and nearly
 * flat at its ends, like layered rock or the terraces beside a river.
 */
export function terrace(value: number): number {
  const whole = Math.floor(value);
  const part = value - whole;
  const lower = part * part * part;
  const upper = (1 - part) * (1 - part) * (1 - part);
  return whole + lower / (lower + upper);
}

export function mix(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}
