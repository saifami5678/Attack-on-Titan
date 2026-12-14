import { GradientNoise, mix, smoothstep } from './Noise';
import { REGION_SIZE } from './WorldCoordinates';
import { WorldSeed } from './WorldSeed';

/** Height samples along each side of a region. One more than the number of squares between them. */
export const HEIGHTMAP_SIZE = 1025;
/** Metres between neighbouring height samples. */
export const SAMPLE_SPACING = REGION_SIZE / (HEIGHTMAP_SIZE - 1);

const EROSION_BORDER = 260;

export interface TerrainFields {
  /** Metres, row by row from north (-Z) to south, each row west to east. */
  heights: Float32Array;
  /** How much water ran over each point, 0 to 1. Marks gullies and stream beds. */
  flow: Float32Array;
}

export type ProgressCallback = (fraction: number, stage: string) => void;

/**
 * The shape of the land before water has worked on it. It can be evaluated at any
 * position on the continent, which is how distant mountains outside the detailed
 * region line up with it exactly.
 */
export class TerrainShape {
  private readonly warp: GradientNoise;
  private readonly broad: GradientNoise;
  private readonly hills: GradientNoise;
  private readonly ridges: GradientNoise;
  private readonly detail: GradientNoise;

  constructor(seed: WorldSeed) {
    this.warp = new GradientNoise(seed.stream('terrain/warp'));
    this.broad = new GradientNoise(seed.stream('terrain/broad'));
    this.hills = new GradientNoise(seed.stream('terrain/hills'));
    this.ridges = new GradientNoise(seed.stream('terrain/ridges'));
    this.detail = new GradientNoise(seed.stream('terrain/detail'));
  }

  heightAt(x: number, z: number): number {
    // Bending the coordinates first turns straight noise features into winding ones.
    const bentX = x + this.warp.fractal(x / 1900, z / 1900, 3) * 420;
    const bentZ = z + this.warp.fractal(x / 1900 + 40.5, z / 1900 - 12.2, 3) * 420;

    // A sheltered valley at the centre, ringed by higher ground.
    const distance = Math.sqrt(x * x + z * z);
    const ragged = distance + this.broad.fractal(x / 1500, z / 1500, 2) * 900;
    const belt = smoothstep(520, 2500, ragged);
    const region = smoothstep(-0.35, 0.4, this.broad.fractal(bentX / 5600 + 8.1, bentZ / 5600, 2));
    const mountains = belt * mix(0.3, 1, region);

    const rolling = this.hills.fractal(bentX / 820, bentZ / 820, 5);
    const hillHeight = mix(22, 95, belt);

    const crest = this.ridges.ridged(bentX / 2900, bentZ / 2900, 7, 0.41);
    const mountainHeight = mountains * crest * mix(1, crest, 0.35) * 1500;

    const roughness = this.detail.fractal(x / 46, z / 46, 3) * mix(0.7, 1.6, mountains);

    return 140 + rolling * hillHeight + belt * 45 + mountainHeight + roughness;
  }
}

/**
 * Simulates raindrops rolling downhill. Each drop picks up soil where it runs fast
 * and drops it where it slows, carving the branching valleys that make real
 * mountains recognisable. `heights` is modified in place.
 */
