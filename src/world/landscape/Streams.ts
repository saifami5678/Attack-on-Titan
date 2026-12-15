import { GradientNoise, mix, smoothstep } from '../Noise';
import { HEIGHTMAP_SIZE, SAMPLE_SPACING, sampleHeight } from '../TerrainGenerator';
import { REGION_SIZE } from '../WorldCoordinates';
import type { WorldSeed } from '../WorldSeed';
import {
  PriorityQueue,
  distanceToSegment,
  forEachSampleNear,
  resampleLine,
  type PlanningGrid,
  type Point,
} from './PlanningGrid';
import type { TownSite } from './TownSite';
import { NO_WATER, distanceToRiver, type RiverPoint, type Waterways } from './Waterways';

/** At most this many streams run down from the hills. */
const MOST_STREAMS = 8;
/** Springs are tried in turn until this many have given a stream. */
const SPRINGS_TRIED = MOST_STREAMS * 2;
/** Height samples a stream may flood on its way down before its spring is given up. */
const MOST_FLOODED = 400_000;
/** Streams keep this far from the town wall. */
const TOWN_KEEP_OUT = 60;
/** Water that comes this many samples close to the region's edge would leave the region. */
const EDGE = Math.ceil(200 / SAMPLE_SPACING);
/** Springs lie at least this far apart. */
const SPRING_SPACING = 380;
/** Metres between the points that describe a stream. */
const STREAM_SPACING = 4;
/** Streams shorter than this many metres would look like stray ditches, so they are left out. */
const SHORTEST_STREAM = 120;
/** A stream cuts through the rim of a hollow no deeper than this many metres. */
const DEEPEST_CUT = 6;
/** The water level is known this far beyond a stream's banks, so its edges can be drawn exactly. */
const LEVEL_MARGIN = 5;
/**
 * How deep a stream's surface lies below the ground beside it. Gravel shows where the ground
 * is less than about half a metre above water, so this keeps the gravel to the stream's edge.
 */
const BANK_HEIGHT = 0.8;
/**
 * Half the width of every stream's bed, at least. Height samples are 4 metres apart, so a bed
 * narrower than this could fall between them and leave gaps in the water.
 */
export const STREAM_BED = 2.6;

const half = REGION_SIZE / 2;
const sampleAt = (x: number, z: number): number =>
  Math.round((z + half) / SAMPLE_SPACING) * HEIGHTMAP_SIZE + Math.round((x + half) / SAMPLE_SPACING);

/**
 * Springs: the heads of the gullies that rain carved into the hills, where the most water
 * gathers, well away from the town and the river.
 */
function findSprings(grid: PlanningGrid, flow: Float32Array, town: TownSite, water: Waterways): Point[] {
  const candidates: { point: Point; score: number }[] = [];
  const limit = half - 260;
  for (let node = 0; node < grid.heights.length; node += 1) {
    const point = grid.pointOf(node);
    if (Math.abs(point.x) > limit || Math.abs(point.z) > limit) continue;
    const wetness = flow[sampleAt(point.x, point.z)];
    if (wetness < 0.55) continue;
    const rise = grid.heights[node] - town.height;
    if (rise < 25 || rise > 420) continue;
    if (Math.hypot(point.x - town.x, point.z - town.z) < town.radius + 260) continue;
    if (water.lakeShoreDistance(point.x, point.z) < 150) continue;
    candidates.push({ point, score: wetness + Math.min(rise, 200) * 0.0008 });
  }
  candidates.sort((a, b) => b.score - a.score);
  const chosen: Point[] = [];
  for (const { point } of candidates) {
    if (chosen.length === SPRINGS_TRIED) break;
    if (distanceToRiver(water.river, point.x, point.z) < 180) continue;
    if (chosen.every((other) => Math.hypot(other.x - point.x, other.z - point.z) > SPRING_SPACING)) chosen.push(point);
  }
  return chosen;
}

/** Whether a height sample is under the water of the river or the lake. */
function isOpenWater(heights: Float32Array, levels: Float32Array, index: number): boolean {
  return levels[index] !== NO_WATER && heights[index] < levels[index];
}

