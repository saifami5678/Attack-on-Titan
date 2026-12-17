/**
 * BC7 is a way of storing pictures that graphics chips read directly: every square of 4 x 4
 * pixels takes 16 bytes instead of 64. The files are packed by tools/pack-materials.mjs.
 *
 * Two of the format's eight ways ("modes") to store a square are used:
 *  - mode 6 draws all four channels along one line between two colours, in 16 steps;
 *  - mode 5 has separate lines, of 4 steps each, for three channels and for the fourth,
 *    for squares where one channel goes its own way.
 *
 * This file also unpacks them again, for the rare computer that cannot read BC7 by itself.
 */
const STEPS_16 = [0, 4, 9, 13, 17, 21, 26, 30, 34, 38, 43, 47, 51, 55, 60, 64];
const STEPS_4 = [0, 21, 43, 64];

const between = (a: number, b: number, weight: number): number => ((64 - weight) * a + weight * b + 32) >> 6;

/** Bytes needed for one picture of this many pixels per side. */
export function packedSize(size: number): number {
  const squares = Math.max(1, Math.ceil(size / 4));
  return squares * squares * 16;
}

/** Writes or reads numbers of any number of bits, lowest bit first. */
class Bits {
  private at = 0;
  private readonly bytes: Uint8Array;
  private readonly start: number;

  // Written out in full, so that Node.js can run this file directly for the packing tool.
  constructor(bytes: Uint8Array, start: number) {
    this.bytes = bytes;
    this.start = start;
  }

  write(value: number, count: number): void {
    for (let i = 0; i < count; i += 1, this.at += 1) {
      if ((value >> i) & 1) this.bytes[this.start + (this.at >> 3)] |= 1 << (this.at & 7);
    }
  }

  read(count: number): number {
    let value = 0;
    for (let i = 0; i < count; i += 1, this.at += 1) {
      value |= ((this.bytes[this.start + (this.at >> 3)] >> (this.at & 7)) & 1) << i;
    }
    return value;
  }
}

/** Unpacks one square into 16 RGBA pixels. */
export function unpackSquare(bytes: Uint8Array, start: number, out: Uint8Array): void {
  if (bytes[start] & 0x40 && !(bytes[start] & 0x3f)) {
    const bits = new Bits(bytes, start);
    bits.read(7);
    const ends = Array.from({ length: 8 }, () => bits.read(7));
    const low = bits.read(1);
    const high = bits.read(1);
    for (let i = 0; i < 16; i += 1) {
      const weight = STEPS_16[bits.read(i === 0 ? 3 : 4)];
      for (let c = 0; c < 4; c += 1) {
        out[i * 4 + c] = between((ends[c * 2] << 1) | low, (ends[c * 2 + 1] << 1) | high, weight);
      }
    }
    return;
  }
  if (!(bytes[start] & 0x20) || bytes[start] & 0x1f) throw new Error('This picture was packed in an unknown way');
  const bits = new Bits(bytes, start);
  bits.read(6);
  const turned = bits.read(2);
  const ends = Array.from({ length: 6 }, () => {
    const value = bits.read(7);
    return (value << 1) | (value >> 6);
  });
  const single = [bits.read(8), bits.read(8)];
  for (let i = 0; i < 16; i += 1) {
    const weight = STEPS_4[bits.read(i === 0 ? 1 : 2)];
    for (let c = 0; c < 3; c += 1) out[i * 4 + c] = between(ends[c * 2], ends[c * 2 + 1], weight);
  }
  for (let i = 0; i < 16; i += 1) {
    out[i * 4 + 3] = between(single[0], single[1], STEPS_4[bits.read(i === 0 ? 1 : 2)]);
    if (turned > 0) {
      const own = out[i * 4 + 3];
      out[i * 4 + 3] = out[i * 4 + turned - 1];
      out[i * 4 + turned - 1] = own;
    }
  }
}

/** Unpacks a whole square picture into RGBA pixels. */
export function unpack(bytes: Uint8Array, size: number): Uint8Array<ArrayBuffer> {
  const pixels = new Uint8Array(size * size * 4);
  const square = new Uint8Array(64);
  const across = Math.max(1, Math.ceil(size / 4));
  for (let row = 0; row < across; row += 1) {
    for (let column = 0; column < across; column += 1) {
      unpackSquare(bytes, (row * across + column) * 16, square);
      for (let y = 0; y < 4 && row * 4 + y < size; y += 1) {
        for (let x = 0; x < 4 && column * 4 + x < size; x += 1) {
          const to = ((row * 4 + y) * size + column * 4 + x) * 4;
          for (let c = 0; c < 4; c += 1) pixels[to + c] = square[(y * 4 + x) * 4 + c];
        }
      }
    }
  }
  return pixels;
}

