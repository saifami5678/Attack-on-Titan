import { mix, smoothstep } from '../Noise';
import { forEachSampleNear, type PlanningGrid, type Point } from './PlanningGrid';

/** Average distance from the middle of the town to its outer wall. */
export const TOWN_RADIUS = 262;
/** Level ground continues this far past the wall, leaving room for the river beside it. */
const LEVEL_MARGIN = 78;
/** Beyond that, the levelled ground eases back into the natural land over this distance. */
const EASE_DISTANCE = 190;
/** Steepest overall tilt left in the town, in metres per metre. */
const MAX_TILT = 0.014;
/** How far from the region's centre the town may lie. */
const SEARCH_RADIUS = 620;

/** Where the town stands: a nearly level, very gently sloping plain. */
export interface TownSite extends Point {
  radius: number;
  /** Ground height at the centre, and how it changes per metre east and south. */
  height: number;
  tiltX: number;
  tiltZ: number;
}

export function townGroundAt(site: TownSite, x: number, z: number): number {
  return site.height + (x - site.x) * site.tiltX + (z - site.z) * site.tiltZ;
}

/** Finds the place where the least earth has to be moved to make room for a town. */
export function chooseTownSite(grid: PlanningGrid): TownSite {
  const reach = TOWN_RADIUS + LEVEL_MARGIN;
  let best: TownSite | null = null;
  let bestScore = Infinity;
  for (let z = -SEARCH_RADIUS; z <= SEARCH_RADIUS; z += 48) {
    for (let x = -SEARCH_RADIUS; x <= SEARCH_RADIUS; x += 48) {
      const away = Math.hypot(x, z);
      if (away > SEARCH_RADIUS) continue;

      // Fit a tilted plane through the land here, then see how much the land differs from it.
      const samples: [number, number, number][] = [];
      for (let dz = -reach; dz <= reach; dz += 42) {
        for (let dx = -reach; dx <= reach; dx += 42) {
          if (dx * dx + dz * dz > reach * reach) continue;
          samples.push([dx, dz, grid.heights[grid.nodeAt(x + dx, z + dz)]]);
        }
      }
      let mean = 0;
      let xx = 0;
      let zz = 0;
      let xh = 0;
      let zh = 0;
      for (const [dx, dz, height] of samples) {
        mean += height;
        xx += dx * dx;
        zz += dz * dz;
        xh += dx * height;
        zh += dz * height;
      }
      mean /= samples.length;
      const slopeX = xh / xx;
      const slopeZ = zh / zz;
      const steepness = Math.hypot(slopeX, slopeZ);
      const limit = Math.min(1, MAX_TILT / Math.max(1e-6, steepness));
      const tiltX = slopeX * limit;
      const tiltZ = slopeZ * limit;
      let moved = 0;
      for (const [dx, dz, height] of samples) {
        moved += Math.abs(height - (mean + dx * tiltX + dz * tiltZ));
      }
      const score = moved / samples.length + away * 0.006;
      if (score < bestScore) {
        bestScore = score;
        best = { x, z, radius: TOWN_RADIUS, height: mean, tiltX, tiltZ };
      }
    }
  }
  if (!best) throw new Error('No place for a town was found');
  return best;
}

/** Levels the ground for the town. `heights` is modified in place. */
export function levelTownGround(heights: Float32Array, flow: Float32Array, site: TownSite): void {
  const inner = site.radius + LEVEL_MARGIN;
  forEachSampleNear(site.x, site.z, inner + EASE_DISTANCE, (index, distance, x, z) => {
    const plain = townGroundAt(site, x, z);
    // A trace of the old hills keeps the plain from looking machine-made.
    const worn = plain + Math.max(-1.6, Math.min(1.6, (heights[index] - plain) * 0.05));
    const blend = smoothstep(0, 1, (distance - inner) / EASE_DISTANCE);
    heights[index] = mix(worn, heights[index], blend);
    flow[index] *= blend;
  });
}
