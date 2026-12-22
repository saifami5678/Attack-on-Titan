import { readSite } from '../world/GroundRules';
import { HOUSE_TYPES } from '../world/landscape/HouseTypes';
import type { LandscapePlan } from '../world/landscape/Landscape';
import { sampleHeight, sampleSlopeDegrees } from '../world/TerrainGenerator';
import { sampleWaterLevel } from '../world/WaterGeometry';
import { REGION_SIZE } from '../world/WorldCoordinates';
import type { SeededRandom } from '../world/WorldSeed';
import { GATE_ROOM, WallShape } from './WallShape';

/** Metres per side of one square of the map that Titans find their way on. */
export const CELL = 16;
const CELLS = REGION_SIZE / CELL;
/** Titans keep this far from the edge of the region, where the land fades into the distance. */
export const EDGE = 160;
/** Steeper than this, in degrees, a Titan does not climb. Measured over a giant's stride. */
const STEEPEST = 36;
const SLOPE_REACH = 8;
/** Deeper than this, in metres, a Titan does not wade. */
const DEEPEST = 2.2;
/** Denser than this, Titans go round a forest rather than through it; lighter woods only slow them. */
const THICKEST = 0.95;
/** Squares this close to the middle of the wall are left out; the last metres are walked straight. */
const WALL_ROOM = 26;
/** Points tested in each square, around its middle. */
const PROBES = [
  [0, 0],
  [-5, -5],
  [5, -5],
  [-5, 5],
  [5, 5],
] as const;

export interface TitanGround {
  heights: Float32Array;
  waterLevels: Float32Array;
  siteMap: Uint8Array;
}

export interface Way {
  x: number[];
  z: number[];
}

/** A small binary heap of square numbers, ordered by a cost. */
class Queue {
  private readonly items: number[] = [];
  private readonly costs: number[] = [];

  get size(): number {
    return this.items.length;
  }

  clear(): void {
    this.items.length = 0;
    this.costs.length = 0;
  }

  push(item: number, cost: number): void {
    const { items, costs } = this;
    let i = items.length;
    items.push(item);
    costs.push(cost);
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (costs[parent] <= cost) break;
      items[i] = items[parent];
      costs[i] = costs[parent];
      i = parent;
    }
    items[i] = item;
    costs[i] = cost;
  }

  pop(): number {
    const { items, costs } = this;
    const top = items[0];
    const lastItem = items.pop() as number;
    const lastCost = costs.pop() as number;
    if (items.length === 0) return top;
    let i = 0;
    for (;;) {
      const left = i * 2 + 1;
      if (left >= items.length) break;
      const right = left + 1;
      const child = right < items.length && costs[right] < costs[left] ? right : left;
      if (costs[child] >= lastCost) break;
      items[i] = items[child];
      costs[i] = costs[child];
      i = child;
    }
    items[i] = lastItem;
    costs[i] = lastCost;
    return top;
  }
}

/**
 * Where Titans can walk: a coarse map of the land outside the town. Steep slopes, deep
 * water, thick forest, farm buildings, the town and the space before its gates are left
 * out, and the effort of crossing light woods and slopes makes Titans prefer open meadows.
 */
export class TitanLand {
  readonly wall: WallShape;
  /** Effort of crossing each square; 0 where Titans cannot go. */
  private readonly effort: Uint8Array;
  // Kept between searches, so that finding a way creates little garbage.
  private readonly spent = new Float32Array(CELLS * CELLS);
  private readonly came = new Int32Array(CELLS * CELLS);
  private readonly visited = new Uint32Array(CELLS * CELLS);
  private search = 0;
  private readonly queue = new Queue();

  constructor(
    private readonly ground: TitanGround,
    plan: LandscapePlan,
  ) {
    this.wall = new WallShape(plan.townPlan.wall);
    this.effort = new Uint8Array(CELLS * CELLS);
    const houses = plan.countryHouses.map((house) => {
      const { width, depth } = HOUSE_TYPES[house.type];
      return { x: house.x, z: house.z, room: Math.hypot(width, depth) / 2 + 5 + CELL / 2 };
    });
    const { middle } = this.wall;
    let reach = 0;
    for (const { x, z } of plan.townPlan.wall.corners) reach = Math.max(reach, Math.hypot(x - middle.x, z - middle.z));
    for (let row = 0; row < CELLS; row += 1) {
      for (let column = 0; column < CELLS; column += 1) {
        const x = (column + 0.5) * CELL - REGION_SIZE / 2;
        const z = (row + 0.5) * CELL - REGION_SIZE / 2;
        // The wall is only measured where it could be near.
        const nearTown = Math.hypot(x - middle.x, z - middle.z) < reach + WALL_ROOM + CELL;
        this.effort[row * CELLS + column] = this.judge(x, z, nearTown, houses);
      }
    }
    this.keepLargestArea();
  }