/** The best straight line through the 16 pixels, as two end points. Uses the channels listed in `use`. */
function fitLine(pixels: Float64Array, use: readonly number[], ends: Float64Array): void {
  const mean = [0, 0, 0, 0];
  for (const c of use) {
    for (let i = 0; i < 16; i += 1) mean[c] += pixels[i * 4 + c];
    mean[c] /= 16;
  }
  const spread = new Float64Array(16);
  for (let i = 0; i < 16; i += 1) {
    for (const a of use) for (const b of use) spread[a * 4 + b] += (pixels[i * 4 + a] - mean[a]) * (pixels[i * 4 + b] - mean[b]);
  }
  // Repeated multiplication turns any direction towards the one in which the pixels differ most.
  let axis = [0, 0, 0, 0];
  for (const c of use) axis[c] = spread[c * 4 + c] + 1e-3 * (c + 1);
  for (let round = 0; round < 6; round += 1) {
    const next = [0, 0, 0, 0];
    for (const a of use) for (const b of use) next[a] += spread[a * 4 + b] * axis[b];
    const length = Math.hypot(...next);
    if (length < 1e-9) break;
    axis = next.map((value) => value / length);
  }
  const size = Math.hypot(...axis) || 1;
  let low = Infinity;
  let high = -Infinity;
  for (let i = 0; i < 16; i += 1) {
    let along = 0;
    for (const c of use) along += ((pixels[i * 4 + c] - mean[c]) * axis[c]) / size;
    low = Math.min(low, along);
    high = Math.max(high, along);
  }
  for (const c of use) {
    ends[c * 2] = mean[c] + (axis[c] / size) * low;
    ends[c * 2 + 1] = mean[c] + (axis[c] / size) * high;
  }
}

/** Given which step each pixel takes, finds the two end points that fit best. */
function refineLine(pixels: Float64Array, use: readonly number[], steps: readonly number[], picks: Uint8Array, ends: Float64Array): void {
  let aa = 0;
  let ab = 0;
  let bb = 0;
  for (let i = 0; i < 16; i += 1) {
    const b = steps[picks[i]] / 64;
    const a = 1 - b;
    aa += a * a;
    ab += a * b;
    bb += b * b;
  }
  const scale = aa * bb - ab * ab;
  if (Math.abs(scale) < 1e-6) return;
  for (const c of use) {
    let pa = 0;
    let pb = 0;
    for (let i = 0; i < 16; i += 1) {
      const b = steps[picks[i]] / 64;
      pa += pixels[i * 4 + c] * (1 - b);
      pb += pixels[i * 4 + c] * b;
    }
    ends[c * 2] = (pa * bb - pb * ab) / scale;
    ends[c * 2 + 1] = (pb * aa - pa * ab) / scale;
  }
}

/** Chooses the nearest step for every pixel. Returns the sum of squared errors. */
function choose(pixels: Float64Array, use: readonly number[], ends: ArrayLike<number>, steps: readonly number[], picks: Uint8Array): number {
  let total = 0;
  for (let i = 0; i < 16; i += 1) {
    let best = Infinity;
    for (let s = 0; s < steps.length; s += 1) {
      let error = 0;
      for (const c of use) {
        const off = pixels[i * 4 + c] - between(ends[c * 2], ends[c * 2 + 1], steps[s]);
        error += off * off;
      }
      if (error < best) {
        best = error;
        picks[i] = s;
      }
    }
    total += best;
  }
  return total;
}

const clampTo = (value: number, high: number): number => Math.min(high, Math.max(0, Math.round(value)));
const ALL = [0, 1, 2, 3] as const;
const FIRST_THREE = [0, 1, 2] as const;
const LAST = [3] as const;

interface Packed {
  error: number;
  write: (bytes: Uint8Array, start: number) => void;
}

