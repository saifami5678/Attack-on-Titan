import { describe, expect, it } from 'vitest';
import { pack, packedSize, unpack } from '../../src/rendering/Bc7';
import { SeededRandom } from '../../src/world/WorldSeed';

/** Average size of the error per channel, 0 to 255. */
function error(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let sum = 0;
  for (let i = 0; i < a.length; i += 1) sum += (a[i] - b[i]) ** 2;
  return Math.sqrt(sum / a.length);
}

describe('packed pictures', () => {
  const size = 32;

  it('keeps a smooth picture almost exactly', () => {
    const pixels = Float64Array.from({ length: size * size * 4 }, (_, i) => {
      const x = (i >> 2) % size;
      const y = Math.floor((i >> 2) / size);
      return [40 + x * 4, 60 + y * 3, 90 + x + y, 200 - x * 2][i & 3];
    });
    const packed = pack(pixels, size);
    expect(packed.length).toBe(packedSize(size));
    expect(packed.length * 4).toBe(size * size * 4);
    expect(error(unpack(packed, size), pixels)).toBeLessThan(1.5);
  });

  it('keeps a channel that has nothing to do with the others', () => {
    const random = new SeededRandom(5);
    const pixels = Float64Array.from({ length: size * size * 4 }, (_, i) => {
      const x = (i >> 2) % size;
      // Three channels run smoothly; the fourth jumps between two values at random.
      return (i & 3) === 3 ? (random.next() < 0.5 ? 30 : 220) : 80 + x * 3;
    });
    expect(error(unpack(pack(pixels, size), size), pixels)).toBeLessThan(3);
  });

  it('copes with pictures smaller than one square', () => {
    for (const small of [1, 2]) {
      const pixels = Float64Array.from({ length: small * small * 4 }, (_, i) => 20 + i * 9);
      expect(error(unpack(pack(pixels, small), small), pixels)).toBeLessThan(6);
    }
  });
});