  /**
   * Closes the small pockets of open land that no way leads out of, such as a meadow
   * between cliffs, so that every open square can be reached from every other.
   */
  private keepLargestArea(): void {
    const { effort } = this;
    const area = new Int32Array(effort.length).fill(-1);
    const sizes: number[] = [];
    const stack: number[] = [];
    for (let first = 0; first < effort.length; first += 1) {
      if (effort[first] === 0 || area[first] >= 0) continue;
      const id = sizes.length;
      let size = 0;
      area[first] = id;
      stack.push(first);
      while (stack.length > 0) {
        const cell = stack.pop() as number;
        size += 1;
        const column = cell % CELLS;
        const neighbours = [column > 0 ? cell - 1 : -1, column < CELLS - 1 ? cell + 1 : -1, cell - CELLS, cell + CELLS];
        for (const next of neighbours) {
          if (next < 0 || next >= effort.length || effort[next] === 0 || area[next] >= 0) continue;
          area[next] = id;
          stack.push(next);
        }
      }
      sizes.push(size);
    }
    const largest = sizes.indexOf(Math.max(0, ...sizes));
    for (let cell = 0; cell < effort.length; cell += 1) if (area[cell] !== largest) effort[cell] = 0;
  }

  groundAt(x: number, z: number): number {
    return sampleHeight(this.ground.heights, x, z) ?? 0;
  }

  /** How densely trees cover a spot, 0 to 1. */
  canopyAt(x: number, z: number): number {
    return readSite(this.ground.siteMap, x, z).canopy;
  }

  private judge(x: number, z: number, nearTown: boolean, houses: { x: number; z: number; room: number }[]): number {
    const half = REGION_SIZE / 2 - EDGE;
    if (Math.abs(x) > half || Math.abs(z) > half) return 0;
    if (nearTown && this.wall.outsideBy(x, z) < WALL_ROOM) return 0;
    if (this.wall.gateDistance(x, z) < GATE_ROOM) return 0;
    for (const house of houses) if (Math.abs(x - house.x) < house.room && Math.abs(z - house.z) < house.room) return 0;
    let steepest = 0;
    let deepest = 0;
    let canopy = 0;
    for (const [dx, dz] of PROBES) {
      const slope = sampleSlopeDegrees(this.ground.heights, x + dx, z + dz, SLOPE_REACH) ?? 90;
      steepest = Math.max(steepest, slope);
      const water = sampleWaterLevel(this.ground.waterLevels, x + dx, z + dz);
      if (water !== null) deepest = Math.max(deepest, water - this.groundAt(x + dx, z + dz));
      canopy += readSite(this.ground.siteMap, x + dx, z + dz).canopy / PROBES.length;
    }
    if (steepest > STEEPEST || deepest > DEEPEST || canopy > THICKEST) return 0;
    return Math.min(255, Math.round(1 + steepest / 6 + canopy * 12 + Math.max(0, deepest) * 3));
  }

  private cellOf(x: number, z: number): number {
    const column = Math.floor((x + REGION_SIZE / 2) / CELL);
    const row = Math.floor((z + REGION_SIZE / 2) / CELL);
    if (column < 0 || row < 0 || column >= CELLS || row >= CELLS) return -1;
    return row * CELLS + column;
  }

  private middleOf(cell: number): { x: number; z: number } {
    return {
      x: ((cell % CELLS) + 0.5) * CELL - REGION_SIZE / 2,
      z: (Math.floor(cell / CELLS) + 0.5) * CELL - REGION_SIZE / 2,
    };
  }

  /** Whether a Titan may stand here. */
  isOpen(x: number, z: number): boolean {
    const cell = this.cellOf(x, z);
    return cell >= 0 && this.effort[cell] > 0;
  }

  /** Whether the straight line between two points crosses only open squares. */
  isClear(ax: number, az: number, bx: number, bz: number): boolean {
    const length = Math.hypot(bx - ax, bz - az);
    const steps = Math.max(1, Math.ceil(length / (CELL / 2)));
    for (let i = 0; i <= steps; i += 1) {
      if (!this.isOpen(ax + ((bx - ax) * i) / steps, az + ((bz - az) * i) / steps)) return false;
    }
    return true;
  }