function erode(
  heights: Float32Array,
  flow: Float32Array,
  seed: WorldSeed,
  dropletCount: number,
  onProgress: (fraction: number) => void,
): void {
  const size = HEIGHTMAP_SIZE;
  const random = seed.stream('terrain/erosion');

  const INERTIA = 0.06;
  const CAPACITY = 5.5;
  const MIN_SLOPE = 0.012;
  const DEPOSIT = 0.28;
  const ERODE = 0.32;
  const EVAPORATE = 0.018;
  const GRAVITY = 4;
  const MAX_STEPS = 60;

  // Soil is removed over a small disc, not one point, so gullies get natural width.
  const RADIUS = 3;
  const brushOffsets: number[] = [];
  const brushWeights: number[] = [];
  let weightSum = 0;
  for (let dz = -RADIUS; dz <= RADIUS; dz += 1) {
    for (let dx = -RADIUS; dx <= RADIUS; dx += 1) {
      const weight = RADIUS - Math.sqrt(dx * dx + dz * dz);
      if (weight <= 0) continue;
      brushOffsets.push(dz * size + dx);
      brushWeights.push(weight);
      weightSum += weight;
    }
  }
  const offsets = Int32Array.from(brushOffsets);
  const weights = Float32Array.from(brushWeights, (weight) => weight / weightSum);

  // Work in units of one grid square so slopes are simple height differences.
  for (let i = 0; i < heights.length; i += 1) heights[i] /= SAMPLE_SPACING;

  const low = RADIUS + 1;
  const high = size - RADIUS - 2;
  for (let drop = 0; drop < dropletCount; drop += 1) {
    if ((drop & 8191) === 0) onProgress(drop / dropletCount);
    let x = random.range(low, high);
    let z = random.range(low, high);
    let directionX = 0;
    let directionZ = 0;
    let speed = 1;
    let water = 1;
    let sediment = 0;

    for (let step = 0; step < MAX_STEPS; step += 1) {
      const cellX = Math.floor(x);
      const cellZ = Math.floor(z);
      const u = x - cellX;
      const v = z - cellZ;
      const index = cellZ * size + cellX;

      const h00 = heights[index];
      const h10 = heights[index + 1];
      const h01 = heights[index + size];
      const h11 = heights[index + size + 1];
      const gradientX = (h10 - h00) * (1 - v) + (h11 - h01) * v;
      const gradientZ = (h01 - h00) * (1 - u) + (h11 - h10) * u;
      const oldHeight =
        h00 * (1 - u) * (1 - v) + h10 * u * (1 - v) + h01 * (1 - u) * v + h11 * u * v;

      directionX = directionX * INERTIA - gradientX * (1 - INERTIA);
      directionZ = directionZ * INERTIA - gradientZ * (1 - INERTIA);
      const length = Math.sqrt(directionX * directionX + directionZ * directionZ);
      if (length < 1e-9) break;
      directionX /= length;
      directionZ /= length;
      x += directionX;
      z += directionZ;
      if (x < low || x > high || z < low || z > high) break;

      const nextX = Math.floor(x);
      const nextZ = Math.floor(z);
      const nu = x - nextX;
      const nv = z - nextZ;
      const nextIndex = nextZ * size + nextX;
      const newHeight =
        heights[nextIndex] * (1 - nu) * (1 - nv) +
        heights[nextIndex + 1] * nu * (1 - nv) +
        heights[nextIndex + size] * (1 - nu) * nv +
        heights[nextIndex + size + 1] * nu * nv;
      const change = newHeight - oldHeight;

      flow[index] += water;

      const capacity = Math.max(-change, MIN_SLOPE) * speed * water * CAPACITY;
      if (sediment > capacity || change > 0) {
        const amount =
          change > 0 ? Math.min(change, sediment) : (sediment - capacity) * DEPOSIT;
        sediment -= amount;
        heights[index] += amount * (1 - u) * (1 - v);
        heights[index + 1] += amount * u * (1 - v);
        heights[index + size] += amount * (1 - u) * v;
        heights[index + size + 1] += amount * u * v;
      } else {
        const amount = Math.min((capacity - sediment) * ERODE, -change);
        for (let i = 0; i < offsets.length; i += 1) {
          heights[index + offsets[i]] -= amount * weights[i];
        }
        sediment += amount;
      }

      speed = Math.sqrt(Math.max(0, speed * speed - change * GRAVITY));
      water *= 1 - EVAPORATE;
    }
  }
  for (let i = 0; i < heights.length; i += 1) heights[i] *= SAMPLE_SPACING;
}

/**
 * Averages each value with its neighbours, `passes` times. The 1-2-1 weights in each
 * direction remove single-sample stripes and checkerboards completely.
 */
function blur(values: Float32Array, size: number, passes: number): Float32Array {
  const current = Float32Array.from(values);
  const rows = new Float32Array(values.length);
  for (let pass = 0; pass < passes; pass += 1) {
    for (let z = 0; z < size; z += 1) {
      for (let x = 0; x < size; x += 1) {
        const i = z * size + x;
        const west = current[x > 0 ? i - 1 : i];
        const east = current[x < size - 1 ? i + 1 : i];
        rows[i] = current[i] * 0.5 + (west + east) * 0.25;
      }
    }
    for (let z = 0; z < size; z += 1) {
      const up = z > 0 ? -size : 0;
      const down = z < size - 1 ? size : 0;
      for (let x = 0; x < size; x += 1) {
        const i = z * size + x;
        current[i] = rows[i] * 0.5 + (rows[i + up] + rows[i + down]) * 0.25;
      }
    }
  }
  return current;
}

