import {
  HEIGHTMAP_SIZE,
  SAMPLE_SPACING,
  type TerrainFields,
  type TerrainShape,
} from './TerrainGenerator';
import { CELL_SIZE, CELLS_PER_REGION, REGION_SIZE } from './WorldCoordinates';

/**
 * Turns the height map into triangles.
 *
 * The region is cut into 16 x 16 chunks. Each chunk can be drawn at five levels of
 * detail by using every 1st, 2nd, 4th, 8th or 16th point, so far-away land costs
 * very little.
 */
export const CHUNK_QUADS = (HEIGHTMAP_SIZE - 1) / CELLS_PER_REGION;
export const CHUNK_POINTS = CHUNK_QUADS + 1;
export const LOD_STRIDES = [1, 2, 4, 8, 16] as const;

const GRID_VERTICES = CHUNK_POINTS * CHUNK_POINTS;
/** The grid plus a hanging "skirt" along each edge that hides gaps between detail levels. */
export const CHUNK_VERTICES = GRID_VERTICES + CHUNK_POINTS * 4;
const SKIRT_DEPTH = 22;

export interface ChunkData {
  /** CHUNK_VERTICES x 3 numbers per chunk, chunks stored one after another. */
  positions: Float32Array<ArrayBuffer>;
  /** Lowest and highest point of each chunk. */
  bounds: Float32Array<ArrayBuffer>;
}

/** Point positions are relative to each chunk's centre, with real heights. */
export function buildChunks(heights: Float32Array): ChunkData {
  const count = CELLS_PER_REGION * CELLS_PER_REGION;
  const positions = new Float32Array(count * CHUNK_VERTICES * 3);
  const bounds = new Float32Array(count * 2);
  let write = 0;

  for (let chunkZ = 0; chunkZ < CELLS_PER_REGION; chunkZ += 1) {
    for (let chunkX = 0; chunkX < CELLS_PER_REGION; chunkX += 1) {
      const chunk = chunkZ * CELLS_PER_REGION + chunkX;
      const firstRow = chunkZ * CHUNK_QUADS;
      const firstColumn = chunkX * CHUNK_QUADS;
      let low = Infinity;
      let high = -Infinity;

      const put = (column: number, row: number, drop: number): void => {
        const height = heights[(firstRow + row) * HEIGHTMAP_SIZE + firstColumn + column];
        positions[write] = column * SAMPLE_SPACING - CELL_SIZE / 2;
        positions[write + 1] = height - drop;
        positions[write + 2] = row * SAMPLE_SPACING - CELL_SIZE / 2;
        write += 3;
        if (height < low) low = height;
        if (height > high) high = height;
      };

      for (let row = 0; row < CHUNK_POINTS; row += 1) {
        for (let column = 0; column < CHUNK_POINTS; column += 1) put(column, row, 0);
      }
      for (let i = 0; i < CHUNK_POINTS; i += 1) put(i, 0, SKIRT_DEPTH);
      for (let i = 0; i < CHUNK_POINTS; i += 1) put(i, CHUNK_QUADS, SKIRT_DEPTH);
      for (let i = 0; i < CHUNK_POINTS; i += 1) put(0, i, SKIRT_DEPTH);
      for (let i = 0; i < CHUNK_POINTS; i += 1) put(CHUNK_QUADS, i, SKIRT_DEPTH);

      bounds[chunk * 2] = low - SKIRT_DEPTH;
      bounds[chunk * 2 + 1] = high;
    }
  }
  return { positions, bounds };
}