  /**
   * The easiest way from one point to another over open squares, straightened where the
   * land allows; null if there is none. Searches at most `limit` squares.
   */
  route(fromX: number, fromZ: number, toX: number, toZ: number, limit = 30_000): Way | null {
    const start = this.nearestOpen(fromX, fromZ);
    const goal = this.nearestOpen(toX, toZ);
    if (start < 0 || goal < 0) return null;
    const { effort, spent, came, visited, queue } = this;
    this.search += 1;
    const search = this.search;
    const goalColumn = goal % CELLS;
    const goalRow = Math.floor(goal / CELLS);
    const guess = (cell: number): number => Math.hypot((cell % CELLS) - goalColumn, Math.floor(cell / CELLS) - goalRow);
    queue.clear();
    visited[start] = search;
    spent[start] = 0;
    came[start] = -1;
    queue.push(start, guess(start));
    let searched = 0;
    let found = false;
    while (queue.size > 0 && searched < limit) {
      const cell = queue.pop();
      if (cell === goal) {
        found = true;
        break;
      }
      searched += 1;
      const column = cell % CELLS;
      const row = Math.floor(cell / CELLS);
      const so = spent[cell];
      for (let dz = -1; dz <= 1; dz += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          if (dx === 0 && dz === 0) continue;
          const c = column + dx;
          const r = row + dz;
          if (c < 0 || r < 0 || c >= CELLS || r >= CELLS) continue;
          const next = r * CELLS + c;
          if (effort[next] === 0) continue;
          // No cutting corners past squares that are closed.
          if (dx !== 0 && dz !== 0 && (effort[row * CELLS + c] === 0 || effort[r * CELLS + column] === 0)) continue;
          const cost = so + (dx !== 0 && dz !== 0 ? Math.SQRT2 : 1) * effort[next];
          if (visited[next] === search && cost >= spent[next]) continue;
          visited[next] = search;
          spent[next] = cost;
          came[next] = cell;
          queue.push(next, cost + guess(next));
        }
      }
    }
    if (!found) return null;
    const cells: number[] = [goal];
    while (cells[cells.length - 1] !== start) cells.push(came[cells[cells.length - 1]]);
    cells.reverse();
    const points = cells.map((cell) => this.middleOf(cell));
    points[0] = { x: fromX, z: fromZ };
    if (this.isOpen(toX, toZ)) points[points.length - 1] = { x: toX, z: toZ };
    // Straighten: skip every point that can be reached in a straight line.
    const way: Way = { x: [points[0].x], z: [points[0].z] };
    let at = 0;
    while (at < points.length - 1) {
      let far = Math.min(points.length - 1, at + 40);
      while (far > at + 1 && !this.isClear(points[at].x, points[at].z, points[far].x, points[far].z)) far -= 1;
      way.x.push(points[far].x);
      way.z.push(points[far].z);
      at = far;
    }
    return way;
  }

  /** The open square nearest to a point, searching a few squares around it; -1 if none. */
  private nearestOpen(x: number, z: number): number {
    const cell = this.cellOf(x, z);
    if (cell >= 0 && this.effort[cell] > 0) return cell;
    const column = Math.floor((x + REGION_SIZE / 2) / CELL);
    const row = Math.floor((z + REGION_SIZE / 2) / CELL);
    let best = -1;
    let bestDistance = Infinity;
    for (let dz = -5; dz <= 5; dz += 1) {
      for (let dx = -5; dx <= 5; dx += 1) {
        const c = column + dx;
        const r = row + dz;
        if (c < 0 || r < 0 || c >= CELLS || r >= CELLS || this.effort[r * CELLS + c] === 0) continue;
        const distance = dx * dx + dz * dz;
        if (distance < bestDistance) {
          bestDistance = distance;
          best = r * CELLS + c;
        }
      }
    }
    return best;
  }

  /** A random open spot that passes a test, or null after many tries. */
  somewhere(random: SeededRandom, test: (x: number, z: number) => boolean = () => true): { x: number; z: number } | null {
    for (let attempt = 0; attempt < 400; attempt += 1) {
      const x = (random.next() - 0.5) * (REGION_SIZE - 2 * EDGE);
      const z = (random.next() - 0.5) * (REGION_SIZE - 2 * EDGE);
      if (this.isOpen(x, z) && test(x, z)) return { x, z };
    }
    return null;
  }

  /** A random open spot within a ring around a point that passes a test, or null. */
  near(
    random: SeededRandom,
    x: number,
    z: number,
    nearest: number,
    furthest: number,
    test: (x: number, z: number) => boolean = () => true,
  ): { x: number; z: number } | null {
    for (let attempt = 0; attempt < 60; attempt += 1) {
      const angle = random.range(-Math.PI, Math.PI);
      const distance = random.range(nearest, furthest);
      const px = x + Math.sin(angle) * distance;
      const pz = z + Math.cos(angle) * distance;
      if (this.isOpen(px, pz) && test(px, pz)) return { x: px, z: pz };
    }
    return null;
  }

  /** Share of the region's squares that Titans can walk on. */
  get openShare(): number {
    let open = 0;
    for (const effort of this.effort) if (effort > 0) open += 1;
    return open / this.effort.length;
  }
}