export interface GenerationOptions {
  dropletCount: number;
}

export const DEFAULT_GENERATION: GenerationOptions = { dropletCount: 170_000 };

/** Builds the detailed height map for the central region. The same seed always gives the same land. */
export function generateTerrain(
  seedText: string,
  options: GenerationOptions = DEFAULT_GENERATION,
  onProgress: ProgressCallback = () => {},
): TerrainFields {
  const seed = new WorldSeed(seedText);
  const shape = new TerrainShape(seed);
  const size = HEIGHTMAP_SIZE;
  const half = REGION_SIZE / 2;
  const heights = new Float32Array(size * size);

  for (let row = 0; row < size; row += 1) {
    if ((row & 31) === 0) onProgress((row / size) * 0.55, 'Raising mountains');
    const z = row * SAMPLE_SPACING - half;
    for (let column = 0; column < size; column += 1) {
      heights[row * size + column] = shape.heightAt(column * SAMPLE_SPACING - half, z);
    }
  }

  const original = Float32Array.from(heights);
  const flow = new Float32Array(size * size);
  erode(heights, flow, seed, options.dropletCount, (fraction) =>
    onProgress(0.55 + fraction * 0.35, 'Carving valleys with rainfall'),
  );

  onProgress(0.9, 'Settling the soil');
  const settled = blur(heights, size, 2);
  for (let row = 0; row < size; row += 1) {
    for (let column = 0; column < size; column += 1) {
      const i = row * size + column;
      const edge = Math.min(row, column, size - 1 - row, size - 1 - column) * SAMPLE_SPACING;
      // Erosion fades out at the border so the region meets the distant land seamlessly.
      heights[i] = mix(original[i], settled[i], smoothstep(0, EROSION_BORDER, edge));
    }
  }

  const softFlow = blur(flow, size, 2);
  for (let i = 0; i < softFlow.length; i += 1) {
    const amount = softFlow[i];
    softFlow[i] = amount / (amount + 6);
  }
  onProgress(1, 'Settling the soil');
  return { heights, flow: softFlow };
}

/**
 * Exact ground height anywhere in the region, using the same two triangles per
 * square that are drawn on screen and used by physics.
 * @returns null outside the region
 */
export function sampleHeight(heights: Float32Array, x: number, z: number): number | null {
  const size = HEIGHTMAP_SIZE;
  const gridX = (x + REGION_SIZE / 2) / SAMPLE_SPACING;
  const gridZ = (z + REGION_SIZE / 2) / SAMPLE_SPACING;
  if (!(gridX >= 0 && gridZ >= 0 && gridX <= size - 1 && gridZ <= size - 1)) return null;
  const column = Math.min(size - 2, Math.floor(gridX));
  const row = Math.min(size - 2, Math.floor(gridZ));
  const u = gridX - column;
  const v = gridZ - row;
  const i = row * size + column;
  const h10 = heights[i + 1];
  const h01 = heights[i + size];
  if (u + v <= 1) {
    const h00 = heights[i];
    return h00 + (h10 - h00) * u + (h01 - h00) * v;
  }
  const h11 = heights[i + size + 1];
  return h11 + (h01 - h11) * (1 - u) + (h10 - h11) * (1 - v);
}

/**
 * Ground steepness in degrees.
 * @param reach how many metres around the point to consider
 */
export function sampleSlopeDegrees(
  heights: Float32Array,
  x: number,
  z: number,
  reach = SAMPLE_SPACING,
): number | null {
  const west = sampleHeight(heights, x - reach, z);
  const east = sampleHeight(heights, x + reach, z);
  const north = sampleHeight(heights, x, z - reach);
  const south = sampleHeight(heights, x, z + reach);
  if (west === null || east === null || north === null || south === null) return null;
  const dx = (east - west) / (2 * reach);
  const dz = (south - north) / (2 * reach);
  return (Math.atan(Math.sqrt(dx * dx + dz * dz)) * 180) / Math.PI;
}
