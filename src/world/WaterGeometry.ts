import { HEIGHTMAP_SIZE, SAMPLE_SPACING } from './TerrainGenerator';
import { REGION_SIZE } from './WorldCoordinates';
import { NO_WATER } from './landscape/Waterways';

/** Squares per side of one piece of water surface (512 metres). */
const PIECE_QUADS = 128;

export interface WaterPiece {
  /** Position of each corner: x, height of the surface, z. */
  positions: Float32Array<ArrayBuffer>;
  /** Current at each corner: x, z in metres per second. */
  currents: Float32Array<ArrayBuffer>;
  indices: Uint32Array<ArrayBuffer>;
}

/**
 * Builds the water's surface as flat squares wherever the ground lies below the water
 * level. The squares reach slightly under the banks, so the land itself cuts the
 * exact shoreline.
 */
export function buildWaterSurface(
  heights: Float32Array,
  levels: Float32Array,
  currents: Float32Array,
): WaterPiece[] {
  const size = HEIGHTMAP_SIZE;
  const half = REGION_SIZE / 2;
  const pieces: WaterPiece[] = [];
  for (let top = 0; top < size - 1; top += PIECE_QUADS) {
    for (let left = 0; left < size - 1; left += PIECE_QUADS) {
      const positions: number[] = [];
      const flows: number[] = [];
      const indices: number[] = [];
      const known = new Map<number, number>();
      const corner = (index: number): number => {
        const existing = known.get(index);
        if (existing !== undefined) return existing;
        const created = known.size;
        known.set(index, created);
        positions.push(
          (index % size) * SAMPLE_SPACING - half,
          levels[index],
          Math.floor(index / size) * SAMPLE_SPACING - half,
        );
        flows.push(currents[index * 2], currents[index * 2 + 1]);
        return created;
      };
      for (let row = top; row < Math.min(size - 1, top + PIECE_QUADS); row += 1) {
        for (let column = left; column < Math.min(size - 1, left + PIECE_QUADS); column += 1) {
          const corners = [
            row * size + column,
            row * size + column + 1,
            (row + 1) * size + column,
            (row + 1) * size + column + 1,
          ];
          if (corners.some((index) => levels[index] === NO_WATER)) continue;
          if (!corners.some((index) => heights[index] < levels[index])) continue;
          const [northWest, northEast, southWest, southEast] = corners.map(corner);
          indices.push(northWest, southWest, northEast, southEast, northEast, southWest);
        }
      }
      if (indices.length === 0) continue;
      pieces.push({
        positions: Float32Array.from(positions),
        currents: Float32Array.from(flows),
        indices: Uint32Array.from(indices),
      });
    }
  }
  return pieces;
}

/** Height of the water surface at a spot, or null where there is no water nearby. */
export function sampleWaterLevel(levels: Float32Array, x: number, z: number): number | null {
  const column = Math.round((x + REGION_SIZE / 2) / SAMPLE_SPACING);
  const row = Math.round((z + REGION_SIZE / 2) / SAMPLE_SPACING);
  if (column < 0 || row < 0 || column >= HEIGHTMAP_SIZE || row >= HEIGHTMAP_SIZE) return null;
  const level = levels[row * HEIGHTMAP_SIZE + column];
  return level === NO_WATER ? null : level;
}
