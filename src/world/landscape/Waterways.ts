import { GradientNoise, mix, smoothstep, terrace } from '../Noise';
import { HEIGHTMAP_SIZE, SAMPLE_SPACING } from '../TerrainGenerator';
import { REGION_SIZE } from '../WorldCoordinates';
import type { WorldSeed } from '../WorldSeed';
import {
  findRoute,
  forEachSampleNear,
  resampleLine,
  smoothLine,
  smoothValues,
  type PlanningGrid,
  type Point,
  type Route,
} from './PlanningGrid';
import type { TownSite } from './TownSite';

/** Marks places with no water nearby in the water level map. */
export const NO_WATER = -10_000;

/** The water level is known this far beyond the banks, so shores can be calculated exactly. */
const LEVEL_MARGIN = 22;
const RIVER_SPACING = 6;
/** The river passes this far outside the town wall. */
const TOWN_PASSAGE = 72;
/** Rivers keep at least this far from the wall. */
const TOWN_KEEP_OUT = 48;
/** How deep the river's surface lies below the surrounding ground. */
const BANK_HEIGHT = 1.5;
/** Height of each of the old river terraces beside the banks. */
const TERRACE_STEP = 2.6;

export interface Lake extends Point {
  level: number;
  /** Direction of the long side, in radians. */
  turn: number;
  longRadius: number;
  wideRadius: number;
}

export interface RiverPoint extends Point {
  /** Height of the water surface. */
  level: number;
  halfWidth: number;
  depth: number;
}

export interface Waterways {
  lake: Lake;
  river: RiverPoint[];
  /** Height of the water surface at each height sample, or NO_WATER. */
  levels: Float32Array<ArrayBuffer>;
  /** Signed distance to the lake's shore in metres: negative over the lake, positive on land. */
  lakeShoreDistance: (x: number, z: number) => number;
  /** Direction and speed of the current at each height sample: x then z, metres per second. */
  currents: Float32Array<ArrayBuffer>;
}

/** Signed distance to the lake's shore in metres: negative inside, positive outside. */
function createLakeShape(lake: Lake, seed: WorldSeed): (x: number, z: number) => number {
  const noise = new GradientNoise(seed.stream('lake/shore'));
  const cos = Math.cos(lake.turn);
  const sin = Math.sin(lake.turn);
  const small = Math.min(lake.longRadius, lake.wideRadius);
  return (x, z) => {
    const dx = x - lake.x;
    const dz = z - lake.z;
    const along = (dx * cos + dz * sin) / lake.longRadius;
    // One end is broader than the other, as where a valley opens out.
    const across = (dz * cos - dx * sin) / (lake.wideRadius * Math.max(0.3, 1 + 0.22 * along));
    // Wide bays and headlands, and smaller coves along them.
    const bays = noise.fractal(x / 260, z / 260, 3) * 0.5 + noise.sample(x / 90 + 21.3, z / 90) * 0.1;
    return (Math.sqrt(along * along + across * across) - 1 + bays) * small;
  };
}

function chooseLake(grid: PlanningGrid, town: TownSite, seed: WorldSeed): Lake {
  const random = seed.stream('lake/site');
  const size = seed.stream('lake/size');
  const long = size.range(250, 350);
  const wide = long * size.range(0.58, 0.78);
  let best: Lake | null = null;
  let bestScore = Infinity;
  const limit = REGION_SIZE / 2 - 520;
  for (let ring = 0; ring < 6; ring += 1) {
    for (let spoke = 0; spoke < 24; spoke += 1) {
      const angle = (spoke / 24) * Math.PI * 2;
      const away = town.radius + 420 + ring * 85;
      const x = town.x + Math.cos(angle) * away;
      const z = town.z + Math.sin(angle) * away;
      if (Math.abs(x) > limit || Math.abs(z) > limit) continue;
      // The long side runs across the line to the town, so the town overlooks the water.
      const turn = angle + Math.PI / 2 + random.range(-0.5, 0.5);
      const cos = Math.cos(turn);
      const sin = Math.sin(turn);
      const rim: number[] = [];
      let inside = 0;
      for (let i = 0; i < 24; i += 1) {
        const around = (i / 24) * Math.PI * 2;
        const u = Math.cos(around) * long;
        const v = Math.sin(around) * wide;
        rim.push(grid.heights[grid.nodeAt(x + u * cos - v * sin, z + u * sin + v * cos)]);
        inside += grid.heights[grid.nodeAt(x + (u * cos - v * sin) * 0.5, z + (u * sin + v * cos) * 0.5)];
      }
      rim.sort((a, b) => a - b);
      const level = Math.min(rim[5] - 0.6, town.height - 6);
      // Earth to dig out inside, plus banks to cut through or build up around the edge.
      const digging = Math.max(0, inside / 24 - level);
      const cutting = Math.max(0, rim[18] - level);
      const score = digging + cutting * 0.7 + Math.max(0, level - rim[0]) * 2 + ring * 1.5;
      if (score < bestScore) {
        bestScore = score;
        best = { x, z, level, turn, longRadius: long, wideRadius: wide };
      }
    }
  }
  if (!best) throw new Error('No place for a lake was found');
  return best;
}

