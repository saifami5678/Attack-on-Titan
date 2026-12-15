import { HEIGHTMAP_SIZE, SAMPLE_SPACING } from '../TerrainGenerator';
import { SHADOW_MAP_SIZE, SHADOW_STRIDE } from '../TerrainShadow';
import { REGION_SIZE } from '../WorldCoordinates';
import { HALL, HOUSE_TYPES, roofHeightOf, wallHeightOf } from './HouseTypes';
import { distanceToSegment, forEachSampleNear } from './PlanningGrid';
import { ROAD_HALF_WIDTH, type Road } from './Roads';
import { WALL, distanceToPaving, type TownPlan } from './TownPlan';
import type { TownSite } from './TownSite';
import { STREAM_BED } from './Streams';
import { NO_WATER, type RiverPoint, type Waterways } from './Waterways';
import type { CountryHouse } from './Hamlets';

/** Clearances are only measured up to this many metres. */
const CLEARANCE_LIMIT = 40;
const HALF = REGION_SIZE / 2;

/** Edges are stored as distances over this range, which keeps them sharp when enlarged. */
export const EDGE_RANGE = 16;
/** Heights of walls, houses and treetops are stored up to this many metres above the ground. */
export const TOPS_RANGE = 64;
/** Height above the water is stored over this range, centred on the waterline. */
export const WET_RANGE = 8;

/** Free space around every height sample: distance to the nearest road, building or water. */
export function buildClearance(
  heights: Float32Array,
  town: TownSite,
  water: Waterways,
  roads: readonly Road[],
  houses: readonly CountryHouse[],
  streams: readonly (readonly RiverPoint[])[],
): Float32Array {
  const clearance = new Float32Array(heights.length).fill(CLEARANCE_LIMIT);
  const lower = (index: number, value: number): void => {
    if (value < clearance[index]) clearance[index] = Math.max(0, value);
  };
  const reserve = (x: number, z: number, radius: number): void =>
    forEachSampleNear(x, z, radius + CLEARANCE_LIMIT, (index, distance) => lower(index, distance - radius));

  reserve(town.x, town.z, town.radius + 24);
  for (const { points } of roads) for (const { x, z } of points) reserve(x, z, ROAD_HALF_WIDTH + 0.8);
  for (const { x, z, halfWidth } of water.river as readonly RiverPoint[]) reserve(x, z, halfWidth + 0.5);
  for (const stream of streams) {
    for (const { x, z } of stream) reserve(x, z, STREAM_BED + 1);
  }
  for (const { x, z, type } of houses) {
    reserve(x, z, Math.hypot(HOUSE_TYPES[type].width, HOUSE_TYPES[type].depth) / 2 + 2.5);
  }
  for (let index = 0; index < heights.length; index += 1) {
    if (water.levels[index] === NO_WATER) continue;
    lower(index, (heights[index] - water.levels[index] - 0.35) * 9);
  }
  return clearance;
}

const toByte = (value: number): number => Math.round(Math.min(1, Math.max(0, value)) * 255);

/**
 * How far walls, houses and treetops rise above the ground, on the grid of the long-range
 * shadow map. Water uses it to reflect them.
 */
export function buildTops(
  heights: Float32Array,
  obstacles: Float32Array,
  cover: Float32Array,
): Uint8Array<ArrayBuffer> {
  const size = SHADOW_MAP_SIZE;
  const tops = new Uint8Array(size * size);
  for (let row = 0; row < size; row += 1) {
    for (let column = 0; column < size; column += 1) {
      const index = row * size + column;
      const sample = row * SHADOW_STRIDE * HEIGHTMAP_SIZE + column * SHADOW_STRIDE;
      const building = obstacles[index] - heights[sample];
      const trees = cover[sample] > 0.3 ? cover[sample] * 13 : 0;
      tops[index] = toByte(Math.max(building, trees) / TOPS_RANGE);
    }
  }
  return tops;
}

/**
 * What people and water did to the ground, for the ground and grass shaders:
 * red = height above water, green = distance to a road's edge, blue = distance to
 * paving, alpha = tree cover.
 */
