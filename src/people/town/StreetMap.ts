import { PriorityQueue, distanceToSegment, type Point } from '../../world/landscape/PlanningGrid';
import type { LandscapePlan } from '../../world/landscape/Landscape';
import type { Obstacles } from './Obstacles';

/** A way that people use: a street, a road or a ring around the market square. */
interface Way {
  points: readonly Point[];
  closed: boolean;
  /** Metres from the middle that people may walk aside. */
  room: number;
}

interface Link {
  from: number;
  to: number;
  length: number;
  room: number;
}

/** A spot on a street, from which a house door or a market stall is reached. */
export interface StreetSpot extends Point {
  link: number;
  /** Metres from the link's first end. */
  along: number;
}

/** A line to walk along. The arrays hold one value per corner. */
export interface Path {
  x: number[];
  z: number[];
  /** Metres walked when the corner is reached. */
  at: number[];
  /** Metres that one may walk aside on the way to the next corner. */
  room: number[];
  length: number;
}

/** Rings around the well: between it and the lamps, inside the stalls, and behind them. */
export const SQUARE_RINGS = { well: 6, market: 20.3, behind: 29 } as const;
/** People keep this far from walls and furniture. */
const CLEARANCE = 0.42;
/** Ends of streets that lie this close to another street are joined to it. */
const JOINING = 9;

const ring = (centre: Point, radius: number, count: number): Point[] =>
  Array.from({ length: count }, (_, i) => {
    const angle = (i / count) * Math.PI * 2;
    return { x: centre.x + Math.cos(angle) * radius, z: centre.z + Math.sin(angle) * radius };
  });

/** The part of a street outside the innermost ring of stalls. */
function outsideMarket(points: readonly Point[], centre: Point): Point[] {
  const away = (point: Point): number => Math.hypot(point.x - centre.x, point.z - centre.z);
  const first = points.findIndex((point) => away(point) > SQUARE_RINGS.market);
  if (first <= 0) return [...points];
  const [inside, outside] = [points[first - 1], points[first]];
  const share = (SQUARE_RINGS.market - away(inside)) / (away(outside) - away(inside));
  const edge = { x: inside.x + (outside.x - inside.x) * share, z: inside.z + (outside.z - inside.z) * share };
  return [edge, ...points.slice(first)];
}

/** All ways in and around the town, and the shortest path between any two spots on them. */
export class StreetMap {
  private readonly nodes: Point[] = [];
  private readonly links: Link[] = [];
  /** Links that meet at each node. */
  private readonly meeting: number[][] = [];
  private readonly nodeAt = new Map<string, number>();

  private readonly costs: Float64Array;
  private readonly cameBy: Int32Array;
  private readonly visited: Int32Array;
  private search = 0;

  constructor(
    plan: LandscapePlan,
    private readonly obstacles: Obstacles,
  ) {
    const ways = this.collectWays(plan);
    this.joinLooseEnds(ways);
    this.buildLinks(ways);
    this.costs = new Float64Array(this.nodes.length);
    this.cameBy = new Int32Array(this.nodes.length);
    this.visited = new Int32Array(this.nodes.length);
  }

  get size(): { corners: number; links: number } {
    return { corners: this.nodes.length, links: this.links.length };
  }

  private collectWays({ townPlan, roads, bridge }: LandscapePlan): Way[] {
    const { plaza, streets } = townPlan;
    const ways: Way[] = streets.map(({ points, closed, halfWidth }) => ({
      points: closed ? points : outsideMarket(points, plaza),
      closed,
      room: Math.min(1.5, halfWidth - 0.9),
    }));
    ways.push({ points: ring(plaza, SQUARE_RINGS.well, 16), closed: true, room: 1 });
    ways.push({ points: ring(plaza, SQUARE_RINGS.market, 32), closed: true, room: 0.5 });
    ways.push({ points: ring(plaza, SQUARE_RINGS.behind, 40), closed: true, room: 1 });
    // Straight ways across the square, between the lamps.
    for (let i = 0; i < 16; i += 1) {
      const angle = 0.2 + ((i + 0.5) / 16) * Math.PI * 2;
      const at = (radius: number): Point => ({
        x: plaza.x + Math.cos(angle) * radius,
        z: plaza.z + Math.sin(angle) * radius,
      });
      ways.push({ points: [at(SQUARE_RINGS.well - 0.3), at(SQUARE_RINGS.market + 0.4)], closed: false, room: 0.8 });
    }
    for (const { points } of roads) {
      // Nobody uses the bridge yet, because it stands above the ground that people walk on.
      let part: Point[] = [];
      const finish = (): void => {
        if (part.length > 1) ways.push({ points: part, closed: false, room: 1.5 });
        part = [];
      };
      for (const point of points) {
        if (Math.hypot(point.x - bridge.x, point.z - bridge.z) < bridge.halfLength + 6) finish();
        else part.push(point);
      }
      finish();
    }
    return ways;
  }

