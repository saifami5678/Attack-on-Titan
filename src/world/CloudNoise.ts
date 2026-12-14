import { SeededRandom } from './WorldSeed';

/**
 * A repeating block of three-dimensional noise from which clouds are carved.
 *
 * Red: large cauliflower-like billows. Green: small crinkles that eat into the edges.
 * Like NoiseTexture.ts this is a paintbrush, not part of the land, so it ignores the world seed.
 */
export const CLOUD_VOLUME_SIZE = 64;

type VolumeNoise = (x: number, y: number, z: number) => number;

/** Distance to the nearest of many scattered points: 0 at a point, about 1 far from all. */
function createCellNoise(cells: number, random: SeededRandom): VolumeNoise {
  const points = new Float32Array(cells * cells * cells * 3);
  for (let i = 0; i < points.length; i += 1) points[i] = random.next();
  const wrap = (value: number): number => (value + cells) % cells;

  return (x, y, z) => {
    const px = x * cells;
    const py = y * cells;
    const pz = z * cells;
    const cellX = Math.floor(px);
    const cellY = Math.floor(py);
    const cellZ = Math.floor(pz);
    let nearest = Infinity;
    for (let dz = -1; dz <= 1; dz += 1) {
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          const i =
            ((wrap(cellZ + dz) * cells + wrap(cellY + dy)) * cells + wrap(cellX + dx)) * 3;
          const ox = cellX + dx + points[i] - px;
          const oy = cellY + dy + points[i + 1] - py;
          const oz = cellZ + dz + points[i + 2] - pz;
          const distance = ox * ox + oy * oy + oz * oz;
          if (distance < nearest) nearest = distance;
        }
      }
    }
    return Math.min(1, Math.sqrt(nearest));
  };
}

/** Smooth random values between the corners of a repeating grid. */
function createSoftNoise(cells: number, random: SeededRandom): VolumeNoise {
  const values = new Float32Array(cells * cells * cells);
  for (let i = 0; i < values.length; i += 1) values[i] = random.next();
  const ease = (t: number): number => t * t * (3 - 2 * t);

  return (x, y, z) => {
    const px = x * cells;
    const py = y * cells;
    const pz = z * cells;
    const x0 = Math.floor(px);
    const y0 = Math.floor(py);
    const z0 = Math.floor(pz);
    const u = ease(px - x0);
    const v = ease(py - y0);
    const w = ease(pz - z0);
    const at = (cx: number, cy: number, cz: number): number =>
      values[((cz % cells) * cells + (cy % cells)) * cells + (cx % cells)];
    const row = (cy: number, cz: number): number => {
      const a = at(x0, cy, cz);
      return a + (at(x0 + 1, cy, cz) - a) * u;
    };
    const near = row(y0, z0) + (row(y0 + 1, z0) - row(y0, z0)) * v;
    const far = row(y0, z0 + 1) + (row(y0 + 1, z0 + 1) - row(y0, z0 + 1)) * v;
    return near + (far - near) * w;
  };
}

/**
 * Stretches values so every level from 0 to 1 is equally common. A cloud cover of
 * 40% then really fills about 40% of the space it applies to.
 */
function equalise(values: Float32Array): void {
  const order = Float32Array.from(values).sort();
  const BINS = 256;
  const levels = new Float32Array(BINS + 1);
  for (let i = 0; i <= BINS; i += 1) {
    levels[i] = order[Math.min(order.length - 1, Math.floor((i / BINS) * order.length))];
  }
  for (let i = 0; i < values.length; i += 1) {
    const value = values[i];
    let low = 0;
    let high = BINS;
    while (high - low > 1) {
      const middle = (low + high) >> 1;
      if (levels[middle] <= value) low = middle;
      else high = middle;
    }
    const span = levels[high] - levels[low];
    values[i] = Math.min(1, (low + (span > 0 ? (value - levels[low]) / span : 0)) / BINS);
  }
}

export function buildCloudVolume(): Uint8Array<ArrayBuffer> {
  const size = CLOUD_VOLUME_SIZE;
  const random = new SeededRandom(7411);
  const billows = [4, 8, 16].map((cells) => createCellNoise(cells, random));
  const soft = [3, 6, 12].map((cells) => createSoftNoise(cells, random));
  const crinkles = [6, 12, 24].map((cells) => createCellNoise(cells, random));
  const weights = [0.6, 0.27, 0.13];
  const layered = (layers: VolumeNoise[], x: number, y: number, z: number): number =>
    layers.reduce((sum, noise, i) => sum + noise(x, y, z) * weights[i], 0);

  const large = new Float32Array(size * size * size);
  const small = new Float32Array(large.length);
  let i = 0;
  for (let z = 0; z < size; z += 1) {
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        const u = x / size;
        const v = y / size;
        const w = z / size;
        large[i] = (1 - layered(billows, u, v, w)) * 0.68 + layered(soft, u, v, w) * 0.32;
        small[i] = layered(crinkles, u, v, w);
        i += 1;
      }
    }
  }
  equalise(large);
  equalise(small);

  const output = new Uint8Array(large.length * 2);
  for (let voxel = 0; voxel < large.length; voxel += 1) {
    output[voxel * 2] = Math.round(large[voxel] * 255);
    output[voxel * 2 + 1] = Math.round(small[voxel] * 255);
  }
  return output;
}
