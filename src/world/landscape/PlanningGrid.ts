import { HEIGHTMAP_SIZE, SAMPLE_SPACING } from '../TerrainGenerator';
import { REGION_SIZE } from '../WorldCoordinates';

/** The planning grid uses every fourth height sample, i.e. one point every 16 metres. */
const STRIDE = 4;
export const PLAN_SIZE = (HEIGHTMAP_SIZE - 1) / STRIDE + 1;
export const PLAN_SPACING = SAMPLE_SPACING * STRIDE;
const HALF = REGION_SIZE / 2;

/** Sixteen directions, so routes can bend gently and are not limited to 45 degree turns. */
const NEIGHBOURS: readonly (readonly [number, number, number])[] = [
  [1, 0], [-1, 0], [0, 1], [0, -1],
  [1, 1], [1, -1], [-1, 1], [-1, -1],
  [1, 2], [1, -2], [-1, 2], [-1, -2],
  [2, 1], [2, -1], [-2, 1], [-2, -1],
].map(([dx, dz]) => [dx, dz, Math.hypot(dx, dz) * PLAN_SPACING] as const);

export interface Point {
  x: number;
  z: number;
}

/** A coarse copy of the land for deciding where rivers, roads and towns go. */
export class PlanningGrid {
  readonly heights = new Float32Array(PLAN_SIZE * PLAN_SIZE);

  constructor(heights: Float32Array) {
    this.refresh(heights);
  }

  /** Reads the land again after it has been reshaped. */
  refresh(heights: Float32Array): void {
    for (let row = 0; row < PLAN_SIZE; row += 1) {
      for (let column = 0; column < PLAN_SIZE; column += 1) {
        this.heights[row * PLAN_SIZE + column] =
          heights[row * STRIDE * HEIGHTMAP_SIZE + column * STRIDE];
      }
    }
  }

  nodeAt(x: number, z: number): number {
    const limit = PLAN_SIZE - 1;
    const column = Math.min(limit, Math.max(0, Math.round((x + HALF) / PLAN_SPACING)));
    const row = Math.min(limit, Math.max(0, Math.round((z + HALF) / PLAN_SPACING)));
    return row * PLAN_SIZE + column;
  }

  pointOf(node: number): Point {
    return {
      x: (node % PLAN_SIZE) * PLAN_SPACING - HALF,
      z: Math.floor(node / PLAN_SIZE) * PLAN_SPACING - HALF,
    };
  }
}

/** Keeps the cheapest entry at the front; used by the route finder and to trace streams. */
export class PriorityQueue {
  private readonly nodes: number[] = [];
  private readonly costs: number[] = [];

  get empty(): boolean {
    return this.nodes.length === 0;
  }

  push(node: number, cost: number): void {
    let i = this.nodes.length;
    this.nodes.push(node);
    this.costs.push(cost);
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (this.costs[parent] <= cost) break;
      this.nodes[i] = this.nodes[parent];
      this.costs[i] = this.costs[parent];
      i = parent;
    }
    this.nodes[i] = node;
    this.costs[i] = cost;
  }

  pop(): { node: number; cost: number } {
    const result = { node: this.nodes[0], cost: this.costs[0] };
    const node = this.nodes.pop() as number;
    const cost = this.costs.pop() as number;
    const size = this.nodes.length;
    if (size > 0) {
      let i = 0;
      for (;;) {
        let child = i * 2 + 1;
        if (child >= size) break;
        if (child + 1 < size && this.costs[child + 1] < this.costs[child]) child += 1;
        if (this.costs[child] >= cost) break;
        this.nodes[i] = this.nodes[child];
        this.costs[i] = this.costs[child];
        i = child;
      }
      this.nodes[i] = node;
      this.costs[i] = cost;
    }
    return result;
  }
}

export interface RouteRequest {
  start: number;
  isGoal: (node: number) => boolean;
  /** Cost of one step; Infinity means the step is not allowed. */
  stepCost: (from: number, to: number, distance: number) => number;
  /** Called whenever a better way to `to` is found, so callers can carry values along. */
  onImprove?: (from: number, to: number, distance: number) => void;
}

export interface Route {
  nodes: number[];
  cost: number;
}