  private joinLooseEnds(ways: Way[]): void {
    const joins: Way[] = [];
    ways.forEach((way, index) => {
      if (way.closed) return;
      for (const end of [way.points[0], way.points[way.points.length - 1]]) {
        let best = JOINING;
        let spot: Point | null = null;
        ways.forEach((other, number) => {
          if (number === index) return;
          const count = other.closed ? other.points.length : other.points.length - 1;
          for (let i = 0; i < count; i += 1) {
            const a = other.points[i];
            const b = other.points[(i + 1) % other.points.length];
            const { distance, along } = distanceToSegment(end.x, end.z, a, b);
            if (distance >= best) continue;
            best = distance;
            spot = { x: a.x + (b.x - a.x) * along, z: a.z + (b.z - a.z) * along };
          }
        });
        if (spot && best > 0.05) joins.push({ points: [end, spot], closed: false, room: 1 });
      }
    });
    ways.push(...joins);
  }

  private node(x: number, z: number): number {
    // Corners closer together than this are the same one.
    const [column, row] = [Math.round(x / 0.4), Math.round(z / 0.4)];
    for (const i of [0, -1, 1]) {
      for (const j of [0, -1, 1]) {
        const known = this.nodeAt.get(`${column + i},${row + j}`);
        if (known !== undefined && Math.hypot(this.nodes[known].x - x, this.nodes[known].z - z) < 0.4) return known;
      }
    }
    const number = this.nodes.length;
    this.nodes.push({ x, z });
    this.meeting.push([]);
    this.nodeAt.set(`${column},${row}`, number);
    return number;
  }

  /** Cuts ways into pieces wherever they meet, and leaves out pieces that lead through something. */
  private buildLinks(ways: readonly Way[]): void {
    interface Piece {
      a: Point;
      b: Point;
      way: number;
      cuts: number[];
    }
    const pieces: Piece[] = ways.flatMap(({ points, closed }, way) =>
      points.slice(closed ? 0 : 1).map((point, i) => {
        const before = closed ? points[(i + points.length - 1) % points.length] : points[i];
        return { a: before, b: point, way, cuts: [0, 1] };
      }),
    );
    for (let i = 0; i < pieces.length; i += 1) {
      const p = pieces[i];
      const px = p.b.x - p.a.x;
      const pz = p.b.z - p.a.z;
      for (let j = i + 1; j < pieces.length; j += 1) {
        const q = pieces[j];
        if (q.way === p.way) continue;
        const qx = q.b.x - q.a.x;
        const qz = q.b.z - q.a.z;
        const cross = px * qz - pz * qx;
        if (Math.abs(cross) < 1e-9) continue;
        const dx = q.a.x - p.a.x;
        const dz = q.a.z - p.a.z;
        const t = (dx * qz - dz * qx) / cross;
        const u = (dx * pz - dz * px) / cross;
        if (t < -0.01 || t > 1.01 || u < -0.01 || u > 1.01) continue;
        p.cuts.push(Math.min(1, Math.max(0, t)));
        q.cuts.push(Math.min(1, Math.max(0, u)));
      }
    }
    for (const { a, b, way, cuts } of pieces) {
      cuts.sort((one, two) => one - two);
      const numbers = cuts.map((t) => this.node(a.x + (b.x - a.x) * t, a.z + (b.z - a.z) * t));
      for (let i = 1; i < numbers.length; i += 1) {
        if (numbers[i] !== numbers[i - 1]) this.addLink(numbers[i - 1], numbers[i], ways[way].room);
      }
    }
  }

  private addLink(from: number, to: number, room: number): void {
    const [a, b] = [this.nodes[from], this.nodes[to]];
    if (this.meeting[from].some((link) => this.links[link].from === to || this.links[link].to === to)) return;
    if (!this.obstacles.isWayFree(a.x, a.z, b.x, b.z, CLEARANCE)) return;
    const number = this.links.length;
    this.links.push({ from, to, length: Math.hypot(b.x - a.x, b.z - a.z), room });
    this.meeting[from].push(number);
    this.meeting[to].push(number);
  }

