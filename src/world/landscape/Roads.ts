import { mix, smoothstep } from '../Noise';
import { sampleHeight } from '../TerrainGenerator';
import { REGION_SIZE } from '../WorldCoordinates';
import {
  findRoute,
  forEachSampleNear,
  resampleLine,
  smoothLine,
  smoothValues,
  type PlanningGrid,
  type Point,
} from './PlanningGrid';
import type { TownSite } from './TownSite';
import { distanceToRiver, nearestRiverPoint, type RiverPoint, type Waterways } from './Waterways';

export const ROAD_HALF_WIDTH = 2.7;
const ROAD_SPACING = 5;
/** The bridge reaches this far past the water on each side. */
const BRIDGE_OVERHANG = 8;
/** Clear height of the bridge's middle above the water. */
const BRIDGE_CLEARANCE = 3.1;

export interface RoadPoint extends Point {
  height: number;
}

export interface Road {
  name: string;
  points: RoadPoint[];
}

export interface Bridge extends Point {
  /** Direction of travel over the bridge, pointing away from the town. */
  directionX: number;
  directionZ: number;
  halfLength: number;
  halfWidth: number;
  waterLevel: number;
  riverBed: number;
  /** Height of the roadway at the town end, the middle and the far end. */
  nearHeight: number;
  middleHeight: number;
  farHeight: number;
}

export interface Gate {
  name: string;
  /** Direction from the town centre, in radians: 0 is east, positive turns south. */
  angle: number;
}

export interface RoadNetwork {
  roads: Road[];
  bridge: Bridge;
  gates: [Gate, Gate];
}

/** Steeper ground costs far more, so roads wind around hills as real ones do. */
function gradeCost(distance: number, rise: number): number {
  const grade = Math.abs(rise) / distance;
  return distance * (1 + (grade / 0.07) ** 2);
}

function planRoute(
  grid: PlanningGrid,
  from: Point,
  isGoal: (point: Point) => boolean,
  isBlocked: (point: Point) => boolean,
): Point[] | null {
  const blocked = new Int8Array(grid.heights.length).fill(-1);
  const route = findRoute({
    start: grid.nodeAt(from.x, from.z),
    isGoal: (node) => isGoal(grid.pointOf(node)),
    stepCost: (node, next, distance) => {
      if (blocked[next] < 0) blocked[next] = isBlocked(grid.pointOf(next)) ? 1 : 0;
      if (blocked[next] === 1) return Infinity;
      return gradeCost(distance, grid.heights[next] - grid.heights[node]);
    },
  });
  return route && route.nodes.map((node) => grid.pointOf(node));
}

function finishRoad(name: string, heights: Float32Array, line: Point[]): Road {
  const points = resampleLine(smoothLine(line, 3), ROAD_SPACING);
  const ground = points.map(({ x, z }) => sampleHeight(heights, x, z) ?? 0);
  // Roads smooth out the bumps of the land they cross.
  const smoothed = smoothValues(ground, 7);
  return { name, points: points.map((point, i) => ({ ...point, height: smoothed[i] })) };
}

function planBridge(heights: Float32Array, town: TownSite, river: readonly RiverPoint[]): Bridge {
  const crossing = nearestRiverPoint(river, town);
  const away = Math.hypot(crossing.x - town.x, crossing.z - town.z);
  const directionX = (crossing.x - town.x) / away;
  const directionZ = (crossing.z - town.z) / away;
  const halfLength = crossing.halfWidth + BRIDGE_OVERHANG;
  const at = (distance: number): number =>
    Math.max(
      crossing.level + 1.3,
      sampleHeight(heights, crossing.x + directionX * distance, crossing.z + directionZ * distance) ?? 0,
    );
  const nearHeight = at(-halfLength);
  const farHeight = at(halfLength);
  return {
    x: crossing.x,
    z: crossing.z,
    directionX,
    directionZ,
    halfLength,
    halfWidth: ROAD_HALF_WIDTH + 0.3,
    waterLevel: crossing.level,
    riverBed: crossing.level - crossing.depth - 0.3,
    nearHeight,
    middleHeight: Math.max(crossing.level + BRIDGE_CLEARANCE + 0.9, (nearHeight + farHeight) / 2 + 0.7),
    farHeight,
  };
}