/** Finds the cheapest route to the nearest goal (Dijkstra's method). Null if there is none. */
export function findRoute(request: RouteRequest): Route | null {
  const count = PLAN_SIZE * PLAN_SIZE;
  const best = new Float64Array(count).fill(Infinity);
  const previous = new Int32Array(count).fill(-1);
  const done = new Uint8Array(count);
  const queue = new PriorityQueue();
  best[request.start] = 0;
  queue.push(request.start, 0);

  while (!queue.empty) {
    const { node } = queue.pop();
    if (done[node]) continue;
    done[node] = 1;
    if (request.isGoal(node)) {
      const nodes: number[] = [];
      for (let at = node; at >= 0; at = previous[at]) nodes.push(at);
      return { nodes: nodes.reverse(), cost: best[node] };
    }
    const column = node % PLAN_SIZE;
    const row = Math.floor(node / PLAN_SIZE);
    for (const [dx, dz, distance] of NEIGHBOURS) {
      const nextColumn = column + dx;
      const nextRow = row + dz;
      if (nextColumn < 0 || nextRow < 0 || nextColumn >= PLAN_SIZE || nextRow >= PLAN_SIZE) continue;
      const next = nextRow * PLAN_SIZE + nextColumn;
      if (done[next]) continue;
      const cost = best[node] + request.stepCost(node, next, distance);
      if (cost >= best[next]) continue;
      best[next] = cost;
      previous[next] = node;
      request.onImprove?.(node, next, distance);
      queue.push(next, cost);
    }
  }
  return null;
}

/** Rounds the corners of a line by repeatedly cutting them (Chaikin's method). Ends stay put. */
export function smoothLine(points: readonly Point[], passes: number): Point[] {
  let line = points.map(({ x, z }) => ({ x, z }));
  for (let pass = 0; pass < passes && line.length > 2; pass += 1) {
    const next: Point[] = [line[0]];
    for (let i = 0; i < line.length - 1; i += 1) {
      const a = line[i];
      const b = line[i + 1];
      if (i > 0) next.push({ x: a.x * 0.75 + b.x * 0.25, z: a.z * 0.75 + b.z * 0.25 });
      if (i < line.length - 2) next.push({ x: a.x * 0.25 + b.x * 0.75, z: a.z * 0.25 + b.z * 0.75 });
    }
    next.push(line[line.length - 1]);
    line = next;
  }
  return line;
}

/** Replaces a line with evenly spaced points along it. */
export function resampleLine(points: readonly Point[], spacing: number): Point[] {
  let length = 0;
  for (let i = 1; i < points.length; i += 1) {
    length += Math.hypot(points[i].x - points[i - 1].x, points[i].z - points[i - 1].z);
  }
  const steps = Math.max(1, Math.round(length / spacing));
  const result: Point[] = [{ x: points[0].x, z: points[0].z }];
  let segment = 1;
  let passed = 0;
  for (let step = 1; step < steps; step += 1) {
    const target = (step / steps) * length;
    for (;;) {
      const a = points[segment - 1];
      const b = points[segment];
      const span = Math.hypot(b.x - a.x, b.z - a.z);
      if (passed + span >= target || segment === points.length - 1) {
        const t = span > 0 ? Math.min(1, (target - passed) / span) : 0;
        result.push({ x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t });
        break;
      }
      passed += span;
      segment += 1;
    }
  }
  const last = points[points.length - 1];
  result.push({ x: last.x, z: last.z });
  return result;
}

/** A moving average over `reach` neighbours on each side. Keeps rising or falling runs in order. */
export function smoothValues(values: readonly number[], reach: number): number[] {
  return values.map((_, i) => {
    // A narrower window near the ends keeps the first and last values exact.
    const window = Math.min(reach, i, values.length - 1 - i);
    let sum = 0;
    for (let j = i - window; j <= i + window; j += 1) sum += values[j];
    return sum / (window * 2 + 1);
  });
}

/** Calls `visit` for every height sample within `radius` metres of a point. */
export function forEachSampleNear(
  x: number,
  z: number,
  radius: number,
  visit: (index: number, distance: number, sampleX: number, sampleZ: number) => void,
): void {
  const limit = HEIGHTMAP_SIZE - 1;
  const left = Math.max(0, Math.ceil((x - radius + HALF) / SAMPLE_SPACING));
  const right = Math.min(limit, Math.floor((x + radius + HALF) / SAMPLE_SPACING));
  const top = Math.max(0, Math.ceil((z - radius + HALF) / SAMPLE_SPACING));
  const bottom = Math.min(limit, Math.floor((z + radius + HALF) / SAMPLE_SPACING));
  for (let row = top; row <= bottom; row += 1) {
    const sampleZ = row * SAMPLE_SPACING - HALF;
    for (let column = left; column <= right; column += 1) {
      const sampleX = column * SAMPLE_SPACING - HALF;
      const distance = Math.hypot(sampleX - x, sampleZ - z);
      if (distance <= radius) visit(row * HEIGHTMAP_SIZE + column, distance, sampleX, sampleZ);
    }
  }
}

/** Distance from a point to a line segment, and how far along it the nearest point lies (0 to 1). */
export function distanceToSegment(
  x: number,
  z: number,
  a: Point,
  b: Point,
): { distance: number; along: number } {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const lengthSquared = dx * dx + dz * dz;
  const along =
    lengthSquared > 0
      ? Math.min(1, Math.max(0, ((x - a.x) * dx + (z - a.z) * dz) / lengthSquared))
      : 0;
  return { distance: Math.hypot(x - a.x - dx * along, z - a.z - dz * along), along };
}