  /** A point on one of the streets, chosen by a number from 0 to 1. Longer streets are chosen more often. */
  somewhere(share: number, within: (point: Point) => boolean): StreetSpot | null {
    const usable = this.links
      .map((_, link) => link)
      .filter((link) => within(this.nodes[this.links[link].from]) && within(this.nodes[this.links[link].to]));
    const total = usable.reduce((sum, link) => sum + this.links[link].length, 0);
    let left = share * total;
    for (const link of usable) {
      const { length } = this.links[link];
      if (left <= length) return this.spotOn(link, left);
      left -= length;
    }
    return null;
  }

  private spotOn(link: number, along: number): StreetSpot {
    const { from, to, length } = this.links[link];
    const [a, b] = [this.nodes[from], this.nodes[to]];
    const t = along / length;
    return { link, along, x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t };
  }

  /** The direction of a street at a spot, and how far people may walk aside there. */
  courseAt({ link }: StreetSpot): { x: number; z: number; room: number } {
    const { from, to, length, room } = this.links[link];
    const [a, b] = [this.nodes[from], this.nodes[to]];
    return { x: (b.x - a.x) / length, z: (b.z - a.z) / length, room };
  }

  /** The closest spot on a street from which one can walk straight to a place. */
  join(x: number, z: number, reach = 45): StreetSpot | null {
    const near: { spot: StreetSpot; distance: number }[] = [];
    this.links.forEach(({ from, to, length }, link) => {
      const { distance, along } = distanceToSegment(x, z, this.nodes[from], this.nodes[to]);
      if (distance < reach) near.push({ spot: this.spotOn(link, along * length), distance });
    });
    near.sort((a, b) => a.distance - b.distance);
    return near.find(({ spot }) => this.obstacles.isWayFree(spot.x, spot.z, x, z, 0.25, 0.8))?.spot ?? null;
  }

  /** The shortest way between two spots, or null if no street connects them. */
  route(start: StreetSpot, goal: StreetSpot): Path | null {
    const path: Path = { x: [start.x], z: [start.z], at: [0], room: [], length: 0 };
    const add = (point: Point, room: number): void => {
      const last = path.x.length - 1;
      const step = Math.hypot(point.x - path.x[last], point.z - path.z[last]);
      if (step < 0.02) return;
      path.x.push(point.x);
      path.z.push(point.z);
      path.length += step;
      path.at.push(path.length);
      path.room.push(room);
    };
    const first = this.links[start.link];
    const last = this.links[goal.link];
    if (start.link === goal.link) {
      add(goal, first.room);
    } else {
      const corners = this.findCorners(start, goal);
      if (!corners) return null;
      let room = first.room;
      corners.forEach((corner, i) => {
        if (i > 0) room = this.links[this.cameBy[corner]].room;
        add(this.nodes[corner], room);
      });
      add(goal, last.room);
    }
    path.room.push(0);
    return path;
  }

  /** Dijkstra's method, starting from both ends of one link and ending at either end of another. */
  private findCorners(start: StreetSpot, goal: StreetSpot): number[] | null {
    this.search += 1;
    const { costs, cameBy, visited, search, links } = this;
    const queue = new PriorityQueue();
    const offer = (node: number, cost: number, link: number): void => {
      if (visited[node] === search && costs[node] <= cost) return;
      visited[node] = search;
      costs[node] = cost;
      cameBy[node] = link;
      queue.push(node, cost);
    };
    const first = links[start.link];
    offer(first.from, start.along, -1);
    offer(first.to, first.length - start.along, -1);
    const last = links[goal.link];
    let best = Infinity;
    let end = -1;
    while (!queue.empty) {
      const { node, cost } = queue.pop();
      if (cost >= best) break;
      if (cost > costs[node]) continue;
      const rest = node === last.from ? goal.along : node === last.to ? last.length - goal.along : Infinity;
      if (cost + rest < best) {
        best = cost + rest;
        end = node;
      }
      for (const number of this.meeting[node]) {
        const { from, to, length } = links[number];
        offer(from === node ? to : from, cost + length, number);
      }
    }
    if (end < 0) return null;
    const corners = [end];
    while (cameBy[corners[0]] >= 0) {
      const { from, to } = links[cameBy[corners[0]]];
      corners.unshift(from === corners[0] ? to : from);
    }
    return corners;
  }
}
