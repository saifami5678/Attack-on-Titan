import { GradientNoise, smoothstep } from '../Noise';
import { HEIGHTMAP_SIZE, SAMPLE_SPACING, sampleHeight, sampleSlopeDegrees } from '../TerrainGenerator';
import { REGION_SIZE } from '../WorldCoordinates';
import type { WorldSeed } from '../WorldSeed';
import type { Point } from './PlanningGrid';

/** Numbers stored per tree: x, y, z, size, yaw, kind. */
export const TREE_STRIDE = 6;

/** Tree kinds. The first group are conifers, the second broad-leaved trees. */
export const CONIFER_KINDS = 3;
export const BROADLEAF_KINDS = 3;
export const TREE_KINDS = CONIFER_KINDS + BROADLEAF_KINDS;

/** Average distance between neighbouring trees in a dense forest, in metres. */
const SPACING = 10;
/** Above this height it is too cold for trees. */
const TREE_LINE = 560;

const HALF = REGION_SIZE / 2;

/** How tree cover varies over the land. Shared by tree placement and the forest floor. */
export class ForestCover {
  private readonly woods: GradientNoise;
  private readonly edges: GradientNoise;

  constructor(seed: WorldSeed) {
    this.woods = new GradientNoise(seed.stream('forest/woods'));
    this.edges = new GradientNoise(seed.stream('forest/edges'));
  }

  /** 0 = open land, 1 = dense forest. Does not yet consider water, roads or buildings. */
  natural(x: number, z: number, height: number, slopeDegrees: number): number {
    const broad = this.woods.fractal(x / 780, z / 780, 3);
    const ragged = this.edges.fractal(x / 95, z / 95, 2) * 0.16;
    // Hillsides are wooded; flat valley floors were cleared for pasture.
    const hillside = smoothstep(3, 13, slopeDegrees) * 0.3;
    const cold = smoothstep(TREE_LINE - 150, TREE_LINE, height + this.edges.sample(x / 60, z / 60) * 40);
    const tooSteep = smoothstep(31, 40, slopeDegrees);
    const cover = smoothstep(0.02, 0.2, broad + ragged + hillside - 0.06);
    return cover * (1 - cold) * (1 - tooSteep);
  }
}

/**
 * Spreads the natural forest cover over a map with one value per height sample, then
 * clears the places that people use and water covers.
 * @param clearance metres from a sample to the nearest road, building or water
 */
export function buildForestCover(
  seed: WorldSeed,
  heights: Float32Array,
  clearance: (index: number, x: number, z: number) => number,
): Float32Array {
  const forest = new ForestCover(seed);
  const size = HEIGHTMAP_SIZE;
  const cover = new Float32Array(size * size);
  for (let row = 1; row < size - 1; row += 1) {
    const z = row * SAMPLE_SPACING - HALF;
    for (let column = 1; column < size - 1; column += 1) {
      const index = row * size + column;
      const free = clearance(index, column * SAMPLE_SPACING - HALF, z);
      if (free <= 0) continue;
      const dx = (heights[index + 1] - heights[index - 1]) / (2 * SAMPLE_SPACING);
      const dz = (heights[index + size] - heights[index - size]) / (2 * SAMPLE_SPACING);
      const slope = (Math.atan(Math.sqrt(dx * dx + dz * dz)) * 180) / Math.PI;
      const x = column * SAMPLE_SPACING - HALF;
      cover[index] = forest.natural(x, z, heights[index], slope) * smoothstep(0, 9, free);
    }
  }
  return cover;
}

export interface TreePlan {
  /** TREE_STRIDE numbers per tree. */
  trees: Float32Array<ArrayBuffer>;
}

/** Decides where each tree stands. The same seed always gives the same trees. */
export function placeTrees(
  seed: WorldSeed,
  heights: Float32Array,
  cover: Float32Array,
  clearance: (index: number, x: number, z: number) => number,
  yardTrees: readonly Point[],
): TreePlan {
  const random = seed.stream('forest/trees');
  const species = new GradientNoise(seed.stream('forest/species'));
  const placed: number[] = [];

  const plant = (x: number, z: number, size: number, conifer: boolean): void => {
    const ground = sampleHeight(heights, x, z);
    if (ground === null) return;
    const kind = conifer ? random.integer(CONIFER_KINDS) : CONIFER_KINDS + random.integer(BROADLEAF_KINDS);
    placed.push(x, ground - 0.12, z, size, random.next() * Math.PI * 2, kind);
  };

  const steps = Math.floor((REGION_SIZE - 40) / SPACING);
  for (let row = 0; row < steps; row += 1) {
    for (let column = 0; column < steps; column += 1) {
      const x = (column + 0.5 + random.range(-0.46, 0.46)) * SPACING - HALF + 20;
      const z = (row + 0.5 + random.range(-0.46, 0.46)) * SPACING - HALF + 20;
      const chance = random.next();
      const grown = random.next();
      const gridX = Math.round((x + HALF) / SAMPLE_SPACING);
      const gridZ = Math.round((z + HALF) / SAMPLE_SPACING);
      const index = gridZ * HEIGHTMAP_SIZE + gridX;
      const free = clearance(index, x, z);
      if (free < 2.5) continue;
      const density = cover[index];
      // Lone trees dot the open pastures and follow the river.
      const lone = free < 24 && free > 3 ? 0.05 : 0.0035;
      if (chance > Math.max(density * 0.94, heights[index] < TREE_LINE - 90 ? lone : 0)) continue;
      const slope = sampleSlopeDegrees(heights, x, z) ?? 90;
      if (slope > 38) continue;

      const height = heights[index];
      const mixture = species.fractal(x / 420, z / 420, 2) * 0.75;
      const conifer = density > 0.12 && mixture + smoothstep(170, 330, height) * 1.5 - 0.5 > 0;
      // Trees are smaller at the forest's edge and near the cold tree line.
      const vigour = 0.72 + 0.28 * Math.min(1, density * 1.4);
      const cold = 1 - 0.45 * smoothstep(TREE_LINE - 220, TREE_LINE, height);
      plant(x, z, (0.68 + grown * 0.5) * vigour * cold * (density < 0.1 ? 1.25 : 1), conifer);
    }
  }
  for (const { x, z } of yardTrees) plant(x, z, 0.42 + random.next() * 0.28, false);
  return { trees: Float32Array.from(placed) };
}