function carveLake(heights: Float32Array, lake: Lake, shoreDistance: (x: number, z: number) => number): void {
  const reach = Math.max(lake.longRadius, lake.wideRadius) * 1.5 + 260;
  forEachSampleNear(lake.x, lake.z, reach, (index, _distance, x, z) => {
    const edge = shoreDistance(x, z);
    const natural = heights[index];
    if (edge < 0) {
      const depth = 0.35 + 8.5 * smoothstep(0, 95, -edge) - Math.min(0.6, natural * 0.0005);
      heights[index] = lake.level - Math.min(depth, 0.35 - edge * 0.13);
      return;
    }
    // A gentle beach at first, easing into the natural hillside further out.
    const beach = lake.level + 0.15 + edge * 0.05;
    const width = 46 + Math.abs(natural - beach) * 2.2;
    const shaped = mix(beach, natural, smoothstep(0, width, edge));
    // Where the land was lower than the lake, a low natural dam holds the water in.
    const dam = mix(lake.level + 0.25 + Math.min(1.2, edge * 0.05), natural, smoothstep(34, 150, edge));
    heights[index] = Math.max(shaped, dam);
  });
}

interface RiverLeg {
  route: Route;
  endLevel: number;
}

/** Finds a course for water that mostly runs downhill and cuts through as little land as possible. */
function planLeg(
  grid: PlanningGrid,
  from: Point,
  startLevel: number,
  isGoal: (node: number) => boolean,
  lowestLevel: number,
  town: TownSite,
): RiverLeg | null {
  const start = grid.nodeAt(from.x, from.z);
  const levels = new Float32Array(grid.heights.length);
  levels[start] = startLevel;
  const levelAfter = (node: number, next: number, distance: number): number =>
    Math.max(
      lowestLevel,
      Math.min(levels[node] - distance * 0.0012, grid.heights[next] - BANK_HEIGHT),
    );
  const route = findRoute({
    start,
    isGoal,
    stepCost: (node, next, distance) => {
      const point = grid.pointOf(next);
      const half = REGION_SIZE / 2 - 130;
      if (Math.abs(point.x) > half || Math.abs(point.z) > half) return Infinity;
      if (Math.hypot(point.x - town.x, point.z - town.z) < town.radius + TOWN_KEEP_OUT) return Infinity;
      const level = levelAfter(node, next, distance);
      const ground = grid.heights[next];
      const cut = Math.max(0, ground - BANK_HEIGHT - level);
      const raised = Math.max(0, level + BANK_HEIGHT - ground);
      const fall = Math.max(0, levels[node] - level) / distance;
      return distance * (1 + cut * cut * 0.05 + raised * 3 + fall * 4);
    },
    onImprove: (node, next, distance) => {
      levels[next] = levelAfter(node, next, distance);
    },
  });
  return route && { route, endLevel: levels[route.nodes[route.nodes.length - 1]] };
}

