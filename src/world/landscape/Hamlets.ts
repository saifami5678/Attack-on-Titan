import { mix, smoothstep } from '../Noise';
import { sampleHeight, sampleSlopeDegrees } from '../TerrainGenerator';
import type { WorldSeed } from '../WorldSeed';
import { COUNTRY_TYPES, HOUSE_TYPES } from './HouseTypes';
import { forEachSampleNear } from './PlanningGrid';
import { ROAD_HALF_WIDTH, distanceToRoads, type RoadNetwork } from './Roads';
import type { Placement } from './TownPlan';
import type { TownSite } from './TownSite';
import { NO_WATER, distanceToRiver, type Waterways } from './Waterways';

export type CountryHouse = Placement & { type: number; variety: number };

/** Where along the long roads, in metres from their start, small groups of houses stand. */
const VALLEY_STOPS = [210, 640, 1150] as const;
const HOUSES_PER_HAMLET = 7;

/**
 * Places a few farms and cottages beside the roads outside the town and levels a small
 * pad of ground under each. `heights` is modified in place.
 */
export function placeHamlets(
  heights: Float32Array,
  network: RoadNetwork,
  town: TownSite,
  water: Waterways,
  seed: WorldSeed,
): CountryHouse[] {
  const random = seed.stream('hamlets');
  const placed: CountryHouse[] = [];

  const tryPlace = (x: number, z: number, yaw: number, type: number): boolean => {
    const { width, depth } = HOUSE_TYPES[type];
    const radius = Math.hypot(width, depth) / 2;
    if (Math.hypot(x - town.x, z - town.z) < town.radius + 34) return false;
    if (distanceToRiver(water.river, x, z) < radius + 9) return false;
    if (distanceToRoads(network.roads, x, z) < depth / 2 + 0.8) return false;
    if (placed.some((other) => Math.hypot(other.x - x, other.z - z) < radius + 12)) return false;
    const slope = sampleSlopeDegrees(heights, x, z, 9);
    const ground = sampleHeight(heights, x, z);
    if (slope === null || ground === null || slope > 9) return false;
    let wet = false;
    forEachSampleNear(x, z, radius + 8, (index) => {
      if (water.levels[index] !== NO_WATER && heights[index] < water.levels[index] + 0.5) wet = true;
    });
    if (wet) return false;

    forEachSampleNear(x, z, radius + 14, (index, distance) => {
      heights[index] = mix(ground, heights[index], smoothstep(radius + 1, radius + 13, distance));
    });
    placed.push({ x, z, y: ground, yaw, type, variety: random.next() });
    return true;
  };

  for (const road of network.roads) {
    if (road.points.length < 30) continue;
    const spacing = Math.hypot(
      road.points[1].x - road.points[0].x,
      road.points[1].z - road.points[0].z,
    );
    const length = spacing * (road.points.length - 1);
    const stops = road.name === 'Lake road' ? [length - 70] : VALLEY_STOPS.filter((at) => at < length - 60);
    for (const stop of stops) {
      let built = 0;
      for (let attempt = 0; attempt < 40 && built < HOUSES_PER_HAMLET; attempt += 1) {
        const at = Math.round((stop + random.range(-75, 75)) / spacing);
        if (at < 1 || at > road.points.length - 2) continue;
        const point = road.points[at];
        const next = road.points[at + 1];
        const step = Math.hypot(next.x - point.x, next.z - point.z) || 1;
        const side = random.next() < 0.5 ? 1 : -1;
        const outX = ((next.z - point.z) / step) * side;
        const outZ = (-(next.x - point.x) / step) * side;
        const type = COUNTRY_TYPES[random.integer(COUNTRY_TYPES.length)];
        const offset = ROAD_HALF_WIDTH + HOUSE_TYPES[type].depth / 2 + random.range(3, 11);
        const yaw = Math.atan2(-outX, -outZ) + random.range(-0.22, 0.22);
        if (tryPlace(point.x + outX * offset, point.z + outZ * offset, yaw, type)) built += 1;
      }
    }
  }
  return placed;
}