const NEIGHBOURS = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
  [1, 1],
  [1, -1],
  [-1, 1],
  [-1, -1],
] as const;

/** How much the small unevenness raises or lowers the ground, at most, in metres. */
const UNEVENNESS = 0.9;
/** Metres the water moves in each step of a trace. */
const TRACE_STEP = 2;
/** Steps a trace may take before its spring is given up. */
const MOST_STEPS = 8000;
/** Steps without finding lower ground, after which the water is taken to be in a hollow. */
const STEPS_IN_HOLLOW = 6;

/** What tracing water needs to know, and working memory shared by all the traces of one world. */
interface Tracing {
  heights: Float32Array;
  levels: Float32Array;
  /** 1 at the height samples whose water level belongs to a stream. */
  streamWater: Uint8Array;
  town: TownSite;
  /** Which flood last reached each height sample. */
  reached: Int32Array;
  /** The sample each one was reached from. */
  from: Int32Array;
  /** How many floods have run, so that `reached` never needs clearing. */
  floods: number;
  /**
   * Small unevenness, in metres, that the height samples are too coarse to show: tufts,
   * stones, old roots. On nearly level ground it decides where the water goes, so streams
   * wander instead of running in ruled lines.
   */
  unevenness: (x: number, z: number) => number;
}

const pointOfSample = (index: number): Point => ({
  x: (index % HEIGHTMAP_SIZE) * SAMPLE_SPACING - half,
  z: Math.floor(index / HEIGHTMAP_SIZE) * SAMPLE_SPACING - half,
});

const nearEdge = (x: number, z: number): boolean => Math.max(Math.abs(x), Math.abs(z)) > half - EDGE * SAMPLE_SPACING;

const isInTown = (tracing: Tracing, x: number, z: number): boolean =>
  Math.hypot(x - tracing.town.x, z - tracing.town.z) < tracing.town.radius + TOWN_KEEP_OUT;

/** Whether water at a height sample has reached the river, the lake or an earlier stream. */
function reachesWater(tracing: Tracing, index: number): boolean {
  return tracing.streamWater[index] === 1 || isOpenWater(tracing.heights, tracing.levels, index);
}

/** The ground the water runs on: the height samples and the small unevenness between them. */
function surfaceAt(tracing: Tracing, x: number, z: number): number {
  return (sampleHeight(tracing.heights, x, z) ?? Infinity) + tracing.unevenness(x, z);
}

/**
 * Lets water fill the ground from one height sample, always spreading to the lowest ground
 * beside it, as a hollow fills until it spills over. Stops at open water, or once the water
 * has run over the rim and down below where it started, so that it cannot slide back into the
 * same hollow. Returns the samples from `start` to there, or null if the water would leave the
 * region or fills too large a basin.
 */
function flood(tracing: Tracing, start: number): { path: number[]; inWater: boolean } | null {
  const { heights, reached, from, unevenness } = tracing;
  tracing.floods += 1;
  const mark = tracing.floods;
  const queue = new PriorityQueue();
  const startPoint = pointOfSample(start);
  const below = heights[start] + unevenness(startPoint.x, startPoint.z) - 0.05;
  reached[start] = mark;
  from[start] = -1;
  queue.push(start, below + 0.05);
  for (let count = 0; !queue.empty && count < MOST_FLOODED; count += 1) {
    const { node, cost: surface } = queue.pop();
    const inWater = reachesWater(tracing, node);
    if (inWater || surface < below) {
      const path: number[] = [];
      for (let at = node; at >= 0; at = from[at]) path.push(at);
      return { path: path.reverse(), inWater };
    }
    const column = node % HEIGHTMAP_SIZE;
    const row = (node - column) / HEIGHTMAP_SIZE;
    if (column < EDGE || row < EDGE || column >= HEIGHTMAP_SIZE - EDGE || row >= HEIGHTMAP_SIZE - EDGE) {
      return null;
    }
    for (const [dx, dz] of NEIGHBOURS) {
      const next = (row + dz) * HEIGHTMAP_SIZE + column + dx;
      if (reached[next] === mark) continue;
      reached[next] = mark;
      const x = (column + dx) * SAMPLE_SPACING - half;
      const z = (row + dz) * SAMPLE_SPACING - half;
      if (isInTown(tracing, x, z)) continue;
      from[next] = node;
      queue.push(next, heights[next] + unevenness(x, z));
    }
  }
  return null;
}