/** Candidate springs: damp hollows in the hills on the far side of the town from the lake. */
function findSprings(grid: PlanningGrid, flow: Float32Array, town: TownSite, lake: Lake): Point[] {
  const lakeAngle = Math.atan2(lake.z - town.z, lake.x - town.x);
  const candidates: { point: Point; score: number }[] = [];
  const limit = REGION_SIZE / 2 - 230;
  for (let node = 0; node < grid.heights.length; node += 3) {
    const point = grid.pointOf(node);
    if (Math.abs(point.x) > limit || Math.abs(point.z) > limit) continue;
    const away = Math.hypot(point.x - town.x, point.z - town.z);
    if (away < 780 || away > 1500) continue;
    const rise = grid.heights[node] - town.height;
    if (rise < 22 || rise > 125) continue;
    const angle = Math.atan2(point.z - town.z, point.x - town.x);
    const apart = Math.abs(Math.atan2(Math.sin(angle - lakeAngle), Math.cos(angle - lakeAngle)));
    if (apart < 1.6) continue;
    const column = Math.round((point.x + REGION_SIZE / 2) / SAMPLE_SPACING);
    const row = Math.round((point.z + REGION_SIZE / 2) / SAMPLE_SPACING);
    candidates.push({
      point,
      score: flow[row * HEIGHTMAP_SIZE + column] * 2 + apart * 0.25 - Math.abs(rise - 60) * 0.006,
    });
  }
  candidates.sort((a, b) => b.score - a.score);
  // Keep a few that are well apart from each other.
  const chosen: Point[] = [];
  for (const { point } of candidates) {
    if (chosen.every((other) => Math.hypot(other.x - point.x, other.z - point.z) > 320)) {
      chosen.push(point);
      if (chosen.length === 5) break;
    }
  }
  return chosen;
}

function planRiver(
  grid: PlanningGrid,
  flow: Float32Array,
  town: TownSite,
  lake: Lake,
  shoreDistance: (x: number, z: number) => number,
  seed: WorldSeed,
): RiverPoint[] {
  const lakeAngle = Math.atan2(lake.z - town.z, lake.x - town.x);
  const passage = town.radius + TOWN_PASSAGE;
  const springs = findSprings(grid, flow, town, lake);

  let best: { nodes: number[]; cost: number } | null = null;
  for (const spring of springs) {
    const springAngle = Math.atan2(spring.z - town.z, spring.x - town.x);
    const turn = Math.atan2(Math.sin(lakeAngle - springAngle), Math.cos(lakeAngle - springAngle));
    const beside = springAngle + turn * 0.55;
    const gatePoint = {
      x: town.x + Math.cos(beside) * passage,
      z: town.z + Math.sin(beside) * passage,
    };
    const gateNode = grid.nodeAt(gatePoint.x, gatePoint.z);
    const springLevel = grid.heights[grid.nodeAt(spring.x, spring.z)] - 0.8;
    const upper = planLeg(grid, spring, springLevel, (node) => node === gateNode, lake.level + 1.2, town);
    if (!upper) continue;
    const lower = planLeg(
      grid,
      gatePoint,
      upper.endLevel,
      (node) => {
        const point = grid.pointOf(node);
        return shoreDistance(point.x, point.z) < -75;
      },
      lake.level,
      town,
    );
    if (!lower) continue;
    const cost = upper.route.cost + lower.route.cost;
    if (!best || cost < best.cost) {
      best = { nodes: [...upper.route.nodes, ...lower.route.nodes.slice(1)], cost };
    }
  }
  if (!best) throw new Error('No course for a river was found');

  // Round off the planning grid, then let the river wander a little, as real ones do.
  const noise = new GradientNoise(seed.stream('river/wander'));
  const angular = resampleLine(
    smoothLine(best.nodes.map((node) => grid.pointOf(node)), 4),
    RIVER_SPACING,
  );
  // Rivers turn in wide curves, so bends are averaged over about 80 metres each way.
  const wideX = smoothValues(smoothValues(angular.map(({ x }) => x), 13), 6);
  const wideZ = smoothValues(smoothValues(angular.map(({ z }) => z), 13), 6);
  const rough = resampleLine(wideX.map((x, i) => ({ x, z: wideZ[i] })), RIVER_SPACING);
  const course = rough.map((point, i) => {
    const before = rough[Math.max(0, i - 1)];
    const after = rough[Math.min(rough.length - 1, i + 1)];
    const length = Math.hypot(after.x - before.x, after.z - before.z) || 1;
    const fromTown = Math.hypot(point.x - town.x, point.z - town.z) - town.radius;
    const sideX = -(after.z - before.z) / length;
    const sideZ = (after.x - before.x) / length;
    // On a level plain a river swings in wide loops; between hills it keeps to the valley.
    const left = grid.heights[grid.nodeAt(point.x + sideX * 45, point.z + sideZ * 45)];
    const right = grid.heights[grid.nodeAt(point.x - sideX * 45, point.z - sideZ * 45)];
    const plain = 1 - smoothstep(0.03, 0.12, Math.abs(left - right) / 90);
    const freedom =
      smoothstep(TOWN_PASSAGE, TOWN_PASSAGE + 120, fromTown) *
      smoothstep(0, 18, Math.min(i, rough.length - 1 - i));
    const along = (i * RIVER_SPACING) / 150;
    const loops = noise.sample(along / 2.6 + 5.1, -8.4) * 30 * plain;
    const shift = (noise.fractal(along, 3.7, 2) * 30 + loops) * freedom;
    return { x: point.x + sideX * shift, z: point.z + sideZ * shift };
  });
  const line = resampleLine(smoothLine(course, 2), RIVER_SPACING);

  // The surface follows the land but never rises on its way down.
  const raw: number[] = [];
  let lowest = Infinity;
  for (const point of line) {
    const inLake = shoreDistance(point.x, point.z) < 0;
    const ground = grid.heights[grid.nodeAt(point.x, point.z)];
    const wanted = inLake ? lake.level : Math.max(lake.level, ground - BANK_HEIGHT);
    lowest = Math.min(lowest, wanted);
    raw.push(lowest);
  }
  const levels = smoothValues(raw, 9);

  return line.map((point, i) => {
    const t = i / (line.length - 1);
    const steepness = (levels[Math.max(0, i - 4)] - levels[Math.min(levels.length - 1, i + 4)]) / (8 * RIVER_SPACING);
    const calm = 1 - smoothstep(0.01, 0.07, steepness);
    const width = mix(5, 10.5, smoothstep(0, 0.55, t)) * mix(0.78, 1, calm);
    return {
      ...point,
      level: Math.max(lake.level, levels[i]),
      halfWidth: width * (1 + noise.sample((i * RIVER_SPACING) / 90, 11.3) * 0.16),
      depth: mix(0.65, 2.5, smoothstep(0, 0.6, t)) * mix(0.5, 1, calm),
    };
  });
}

