import { SeededRandom } from './WorldSeed';

export const WAVE_TEXTURE_SIZE = 256;
/** A stored slope of 0 to 255 stands for this many times the typical slope, either way. */
export const WAVE_RANGE = 4;

/**
 * Small wind waves that repeat seamlessly: red and green hold how the surface leans,
 * blue its height, alpha the pattern of bubbles in foam.
 *
 * Real water is the sum of many plain waves of different lengths and slightly
 * different directions, so that is exactly how this picture is made.
 */
export function buildWaveTexture(): Uint8Array<ArrayBuffer> {
  const size = WAVE_TEXTURE_SIZE;
  const random = new SeededRandom(7103);
  const leanX = new Float32Array(size * size);
  const leanZ = new Float32Array(size * size);
  const height = new Float32Array(size * size);
  const sine = Float32Array.from({ length: size }, (_, i) => Math.sin((i / size) * Math.PI * 2));

  const wind = 0.55;
  for (let wave = 0; wave < 90; wave += 1) {
    // Whole numbers of waves per picture keep the edges seamless.
    const length = 2 * Math.pow(17, random.next());
    const angle = wind + (random.next() + random.next() - 1) * 1.25;
    const kx = Math.round(Math.cos(angle) * length);
    const kz = Math.round(Math.sin(angle) * length);
    const k = Math.hypot(kx, kz);
    if (k < 1) continue;
    const phase = random.integer(size);
    // Long waves are higher, short ones steeper, in roughly the balance found on lakes.
    const steepness = Math.pow(k, -0.25) * (0.6 + random.next() * 0.8);
    for (let row = 0; row < size; row += 1) {
      for (let column = 0; column < size; column += 1) {
        const at = (kx * column + kz * row + phase) & (size - 1);
        const index = row * size + column;
        height[index] += (sine[at] * steepness) / k;
        const slope = sine[(at + size / 4) & (size - 1)] * steepness;
        leanX[index] += (slope * kx) / k;
        leanZ[index] += (slope * kz) / k;
      }
    }
  }

  const typical = (values: Float32Array): number =>
    Math.sqrt(values.reduce((sum, value) => sum + value * value, 0) / values.length);
  const slopeScale = 1 / Math.hypot(typical(leanX), typical(leanZ));
  const heightScale = 1 / typical(height);
  const bubbles = buildBubbles(size, random);

  const result = new Uint8Array(size * size * 4);
  const store = (value: number): number =>
    Math.round(Math.min(1, Math.max(0, 0.5 + value / (2 * WAVE_RANGE))) * 255);
  for (let i = 0; i < size * size; i += 1) {
    result[i * 4] = store(leanX[i] * slopeScale * Math.SQRT2);
    result[i * 4 + 1] = store(leanZ[i] * slopeScale * Math.SQRT2);
    result[i * 4 + 2] = store(height[i] * heightScale);
    result[i * 4 + 3] = bubbles[i];
  }
  return result;
}

/** Foam is a net of bubbles: bright along the borders between random cells. */
function buildBubbles(size: number, random: SeededRandom): Uint8Array {
  const result = new Uint8Array(size * size);
  const layers = [12, 27].map((cells) => ({
    cells,
    points: Array.from({ length: cells * cells }, () => [random.next(), random.next()] as const),
  }));
  for (let row = 0; row < size; row += 1) {
    for (let column = 0; column < size; column += 1) {
      let foam = 0;
      for (const { cells, points } of layers) {
        const u = (column / size) * cells;
        const v = (row / size) * cells;
        let nearest = 9;
        let second = 9;
        for (let j = Math.floor(v) - 1; j <= Math.floor(v) + 1; j += 1) {
          for (let i = Math.floor(u) - 1; i <= Math.floor(u) + 1; i += 1) {
            const [px, py] = points[((j + cells) % cells) * cells + ((i + cells) % cells)];
            const distance = Math.hypot(i + px - u, j + py - v);
            if (distance < nearest) {
              second = nearest;
              nearest = distance;
            } else if (distance < second) second = distance;
          }
        }
        foam += Math.max(0, 1 - (second - nearest) * 2.6) * 0.5;
      }
      result[row * size + column] = Math.round(Math.min(1, foam) * 255);
    }
  }
  return result;
}