/**
 * Follows water from a spring down the ground's own gullies, the way rain runs: straight down
 * the slope, carried a little by its own momentum. Where it is caught in a hollow it fills it
 * until it spills over, and where it would run into the town it finds a way around. Returns
 * the course from the spring to the first open water, or null if the water would leave the
 * region or must fill too large a basin.
 */
function traceWater(tracing: Tracing, spring: Point): Point[] | null {
  const course: Point[] = [];
  let x = spring.x;
  let z = spring.z;
  let headingX = 0;
  let headingZ = 0;
  let lowest = Infinity;
  let keptUpTo = 0;
  for (let step = 0; step < MOST_STEPS; step += 1) {
    if (nearEdge(x, z)) return null;
    course.push({ x, z });
    if (reachesWater(tracing, sampleAt(x, z))) return course;
    const here = surfaceAt(tracing, x, z);
    if (here < lowest - 0.02) {
      lowest = here;
      keptUpTo = course.length;
    }
    const downX = surfaceAt(tracing, x - 2, z) - surfaceAt(tracing, x + 2, z);
    const downZ = surfaceAt(tracing, x, z - 2) - surfaceAt(tracing, x, z + 2);
    const fall = Math.hypot(downX, downZ);
    const caught = course.length - keptUpTo >= STEPS_IN_HOLLOW || !(fall > 1e-4);
    const nextX = x + (headingX * 0.35 + (downX / fall) * 0.65) * TRACE_STEP;
    const nextZ = z + (headingZ * 0.35 + (downZ / fall) * 0.65) * TRACE_STEP;
    if (caught || isInTown(tracing, nextX, nextZ)) {
      // Go back to the lowest place reached, and let the water fill its way out from there.
      // The town counts as high ground, so water turned back by it runs round it.
      if (caught) course.length = keptUpTo;
      const last = course[course.length - 1];
      const filled = flood(tracing, sampleAt(last.x, last.z));
      if (!filled) return null;
      const path = filled.path.map(pointOfSample);
      course.push(...path.slice(1));
      if (filled.inWater) return course;
      const end = course[course.length - 1];
      const before = course[Math.max(0, course.length - 2)];
      const length = Math.hypot(end.x - before.x, end.z - before.z) || 1;
      headingX = (end.x - before.x) / length;
      headingZ = (end.z - before.z) / length;
      x = end.x;
      z = end.z;
      course.pop();
      lowest = Infinity;
      continue;
    }
    const length = Math.hypot(nextX - x, nextZ - z) || 1;
    headingX = (nextX - x) / length;
    headingZ = (nextZ - z) / length;
    x = x + headingX * TRACE_STEP;
    z = z + headingZ * TRACE_STEP;
  }
  return null;
}

/** Cuts out the loops of a course, where the water came back within `reach` of where it had been. */
function withoutLoops(course: readonly Point[], reach: number): Point[] {
  const result: Point[] = [];
  const closest = reach * reach;
  for (const point of course) {
    for (let i = 0; i < result.length - 2; i += 1) {
      if ((result[i].x - point.x) ** 2 + (result[i].z - point.z) ** 2 < closest) {
        result.length = i + 1;
        break;
      }
    }
    result.push(point);
  }
  return result;
}

/** Evens out the kinks of a line by averaging each point with `reach` points on either side. */
function averageLine(points: readonly Point[], reach: number): Point[] {
  return points.map((point, i) => {
    const span = Math.min(reach, i, points.length - 1 - i);
    if (span === 0) return point;
    let x = 0;
    let z = 0;
    for (let k = i - span; k <= i + span; k += 1) {
      x += points[k].x;
      z += points[k].z;
    }
    return { x: x / (span * 2 + 1), z: z / (span * 2 + 1) };
  });
}