/**
 * How clearly a spot lies on the inside of a bend of the river, 0 to 1: the side the
 * river turns towards.
 */
function insideOfBend(river: readonly RiverPoint[], i: number, x: number, z: number): number {
  const before = river[Math.max(0, i - 4)];
  const point = river[i];
  const after = river[Math.min(river.length - 1, i + 4)];
  const inX = point.x - before.x;
  const inZ = point.z - before.z;
  const outX = after.x - point.x;
  const outZ = after.z - point.z;
  const turn = Math.atan2(inX * outZ - inZ * outX, inX * outX + inZ * outZ);
  const side = outX * (z - point.z) - outZ * (x - point.x);
  if (side * turn <= 0) return 0;
  return smoothstep(0.12, 0.35, Math.abs(turn));
}

/** Digs the river's bed and shapes its banks. */
function carveRiver(
  heights: Float32Array,
  levels: Float32Array,
  currents: Float32Array,
  river: readonly RiverPoint[],
  lake: Lake,
  shoreDistance: (x: number, z: number) => number,
): void {
  const reach = 92;
  const nearest = new Float32Array(heights.length).fill(Infinity);
  const owner = new Int32Array(heights.length).fill(-1);
  river.forEach((point, i) => {
    forEachSampleNear(point.x, point.z, reach, (index, distance) => {
      // Measured from the bank, so a wide stretch wins over a narrow one at the same distance.
      const fromBank = distance - point.halfWidth;
      if (fromBank < nearest[index]) {
        nearest[index] = fromBank;
        owner[index] = i;
      }
    });
  });

  const half = REGION_SIZE / 2;
  for (let index = 0; index < owner.length; index += 1) {
    if (owner[index] < 0) continue;
    const i = owner[index];
    const x = (index % HEIGHTMAP_SIZE) * SAMPLE_SPACING - half;
    const z = Math.floor(index / HEIGHTMAP_SIZE) * SAMPLE_SPACING - half;
    const shore = shoreDistance(x, z);
    if (shore < -25) continue;

    const point = river[i];
    const before = river[Math.max(0, i - 2)];
    const after = river[Math.min(river.length - 1, i + 2)];
    const fromBank = nearest[index];
    const natural = heights[index];
    const { level } = point;
    if (fromBank < 0) {
      const middle = Math.min(1, -fromBank / point.halfWidth);
      let bed = level - 0.3 - point.depth * Math.sqrt(middle) * 0.95;
      // On the inside of a bend the water slows down and drops gravel, which builds a bar
      // that rises just out of the water.
      const bar = insideOfBend(river, i, x, z) * (1 - smoothstep(0.2, 0.6, middle));
      if (bar > 0) bed = mix(bed, level + 0.14 - middle * 0.9, bar);
      heights[index] = shore < 0 ? Math.min(natural, bed) : bed;
    } else if (shore > 0) {
      const bank = level + 0.25 + fromBank * 0.14;
      const width = 12 + Math.abs(natural - bank) * 1.9;
      let shaped = mix(bank, natural, smoothstep(0, width, fromBank));
      // Beds the river left behind long ago remain as flat steps in the valley side.
      const terraces = 0.8 * smoothstep(8, 20, fromBank) * (1 - smoothstep(55, 88, fromBank));
      const rise = (shaped - level) / TERRACE_STEP;
      if (terraces > 0 && rise > 0.5) shaped += (terrace(rise) - rise) * TERRACE_STEP * terraces;
      const dam = mix(level + 0.35, natural, smoothstep(LEVEL_MARGIN, 84, fromBank));
      heights[index] = Math.max(shaped, dam);
    }
    if (fromBank < LEVEL_MARGIN && shore > -20) {
      levels[index] = Math.max(level, lake.level);
      const length = Math.hypot(after.x - before.x, after.z - before.z) || 1;
      const fall = Math.max(0, before.level - after.level) / length;
      const middle = Math.min(1, Math.max(0, -fromBank / point.halfWidth));
      // Water runs faster where it falls more steeply and slower along the banks.
      const speed =
        (0.55 + Math.min(2.6, Math.sqrt(fall) * 9)) *
        (0.35 + 0.65 * Math.sqrt(middle)) *
        smoothstep(-25, 12, shore);
      currents[index * 2] = ((after.x - before.x) / length) * speed;
      currents[index * 2 + 1] = ((after.z - before.z) / length) * speed;
    }
  }
}