function packMode6(pixels: Float64Array): Packed {
  const ends = new Float64Array(8);
  const picks = new Uint8Array(16);
  fitLine(pixels, ALL, ends);
  let best: { error: number; stored: number[]; low: number; high: number; picks: Uint8Array } | null = null;
  for (let round = 0; round < 2; round += 1) {
    // Each end point shares one extra bit between its four channels.
    const extra = [0, 1].map((end) => {
      const misfit = [0, 1].map((bit) =>
        ALL.reduce<number>((sum, c) => {
          const value = ends[c * 2 + end];
          return sum + Math.abs(((clampTo((value - bit) / 2, 127) << 1) | bit) - value);
        }, 0),
      );
      return misfit[0] <= misfit[1] ? 0 : 1;
    });
    const stored = Array.from(ends, (value, i) => clampTo((value - extra[i & 1]) / 2, 127));
    const full = stored.map((value, i) => (value << 1) | extra[i & 1]);
    const error = choose(pixels, ALL, full, STEPS_16, picks);
    if (!best || error < best.error) best = { error, stored, low: extra[0], high: extra[1], picks: picks.slice() };
    refineLine(pixels, ALL, STEPS_16, picks, ends);
  }
  if (!best) throw new Error('A square could not be packed');
  const { error, stored, low, high, picks: chosen } = best;
  return {
    error,
    write: (bytes, start) => {
      // The first pixel has one bit less, so it must lie in the lower half of the line.
      const flip = chosen[0] > 7;
      const bits = new Bits(bytes, start);
      bits.write(0x40, 7);
      for (let c = 0; c < 4; c += 1) {
        bits.write(stored[c * 2 + (flip ? 1 : 0)], 7);
        bits.write(stored[c * 2 + (flip ? 0 : 1)], 7);
      }
      bits.write(flip ? high : low, 1);
      bits.write(flip ? low : high, 1);
      for (let i = 0; i < 16; i += 1) bits.write(flip ? 15 - chosen[i] : chosen[i], i === 0 ? 3 : 4);
    },
  };
}

/** @param turned which channel goes its own way: 0 = alpha, 1 = red, 2 = green, 3 = blue */
function packMode5(source: Float64Array, turned: number): Packed {
  const pixels = source.slice();
  if (turned > 0) {
    for (let i = 0; i < 16; i += 1) {
      pixels[i * 4 + 3] = source[i * 4 + turned - 1];
      pixels[i * 4 + turned - 1] = source[i * 4 + 3];
    }
  }
  const solve = (use: readonly number[], high: number, widen: (value: number) => number): { error: number; stored: number[]; picks: Uint8Array } => {
    const ends = new Float64Array(8);
    const picks = new Uint8Array(16);
    fitLine(pixels, use, ends);
    let best: { error: number; stored: number[]; picks: Uint8Array } | null = null;
    for (let round = 0; round < 3; round += 1) {
      const stored = Array.from(ends, (value) => clampTo((value * high) / 255, high));
      const error = choose(pixels, use, stored.map(widen), STEPS_4, picks);
      if (!best || error < best.error) best = { error, stored, picks: picks.slice() };
      refineLine(pixels, use, STEPS_4, picks, ends);
    }
    if (!best) throw new Error('A square could not be packed');
    return best;
  };
  const three = solve(FIRST_THREE, 127, (value) => (value << 1) | (value >> 6));
  const one = solve(LAST, 255, (value) => value);
  return {
    error: three.error + one.error,
    write: (bytes, start) => {
      const bits = new Bits(bytes, start);
      bits.write(0x20, 6);
      bits.write(turned, 2);
      const flipThree = three.picks[0] > 1;
      const flipOne = one.picks[0] > 1;
      for (let c = 0; c < 3; c += 1) {
        bits.write(three.stored[c * 2 + (flipThree ? 1 : 0)], 7);
        bits.write(three.stored[c * 2 + (flipThree ? 0 : 1)], 7);
      }
      bits.write(one.stored[flipOne ? 7 : 6], 8);
      bits.write(one.stored[flipOne ? 6 : 7], 8);
      for (let i = 0; i < 16; i += 1) bits.write(flipThree ? 3 - three.picks[i] : three.picks[i], i === 0 ? 1 : 2);
      for (let i = 0; i < 16; i += 1) bits.write(flipOne ? 3 - one.picks[i] : one.picks[i], i === 0 ? 1 : 2);
    },
  };
}

/** Packs 16 RGBA pixels into 16 bytes, choosing whichever way loses least. The bytes must be zero before. */
export function packSquare(pixels: Float64Array, bytes: Uint8Array, start: number): void {
  let best = packMode6(pixels);
  // An average error below 1.6 of 255 steps cannot be seen, so it needs no second attempt.
  for (let turned = 0; turned < 4 && best.error > 160; turned += 1) {
    const other = packMode5(pixels, turned);
    if (other.error < best.error) best = other;
  }
  best.write(bytes, start);
}

/** Packs a whole square picture of RGBA pixels. */
export function pack(pixels: ArrayLike<number>, size: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(packedSize(size));
  const across = Math.max(1, Math.ceil(size / 4));
  const square = new Float64Array(64);
  for (let row = 0; row < across; row += 1) {
    for (let column = 0; column < across; column += 1) {
      for (let y = 0; y < 4; y += 1) {
        for (let x = 0; x < 4; x += 1) {
          const from = (Math.min(size - 1, row * 4 + y) * size + Math.min(size - 1, column * 4 + x)) * 4;
          for (let c = 0; c < 4; c += 1) square[(y * 4 + x) * 4 + c] = pixels[from + c];
        }
      }
      packSquare(square, bytes, (row * across + column) * 16);
    }
  }
  return bytes;
}