/** The triangle list for one detail level. All chunks share it. */
export function buildChunkIndices(stride: number): Uint16Array<ArrayBuffer> {
  const indices: number[] = [];
  for (let row = 0; row < CHUNK_QUADS; row += stride) {
    for (let column = 0; column < CHUNK_QUADS; column += stride) {
      const northWest = row * CHUNK_POINTS + column;
      const northEast = northWest + stride;
      const southWest = northWest + stride * CHUNK_POINTS;
      const southEast = southWest + stride;
      indices.push(northWest, southWest, northEast, southEast, northEast, southWest);
    }
  }

  const edges: ((i: number) => number)[] = [
    (i) => i,
    (i) => CHUNK_QUADS * CHUNK_POINTS + i,
    (i) => i * CHUNK_POINTS,
    (i) => i * CHUNK_POINTS + CHUNK_QUADS,
  ];
  edges.forEach((edge, side) => {
    const skirt = GRID_VERTICES + side * CHUNK_POINTS;
    for (let i = 0; i < CHUNK_QUADS; i += stride) {
      const a = edge(i);
      const b = edge(i + stride);
      const c = skirt + i;
      const d = skirt + i + stride;
      // Both windings, so the skirt is visible from either side.
      indices.push(a, b, c, b, d, c, a, c, b, b, c, d);
    }
  });
  return Uint16Array.from(indices);
}

export interface DistantLand {
  positions: Float32Array<ArrayBuffer>;
  normals: Float32Array<ArrayBuffer>;
  /** One triangle list per compass side so that sides behind the viewer can be skipped. */
  indices: Uint32Array<ArrayBuffer>[];
}

/** How far the simplified land outside the region reaches from the centre. */
export const DISTANT_LAND_REACH = 17_000;

/**
 * Coarse land surrounding the detailed region so mountains continue to the horizon.
 * It is built from square rings that get wider and coarser with distance.
 */
export function buildDistantLand(shape: TerrainShape): DistantLand {
  const SIDE = 128;
  const around = SIDE * 4;
  const edge = REGION_SIZE / 2;
  const rings: { half: number; drop: number }[] = [
    { half: edge - 70, drop: 40 },
    { half: edge, drop: 1.5 },
  ];
  for (let half = edge * 1.016; half < DISTANT_LAND_REACH; half *= 1.026) {
    rings.push({ half, drop: 0 });
  }

  const positions = new Float32Array(rings.length * around * 3);
  const normals = new Float32Array(rings.length * around * 3);
  rings.forEach(({ half, drop }, ring) => {
    for (let i = 0; i < around; i += 1) {
      const side = Math.floor(i / SIDE);
      const along = ((i % SIDE) / SIDE) * 2 - 1;
      let x = 0;
      let z = 0;
      if (side === 0) [x, z] = [along, -1];
      else if (side === 1) [x, z] = [1, along];
      else if (side === 2) [x, z] = [-along, 1];
      else [x, z] = [-1, -along];
      const index = (ring * around + i) * 3;
      positions[index] = x * half;
      positions[index + 2] = z * half;
      positions[index + 1] = shape.heightAt(x * half, z * half) - drop;
    }
  });

  const at = (ring: number, i: number): number =>
    (Math.min(rings.length - 1, Math.max(0, ring)) * around + ((i + around) % around)) * 3;
  for (let ring = 0; ring < rings.length; ring += 1) {
    for (let i = 0; i < around; i += 1) {
      const a = at(ring - 1, i);
      const b = at(ring + 1, i);
      const c = at(ring, i - 1);
      const d = at(ring, i + 1);
      const ux = positions[b] - positions[a];
      const uy = positions[b + 1] - positions[a + 1];
      const uz = positions[b + 2] - positions[a + 2];
      const vx = positions[d] - positions[c];
      const vy = positions[d + 1] - positions[c + 1];
      const vz = positions[d + 2] - positions[c + 2];
      let nx = uy * vz - uz * vy;
      let ny = uz * vx - ux * vz;
      let nz = ux * vy - uy * vx;
      const length = Math.hypot(nx, ny, nz) * (ny < 0 ? -1 : 1) || 1;
      nx /= length;
      ny /= length;
      nz /= length;
      const index = at(ring, i);
      normals[index] = nx;
      normals[index + 1] = ny;
      normals[index + 2] = nz;
    }
  }

  const indices: Uint32Array<ArrayBuffer>[] = [];
  for (let side = 0; side < 4; side += 1) {
    const list: number[] = [];
    for (let ring = 0; ring < rings.length - 1; ring += 1) {
      for (let i = side * SIDE; i < (side + 1) * SIDE; i += 1) {
        const inner = ring * around + i;
        const innerNext = ring * around + ((i + 1) % around);
        const outer = inner + around;
        const outerNext = innerNext + around;
        list.push(inner, innerNext, outer, innerNext, outerNext, outer);
      }
    }
    indices.push(Uint32Array.from(list));
  }
  return { positions, normals, indices };
}