/** Adds a lake and a river to the land. `heights` is reshaped in place. */
export function createWaterways(
  heights: Float32Array,
  flow: Float32Array,
  grid: PlanningGrid,
  town: TownSite,
  seed: WorldSeed,
): Waterways {
  const lake = chooseLake(grid, town, seed);
  const shoreDistance = createLakeShape(lake, seed);
  carveLake(heights, lake, shoreDistance);
  grid.refresh(heights);

  const levels = new Float32Array(heights.length).fill(NO_WATER);
  const currents = new Float32Array(heights.length * 2);
  const reach = Math.max(lake.longRadius, lake.wideRadius) * 1.5 + LEVEL_MARGIN;
  forEachSampleNear(lake.x, lake.z, reach, (index, _distance, x, z) => {
    if (shoreDistance(x, z) < LEVEL_MARGIN) levels[index] = lake.level;
  });

  const river = planRiver(grid, flow, town, lake, shoreDistance, seed);
  carveRiver(heights, levels, currents, river, lake, shoreDistance);
  grid.refresh(heights);
  return { lake, river, levels, lakeShoreDistance: shoreDistance, currents };
}

/** Where the river runs closest to the middle of the town. */
export function nearestRiverPoint(river: readonly RiverPoint[], to: Point): RiverPoint {
  return river.reduce((best, point) =>
    Math.hypot(point.x - to.x, point.z - to.z) < Math.hypot(best.x - to.x, best.z - to.z) ? point : best,
  );
}

/** Distance from a point to the river's bank, negative in the water. */
export function distanceToRiver(river: readonly RiverPoint[], x: number, z: number): number {
  let best = Infinity;
  for (const point of river) {
    best = Math.min(best, Math.hypot(point.x - x, point.z - z) - point.halfWidth);
  }
  return best;
}