/** Plans two roads out of the town: one over the river to far places, one to the lake. */
export function planRoads(
  heights: Float32Array,
  grid: PlanningGrid,
  town: TownSite,
  water: Waterways,
): RoadNetwork {
  const bridge = planBridge(heights, town, water.river);
  const mainAngle = Math.atan2(bridge.directionZ, bridge.directionX);
  const lakeAngle = Math.atan2(water.lake.z - town.z, water.lake.x - town.x);
  // The second gate faces the lake, unless that would put it beside the main gate.
  const apart = Math.atan2(Math.sin(lakeAngle - mainAngle), Math.cos(lakeAngle - mainAngle));
  const second = mainAngle + (Math.abs(apart) < 1.75 ? Math.sign(apart || 1) * 1.75 : apart);
  const gates: [Gate, Gate] = [
    { name: 'River Gate', angle: mainAngle },
    { name: 'Lake Gate', angle: second },
  ];

  const half = REGION_SIZE / 2;
  const nearWater = (point: Point, margin: number): boolean => {
    if (distanceToRiver(water.river, point.x, point.z) < margin) return true;
    return water.lakeShoreDistance(point.x, point.z) < margin * 0.7;
  };
  const isBlocked = (point: Point): boolean =>
    Math.abs(point.x) > half - 40 ||
    Math.abs(point.z) > half - 40 ||
    Math.hypot(point.x - town.x, point.z - town.z) < town.radius + 22 ||
    nearWater(point, 17);

  const along = (distance: number): Point => ({
    x: bridge.x + bridge.directionX * distance,
    z: bridge.z + bridge.directionZ * distance,
  });
  const gateDistance = Math.hypot(bridge.x - town.x, bridge.z - town.z) - town.radius;
  const approach = finishRoad('Bridge approach', heights, [
    along(-gateDistance - 6),
    along(-bridge.halfLength),
  ]);
  approach.points[approach.points.length - 1].height = bridge.nearHeight;

  const beyond = along(bridge.halfLength + 34);
  const farRoute = planRoute(
    grid,
    beyond,
    (point) => Math.hypot(point.x - town.x, point.z - town.z) > 1560,
    isBlocked,
  );
  const roads = [approach];
  if (farRoute) {
    const road = finishRoad('Valley road', heights, [
      along(bridge.halfLength),
      along(bridge.halfLength + 14),
      ...farRoute,
    ]);
    road.points[0].height = bridge.farHeight;
    roads.push(road);
  }

  const outside = (distance: number): Point => ({
    x: town.x + Math.cos(second) * (town.radius + distance),
    z: town.z + Math.sin(second) * (town.radius + distance),
  });
  const lakeRoute = planRoute(
    grid,
    outside(40),
    (point) => water.lakeShoreDistance(point.x, point.z) < 30,
    isBlocked,
  );
  if (lakeRoute) {
    roads.push(finishRoad('Lake road', heights, [outside(-6), outside(16), ...lakeRoute]));
  }
  return { roads, bridge, gates };
}

/** Levels a strip of ground under each road. `heights` is modified in place. */
export function carveRoads(heights: Float32Array, network: RoadNetwork, river: readonly RiverPoint[]): void {
  const reach = 26;
  const nearest = new Float32Array(heights.length).fill(Infinity);
  const wanted = new Float32Array(heights.length);
  for (const road of network.roads) {
    for (const point of road.points) {
      forEachSampleNear(point.x, point.z, reach, (index, distance) => {
        if (distance >= nearest[index]) return;
        nearest[index] = distance;
        wanted[index] = point.height;
      });
    }
  }
  const { bridge } = network;
  for (let index = 0; index < heights.length; index += 1) {
    if (nearest[index] === Infinity) continue;
    const natural = heights[index];
    const level = ROAD_HALF_WIDTH + 2.2;
    const width = 6 + Math.abs(natural - wanted[index]) * 2.4;
    heights[index] = mix(wanted[index], natural, smoothstep(0, Math.min(width, reach - level), nearest[index] - level));
  }
  // The banks under the bridge must stay clear of the raised road at both ends.
  forEachSampleNear(bridge.x, bridge.z, bridge.halfLength + 6, (index, _distance, x, z) => {
    const fromBank = distanceToRiver(river, x, z);
    if (fromBank > 5) return;
    const ceiling = bridge.waterLevel + (fromBank < 0 ? -0.35 : 0.3 + fromBank * 0.14);
    heights[index] = Math.min(heights[index], ceiling);
  });
}

/** Distance from a point to the nearest edge of a road, negative on the road. */
export function distanceToRoads(roads: readonly Road[], x: number, z: number): number {
  let best = Infinity;
  for (const { points } of roads) {
    for (const point of points) {
      const distance = Math.hypot(point.x - x, point.z - z);
      if (distance < best) best = distance;
    }
  }
  return best - ROAD_HALF_WIDTH;
}