/** Follows a stream down from its spring to the river, the lake or another stream. */
function planStream(tracing: Tracing, spring: Point, noise: GradientNoise, number: number): RiverPoint[] | null {
  const { heights, levels } = tracing;
  const traced = traceWater(tracing, spring);
  if (!traced || traced.length < 2) return null;
  // Where the water filled hollows it went to and fro between height samples; even that out.
  const even = resampleLine(withoutLoops(traced, 3), 2);
  const course = resampleLine(averageLine(averageLine(even, 4), 4), STREAM_SPACING);
  // The stream ends where it first reaches other water.
  const mouth = course.findIndex(({ x, z }) => reachesWater(tracing, sampleAt(x, z)));
  if (mouth < 0) return null;
  const end = levels[sampleAt(course[mouth].x, course[mouth].z)];

  // The surface follows the ground down and never rises, so it cuts through the rim of any
  // hollow the water had to fill. Where that would take a deep trench, the hollow would
  // really hold a pond with no outlet, so the stream begins below its rim instead.
  const banks = course.slice(0, mouth + 1).map((point) => heights[sampleAt(point.x, point.z)] - BANK_HEIGHT);
  let source = 0;
  let lowest = Infinity;
  for (let i = 0; i < banks.length; i += 1) {
    lowest = Math.min(lowest, banks[i]);
    if (banks[i] - lowest > DEEPEST_CUT) {
      source = i;
      lowest = banks[i];
    }
  }
  if (mouth - source < SHORTEST_STREAM / STREAM_SPACING) return null;
  const line = course.slice(source, mouth + 1);
  const surface: number[] = [];
  let level = Infinity;
  for (let i = 0; i < line.length; i += 1) {
    const bank = banks[source + i];
    level = Math.min(level, bank);
    // Near its mouth the stream comes down to the water it joins, but is never held up above
    // the ground it runs through.
    surface.push(Math.max(level, Math.min(end, bank + BANK_HEIGHT)));
  }
  for (let i = 1; i < surface.length; i += 1) surface[i] = Math.min(surface[i], surface[i - 1]);
  return line.map((point, i) => {
    const t = i / (line.length - 1);
    return {
      ...point,
      level: surface[i],
      halfWidth: mix(1.1, 2.4, smoothstep(0, 0.8, t)) * (1 + noise.sample(i / 14, number * 7.3) * 0.18),
      depth: mix(0.22, 0.5, t),
    };
  });
}

/**
 * The height of a stream's surface beside one of its points. It changes smoothly between
 * the points rather than in steps, which matters where a stream falls steeply.
 */
function surfaceBeside(stream: readonly RiverPoint[], owner: number, x: number, z: number): number {
  const point = stream[owner];
  let nearest = Infinity;
  let level = point.level;
  for (const other of [owner - 1, owner + 1]) {
    if (other < 0 || other >= stream.length) continue;
    const { distance, along } = distanceToSegment(x, z, point, stream[other]);
    if (distance < nearest) {
      nearest = distance;
      level = mix(point.level, stream[other].level, along);
    }
  }
  return level;
}

