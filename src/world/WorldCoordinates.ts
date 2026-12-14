/**
 * Positions on a continent.
 *
 * Graphics chips store positions with about seven digits. Hundreds of kilometres
 * from the centre that is no longer enough, and objects visibly shake. The cure is
 * to describe a place as "which region" plus "where inside it" and to keep the
 * drawn numbers small. Phase 1 has a single region; Phase 3 streams many, and will
 * use these same functions.
 *
 * Axes: +X is east, +Y is up, +Z is south (so -Z is north). Units are metres.
 */
export const REGION_SIZE = 4096;

/** Each region is divided into this many cells per side for finer bookkeeping. */
export const CELLS_PER_REGION = 16;
export const CELL_SIZE = REGION_SIZE / CELLS_PER_REGION;

export interface RegionAddress {
  regionX: number;
  regionZ: number;
  cellX: number;
  cellZ: number;
}

/** Region (0,0) is centred on the world origin. */
export function regionAddressAt(worldX: number, worldZ: number): RegionAddress {
  const shiftedX = worldX + REGION_SIZE / 2;
  const shiftedZ = worldZ + REGION_SIZE / 2;
  const regionX = Math.floor(shiftedX / REGION_SIZE);
  const regionZ = Math.floor(shiftedZ / REGION_SIZE);
  return {
    regionX,
    regionZ,
    cellX: Math.floor((shiftedX - regionX * REGION_SIZE) / CELL_SIZE),
    cellZ: Math.floor((shiftedZ - regionZ * REGION_SIZE) / CELL_SIZE),
  };
}

/** Position measured from the centre of the region it lies in. Always a small number. */
export function toRegionLocal(world: number): { region: number; local: number } {
  const region = Math.floor((world + REGION_SIZE / 2) / REGION_SIZE);
  return { region, local: world - region * REGION_SIZE };
}

export function fromRegionLocal(region: number, local: number): number {
  return region * REGION_SIZE + local;
}

/** Compass direction name for a heading, where 0 is north and 90 is east. */
export function compassName(headingDegrees: number): string {
  const names = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  const wrapped = ((headingDegrees % 360) + 360) % 360;
  return names[Math.round(wrapped / 45) % 8];
}