export function buildSiteMap(
  heights: Float32Array,
  water: Waterways,
  town: TownSite,
  plan: TownPlan,
  roads: readonly Road[],
  cover: Float32Array,
): Uint8Array<ArrayBuffer> {
  const map = new Uint8Array(heights.length * 4);
  const roadDistance = new Float32Array(heights.length).fill(Infinity);
  for (const { points } of roads) {
    for (let i = 0; i < points.length - 1; i += 1) {
      const a = points[i];
      const b = points[i + 1];
      forEachSampleNear((a.x + b.x) / 2, (a.z + b.z) / 2, EDGE_RANGE, (index, _distance, x, z) => {
        const { distance } = distanceToSegment(x, z, a, b);
        if (distance < roadDistance[index]) roadDistance[index] = distance;
      });
    }
  }
  for (let index = 0; index < heights.length; index += 1) {
    const level = water.levels[index];
    map[index * 4] = level === NO_WATER ? 255 : toByte(0.5 + (heights[index] - level) / WET_RANGE);
    map[index * 4 + 1] = toByte(0.5 - (roadDistance[index] - ROAD_HALF_WIDTH) / EDGE_RANGE);
    map[index * 4 + 3] = toByte(cover[index]);
  }
  forEachSampleNear(town.x, town.z, town.radius + 20, (index, _distance, x, z) => {
    map[index * 4 + 2] = toByte(0.5 - distanceToPaving(plan, x, z) / EDGE_RANGE);
  });
  return map;
}

/**
 * Tops of walls and buildings, one value per sample of the long-range shadow map, so
 * the great wall throws its shadow across the town when the sun is low.
 */
export function buildObstacles(
  plan: TownPlan,
  countryHouses: readonly CountryHouse[],
): Float32Array<ArrayBuffer> {
  const size = SHADOW_MAP_SIZE;
  const spacing = SAMPLE_SPACING * SHADOW_STRIDE;
  const tops = new Float32Array(size * size).fill(NO_WATER);
  const stamp = (x: number, z: number, reach: number, topAt: (x: number, z: number) => number | null): void => {
    const left = Math.max(0, Math.ceil((x - reach + HALF) / spacing));
    const right = Math.min(size - 1, Math.floor((x + reach + HALF) / spacing));
    const upper = Math.max(0, Math.ceil((z - reach + HALF) / spacing));
    const lower = Math.min(size - 1, Math.floor((z + reach + HALF) / spacing));
    for (let row = upper; row <= lower; row += 1) {
      for (let column = left; column <= right; column += 1) {
        const top = topAt(column * spacing - HALF, row * spacing - HALF);
        const index = row * size + column;
        if (top !== null && top > tops[index]) tops[index] = top;
      }
    }
  };

  const { corners } = plan.wall;
  corners.forEach((a, i) => {
    const b = corners[(i + 1) % corners.length];
    const reach = Math.hypot(b.x - a.x, b.z - a.z) / 2 + WALL.footThickness;
    stamp((a.x + b.x) / 2, (a.z + b.z) / 2, reach, (x, z) => {
      const { distance, along } = distanceToSegment(x, z, a, b);
      return distance < WALL.thickness / 2 + 1.5 ? a.top + (b.top - a.top) * along : null;
    });
  });

  const stampBox = (at: { x: number; z: number; yaw: number }, width: number, depth: number, top: number): void => {
    const cos = Math.cos(at.yaw);
    const sin = Math.sin(at.yaw);
    stamp(at.x, at.z, Math.hypot(width, depth) / 2 + 1, (x, z) => {
      const dx = x - at.x;
      const dz = z - at.z;
      const u = Math.abs(dx * cos - dz * sin);
      const v = Math.abs(dx * sin + dz * cos);
      return u < width / 2 + 0.6 && v < depth / 2 + 0.6 ? top : null;
    });
  };
  for (const house of [...plan.houses, ...countryHouses]) {
    const type = HOUSE_TYPES[house.type];
    stampBox(house, type.width, type.depth, house.y + wallHeightOf(type) + roofHeightOf(type) * 0.6);
  }
  stampBox(plan.hall, HALL.width, HALL.depth, plan.hall.y + HALL.wallHeight + HALL.roofHeight * 0.6);
  return tops;
}