/** Digs a stream's bed and shapes its banks, and records its water. */
function carveStream(
  heights: Float32Array,
  levels: Float32Array,
  streamWater: Uint8Array,
  currents: Float32Array,
  stream: readonly RiverPoint[],
): void {
  const reach = 12;
  const nearest = new Map<number, { fromBank: number; owner: number }>();
  stream.forEach((point, i) => {
    forEachSampleNear(point.x, point.z, reach, (index, distance) => {
      const fromBank = distance - Math.max(point.halfWidth, STREAM_BED);
      const known = nearest.get(index);
      if (!known || fromBank < known.fromBank) nearest.set(index, { fromBank, owner: i });
    });
  });
  for (const [index, { fromBank, owner }] of nearest) {
    const point = stream[owner];
    const natural = heights[index];
    const sample = pointOfSample(index);
    const level = surfaceBeside(stream, owner, sample.x, sample.z);
    if (levels[index] !== NO_WATER) {
      // Other water keeps its own shores and its own level, but the stream's bed is cut
      // through them so that the two waters meet.
      if (fromBank < 0) {
        const middle = Math.min(1, -fromBank / Math.max(point.halfWidth, STREAM_BED));
        const surface = Math.min(level, levels[index]);
        heights[index] = Math.min(natural, surface - 0.12 - point.depth * Math.sqrt(middle));
        if (streamWater[index] === 1) levels[index] = surface;
      }
      continue;
    }
    if (fromBank < 0) {
      const middle = Math.min(1, -fromBank / Math.max(point.halfWidth, STREAM_BED));
      heights[index] = Math.min(natural, level - 0.12 - point.depth * Math.sqrt(middle));
    } else {
      const bank = level + 0.12 + fromBank * 0.25;
      const shaped = mix(bank, natural, smoothstep(0, 4 + Math.abs(natural - bank), fromBank));
      // Where the ground beside the stream is low, a low bank keeps the water in. It is whole
      // as far as the water level is known, so no water can spill past it.
      const dam = mix(level + 0.18, natural, smoothstep(LEVEL_MARGIN + 1, reach, fromBank));
      heights[index] = Math.max(shaped, dam);
    }
    if (fromBank < LEVEL_MARGIN) {
      levels[index] = level;
      streamWater[index] = 1;
      const before = stream[Math.max(0, owner - 2)];
      const after = stream[Math.min(stream.length - 1, owner + 2)];
      const length = Math.hypot(after.x - before.x, after.z - before.z) || 1;
      const fall = Math.max(0, before.level - after.level) / length;
      const middle = Math.min(1, Math.max(0, -fromBank / Math.max(point.halfWidth, STREAM_BED)));
      // Mountain streams rush; on the valley floor they slow down.
      const speed = (0.35 + Math.min(2.2, Math.sqrt(fall) * 6)) * (0.4 + 0.6 * Math.sqrt(middle));
      currents[index * 2] = ((after.x - before.x) / length) * speed;
      currents[index * 2 + 1] = ((after.z - before.z) / length) * speed;
    }
  }
}

/**
 * Lets streams run down the gullies of the hills into the river or the lake. Their water
 * is added to the river's water level and current maps, and `heights` is reshaped in place.
 */
export function createStreams(
  heights: Float32Array,
  flow: Float32Array,
  grid: PlanningGrid,
  town: TownSite,
  water: Waterways,
  seed: WorldSeed,
): RiverPoint[][] {
  const noise = new GradientNoise(seed.stream('streams/width'));
  const wander = new GradientNoise(seed.stream('streams/wander'));
  const streams: RiverPoint[][] = [];
  const tracing: Tracing = {
    heights,
    levels: water.levels,
    streamWater: new Uint8Array(HEIGHTMAP_SIZE * HEIGHTMAP_SIZE),
    town,
    reached: new Int32Array(HEIGHTMAP_SIZE * HEIGHTMAP_SIZE),
    from: new Int32Array(HEIGHTMAP_SIZE * HEIGHTMAP_SIZE),
    floods: 0,
    unevenness: (x, z) => wander.fractal(x / 70, z / 70, 3) * UNEVENNESS,
  };
  let tries = 0;
  for (const spring of findSprings(grid, flow, town, water)) {
    if (streams.length === MOST_STREAMS) break;
    tries += 1;
    const stream = planStream(tracing, spring, noise, tries);
    if (!stream) continue;
    carveStream(heights, water.levels, tracing.streamWater, water.currents, stream);
    streams.push(stream);
  }
  grid.refresh(heights);
  return streams;
}

/**
 * Where a road crosses a stream, the road dips into a shallow ford instead of damming the
 * water. Run after the roads have been laid.
 */
export function fordStreams(heights: Float32Array, streams: readonly (readonly RiverPoint[])[]): void {
  for (const stream of streams) {
    for (const point of stream) {
      forEachSampleNear(point.x, point.z, Math.max(point.halfWidth, STREAM_BED), (index) => {
        heights[index] = Math.min(heights[index], point.level - 0.1);
      });
    }
  }
}