/** Averages over a square window using running totals, so cost does not grow with the radius. */
function boxBlur(values: Float32Array, size: number, radius: number): Float32Array {
  const middle = new Float32Array(values.length);
  const result = new Float32Array(values.length);
  const pass = (source: Float32Array, target: Float32Array, step: number, jump: number): void => {
    for (let line = 0; line < size; line += 1) {
      const base = line * jump;
      let sum = 0;
      for (let i = -radius; i <= radius; i += 1) {
        sum += source[base + Math.min(size - 1, Math.max(0, i)) * step];
      }
      for (let i = 0; i < size; i += 1) {
        target[base + i * step] = sum / (radius * 2 + 1);
        sum +=
          source[base + Math.min(size - 1, i + radius + 1) * step] -
          source[base + Math.max(0, i - radius) * step];
      }
    }
  };
  pass(values, middle, 1, size);
  pass(middle, result, size, 1);
  return result;
}

const floatView = new Float32Array(1);
const bitsView = new Uint32Array(floatView.buffer);

/** Packs a number into the 16-bit format graphics chips read quickly. Range about +-65000. */
export function toHalfFloat(value: number): number {
  floatView[0] = value;
  const bits = bitsView[0];
  const sign = (bits >>> 16) & 0x8000;
  const exponent = ((bits >>> 23) & 0xff) - 112;
  const fraction = bits & 0x7fffff;
  if (exponent >= 31) return sign | 0x7bff;
  if (exponent <= 0) {
    if (exponent < -10) return sign;
    const shifted = (fraction | 0x800000) >>> (1 - exponent);
    return sign | ((shifted + 0x1000) >>> 13);
  }
  return sign | (((exponent << 10) | (fraction >>> 13)) + ((fraction >>> 12) & 1));
}

/**
 * Per-point surface facts the ground shader needs: slope direction (x and z),
 * water flow, and how sheltered the point is. Stored as RGBA half floats.
 */
export function buildSurfaceMap(fields: TerrainFields): Uint16Array<ArrayBuffer> {
  const { heights, flow } = fields;
  const size = HEIGHTMAP_SIZE;
  const near = boxBlur(heights, size, 5);
  const wide = boxBlur(heights, size, 24);
  const out = new Uint16Array(size * size * 4);
  for (let row = 0; row < size; row += 1) {
    const up = Math.max(0, row - 1) * size;
    const down = Math.min(size - 1, row + 1) * size;
    for (let column = 0; column < size; column += 1) {
      const i = row * size + column;
      const left = Math.max(0, column - 1);
      const right = Math.min(size - 1, column + 1);
      const dx =
        (heights[row * size + right] - heights[row * size + left]) /
        ((right - left) * SAMPLE_SPACING);
      const dz =
        (heights[down + column] - heights[up + column]) /
        (((down - up) / size) * SAMPLE_SPACING);
      const inverse = 1 / Math.sqrt(dx * dx + dz * dz + 1);
      const hollow =
        Math.max(0, (near[i] - heights[i]) / 20) * 0.9 +
        Math.max(0, (wide[i] - heights[i]) / 96) * 0.8;
      out[i * 4] = toHalfFloat(-dx * inverse);
      out[i * 4 + 1] = toHalfFloat(-dz * inverse);
      out[i * 4 + 2] = toHalfFloat(flow[i]);
      out[i * 4 + 3] = toHalfFloat(Math.max(0.35, 1 - hollow));
    }
  }
  return out;
}
