import { GradientNoise } from '../Noise';
import { sampleHeight } from '../TerrainGenerator';
import type { SeededRandom, WorldSeed } from '../WorldSeed';
import {
  HALL,
  HOUSE_TYPES,
  TOWN_CENTRE_TYPES,
  TOWN_EDGE_TYPES,
  TOWN_MIDDLE_TYPES,
} from './HouseTypes';
import { distanceToSegment, type Point } from './PlanningGrid';
import type { Gate } from './Roads';
import type { TownSite } from './TownSite';

/** Measurements of the great wall around the town. */
export const WALL = {
  /** Height of the walkway above the ground. */
  height: 40,
  /** Thickness at the walkway; the foot is wider. */
  thickness: 7,
  footThickness: 10.4,
  parapetHeight: 1.25,
  gateWidth: 9,
  gateHeight: 16,
  towerRadius: 6.6,
  towerRise: 5.5,
  stairWidth: 2.6,
  /** Horizontal length of a staircase divided by its height. */
  stairRun: 1.36,
} as const;

/** Half the opening angle of a gate's wall section as seen from the town centre. */
const GATE_HALF_ANGLE = 0.083;
const PLAZA_RADIUS = 34;

export interface WallCorner extends Point {
  ground: number;
  /** Height of the walkway. */
  top: number;
}

export interface WallGate {
  name: string;
  /** The gate lies in the section from this corner to the next. */
  section: number;
}

export interface TownWall {
  /** In order around the town. Section i runs from corner i to corner i + 1. */
  corners: WallCorner[];
  gates: WallGate[];
  /** Sections that have a staircase on their inner side. */
  stairSections: number[];
}

export interface Street {
  points: Point[];
  halfWidth: number;
  closed: boolean;
  /** Houses on both sides, or only on the right when walking along the points. */
  houses: 'both' | 'right';
}

export interface Placement extends Point {
  y: number;
  yaw: number;
}

export interface TownPlan {
  wall: TownWall;
  plaza: Point & { radius: number };
  hall: Placement;
  well: Placement;
  streets: Street[];
  houses: (Placement & { type: number; variety: number })[];
  lamps: Placement[];
  yardTrees: Point[];
}

interface Box {
  x: number;
  z: number;
  halfWidth: number;
  halfDepth: number;
  cos: number;
  sin: number;
}

/** A footprint on the ground. Yaw 0 faces +Z. */
function createBox(x: number, z: number, width: number, depth: number, yaw: number): Box {
  return { x, z, halfWidth: width / 2, halfDepth: depth / 2, cos: Math.cos(yaw), sin: Math.sin(yaw) };
}

function boxPoint(box: Box, u: number, v: number): Point {
  const x = u * box.halfWidth;
  const z = v * box.halfDepth;
  return { x: box.x + x * box.cos + z * box.sin, z: box.z - x * box.sin + z * box.cos };
}

/** True if two footprints overlap: they do unless some direction separates them. */
function boxesOverlap(a: Box, b: Box): boolean {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  for (const box of [a, b]) {
    for (const [axisX, axisZ] of [[box.cos, -box.sin], [box.sin, box.cos]]) {
      const reach = (other: Box): number =>
        other.halfWidth * Math.abs(other.cos * axisX - other.sin * axisZ) +
        other.halfDepth * Math.abs(other.sin * axisX + other.cos * axisZ);
      if (Math.abs(dx * axisX + dz * axisZ) > reach(a) + reach(b)) return false;
    }
  }
  return true;
}

/** Remembers which ground is taken. Looks only at nearby footprints, so it stays quick. */
class Footprints {
  private readonly cells = new Map<string, Box[]>();
  private readonly cellSize = 30;

  private *keysAround(box: Box): Generator<string> {
    const reach = Math.hypot(box.halfWidth, box.halfDepth);
    const size = this.cellSize;
    for (let i = Math.floor((box.x - reach) / size); i <= Math.floor((box.x + reach) / size); i += 1) {
      for (let j = Math.floor((box.z - reach) / size); j <= Math.floor((box.z + reach) / size); j += 1) {
        yield `${i},${j}`;
      }
    }
  }

  isFree(box: Box): boolean {
    for (const key of this.keysAround(box)) {
      if (this.cells.get(key)?.some((other) => boxesOverlap(box, other))) return false;
    }
    return true;
  }

  add(box: Box): void {
    for (const key of this.keysAround(box)) {
      const list = this.cells.get(key);
      if (list) list.push(box);
      else this.cells.set(key, [box]);
    }
  }
}

function planWall(
  heights: Float32Array,
  site: TownSite,
  gates: readonly [Gate, Gate],
  random: SeededRandom,
): TownWall {
  const turn = Math.PI * 2;
  const wrap = (angle: number): number => ((angle % turn) + turn) % turn;
  const [first, second] = gates;
  const between = wrap(second.angle - first.angle);

  const angles: number[] = [];
  const gateSections: WallGate[] = [];
  const addGate = (gate: Gate, angle: number): void => {
    gateSections.push({ name: gate.name, section: angles.length });
    angles.push(angle - GATE_HALF_ANGLE, angle + GATE_HALF_ANGLE);
  };
  /** Fills the arc between two gates with sections of roughly equal length. */
  const fill = (from: number, to: number): void => {
    const count = Math.max(2, Math.round((to - from) / 0.4));
    for (let i = 1; i < count; i += 1) {
      const even = from + ((to - from) * i) / count;
      angles.push(even + random.range(-0.18, 0.18) * ((to - from) / count));
    }
  };
  addGate(first, first.angle);
  fill(first.angle + GATE_HALF_ANGLE, first.angle + between - GATE_HALF_ANGLE);
  addGate(second, first.angle + between);
  fill(first.angle + between + GATE_HALF_ANGLE, first.angle + turn - GATE_HALF_ANGLE);

  const isGateCorner = (i: number): boolean =>
    gateSections.some(({ section }) => i === section || i === section + 1);
  const corners = angles.map((angle, i) => {
    // Gate sections keep the exact radius, so roads meet them squarely.
    const radius = isGateCorner(i)
      ? site.radius / Math.cos(GATE_HALF_ANGLE)
      : site.radius * random.range(0.94, 1.05);
    const x = site.x + Math.cos(angle) * radius;
    const z = site.z + Math.sin(angle) * radius;
    const ground = sampleHeight(heights, x, z) ?? site.height;
    return { x, z, ground, top: 0 };
  });
  corners.forEach((corner, i) => {
    const before = corners[(i + corners.length - 1) % corners.length];
    const after = corners[(i + 1) % corners.length];
    corner.top = Math.max(corner.ground, (before.ground + corner.ground + after.ground) / 3) + WALL.height;
  });

  // A staircase goes on the longest of the three sections after each gate: one flight
  // to the top of so tall a wall needs about 60 m.
  const lengthOf = (i: number): number => {
    const a = corners[i];
    const b = corners[(i + 1) % corners.length];
    return Math.hypot(b.x - a.x, b.z - a.z);
  };
  const stairSections: number[] = [];
  for (const { section } of gateSections) {
    let best = -1;
    for (let step = 1; step <= 3; step += 1) {
      const candidate = (section + step) % corners.length;
      if (gateSections.some((gate) => gate.section === candidate) || stairSections.includes(candidate)) continue;
      if (best < 0 || lengthOf(candidate) > lengthOf(best)) best = candidate;
    }
    if (best >= 0) stairSections.push(best);
  }
  return { corners, gates: gateSections, stairSections };
}

/** Distance from the town centre to the middle of the wall in a given direction. */
function wallRadiusAt(wall: TownWall, site: TownSite, angle: number): number {
  const dirX = Math.cos(angle);
  const dirZ = Math.sin(angle);
  for (let i = 0; i < wall.corners.length; i += 1) {
    const a = wall.corners[i];
    const b = wall.corners[(i + 1) % wall.corners.length];
    const ax = a.x - site.x;
    const az = a.z - site.z;
    const ex = b.x - a.x;
    const ez = b.z - a.z;
    const cross = dirX * ez - dirZ * ex;
    if (Math.abs(cross) < 1e-9) continue;
    const distance = (ax * ez - az * ex) / cross;
    const along = (ax * dirZ - az * dirX) / cross;
    if (distance > 0 && along >= -1e-6 && along <= 1 + 1e-6) return distance;
  }
  return site.radius;
}

function planStreets(
  site: TownSite,
  wall: TownWall,
  gates: readonly [Gate, Gate],
  plaza: Point,
  seed: WorldSeed,
): Street[] {
  const noise = new GradientNoise(seed.stream('town/streets'));
  const polar = (angle: number, radius: number): Point => ({
    x: site.x + Math.cos(angle) * radius,
    z: site.z + Math.sin(angle) * radius,
  });
  const streets: Street[] = [];

  const radial = (angle: number, outer: number, halfWidth: number, bend: number): void => {
    const points: Point[] = [];
    const end = polar(angle, outer);
    for (let i = 0; i <= 14; i += 1) {
      const t = i / 14;
      const sway = Math.sin(t * Math.PI) * bend * (0.5 + noise.sample(t * 2.4, angle * 3) * 1.6);
      points.push({
        x: plaza.x + (end.x - plaza.x) * t - Math.sin(angle) * sway,
        z: plaza.z + (end.z - plaza.z) * t + Math.cos(angle) * sway,
      });
    }
    streets.push({ points, halfWidth, closed: false, houses: 'both' });
  };
  for (const gate of gates) radial(gate.angle, site.radius + 6, 4.2, 9);

  const lane = 17;
  const spokes = 13;
  for (let i = 0; i < spokes; i += 1) {
    const angle = gates[0].angle + ((i + 0.5) / spokes) * Math.PI * 2 + noise.sample(i * 1.7, 4.4) * 0.14;
    const clash = gates.some((gate) => {
      const apart = Math.atan2(Math.sin(angle - gate.angle), Math.cos(angle - gate.angle));
      return Math.abs(apart) < 0.4;
    });
    if (!clash) radial(angle, wallRadiusAt(wall, site, angle) - lane, 2.7, 14 * (i % 2 === 0 ? 1 : -1));
  }

  const ring = (fraction: number, halfWidth: number): void => {
    const points: Point[] = [];
    for (let i = 0; i < 64; i += 1) {
      const angle = (i / 64) * Math.PI * 2;
      const wobble =
        noise.fractal(Math.cos(angle) * 2.1 + fraction * 9, Math.sin(angle) * 2.1, 2) * 0.1;
      points.push(polar(angle, (wallRadiusAt(wall, site, angle) - lane) * (fraction + wobble)));
    }
    streets.push({ points, halfWidth, closed: true, houses: 'both' });
  };
  ring(0.32, 3);
  ring(0.49, 2.7);
  ring(0.66, 2.7);
  ring(0.83, 2.7);

  // A lane follows the foot of the wall, with houses on the town side only.
  const wallLane: Point[] = [];
  for (let i = 0; i < 72; i += 1) {
    const angle = (i / 72) * Math.PI * 2;
    wallLane.push(polar(angle, wallRadiusAt(wall, site, angle) - lane + 3));
  }
  streets.push({ points: wallLane, halfWidth: 3.2, closed: true, houses: 'right' });
  return streets;
}

/** Distance from a point to the edge of the nearest street or the square; negative on paving. */
export function distanceToPaving(plan: Pick<TownPlan, 'streets' | 'plaza'>, x: number, z: number): number {
  let best = Math.hypot(x - plan.plaza.x, z - plan.plaza.z) - plan.plaza.radius;
  for (const { points, halfWidth, closed } of plan.streets) {
    const count = closed ? points.length : points.length - 1;
    for (let i = 0; i < count; i += 1) {
      const { distance } = distanceToSegment(x, z, points[i], points[(i + 1) % points.length]);
      if (distance - halfWidth < best) best = distance - halfWidth;
    }
  }
  return best;
}

/** Lays out the whole town inside its wall. The same seed always gives the same town. */
export function planTown(
  heights: Float32Array,
  site: TownSite,
  gates: readonly [Gate, Gate],
  seed: WorldSeed,
): TownPlan {
  const random = seed.stream('town/layout');
  const wall = planWall(heights, site, gates, random);
  const plaza = { x: site.x, z: site.z, radius: PLAZA_RADIUS };
  const streets = planStreets(site, wall, gates, plaza, seed);
  const groundAt = (x: number, z: number): number => sampleHeight(heights, x, z) ?? site.height;

  const taken = new Footprints();
  // The hall stands opposite the gates, looking across the square.
  const middle = Math.atan2(
    Math.sin(gates[0].angle) + Math.sin(gates[1].angle),
    Math.cos(gates[0].angle) + Math.cos(gates[1].angle),
  );
  const hallAngle = middle + Math.PI;
  const hallDistance = PLAZA_RADIUS + HALL.depth / 2 - 5;
  const hall: Placement = {
    x: plaza.x + Math.cos(hallAngle) * hallDistance,
    z: plaza.z + Math.sin(hallAngle) * hallDistance,
    y: 0,
    yaw: Math.atan2(-Math.cos(hallAngle), -Math.sin(hallAngle)),
  };
  hall.y = groundAt(hall.x, hall.z);
  const hallBox = createBox(hall.x, hall.z, HALL.width + 4, HALL.depth + 4, hall.yaw);
  taken.add(hallBox);

  // A street that would run through the hall ends in front of it.
  for (const street of streets) {
    if (street.closed) continue;
    street.points = street.points.filter(({ x, z }) => {
      const point = createBox(x, z, street.halfWidth * 2, street.halfWidth * 2, 0);
      return !boxesOverlap(point, hallBox);
    });
  }

  const houses: TownPlan['houses'] = [];
  const paving = { streets, plaza };
  const fits = (box: Box): boolean => {
    if (!taken.isFree(box)) return false;
    for (const u of [-1, 0, 1]) {
      for (const v of [-1, 0, 1]) {
        const { x, z } = boxPoint(box, u, v);
        if (distanceToPaving(paving, x, z) < 0.3) return false;
        const angle = Math.atan2(z - site.z, x - site.x);
        if (Math.hypot(x - site.x, z - site.z) > wallRadiusAt(wall, site, angle) - 12) return false;
      }
    }
    return true;
  };

  /** The kinds of house that suit a place: tallest near the square, lower towards the wall. */
  const typesAt = (x: number, z: number): readonly number[] => {
    const angle = Math.atan2(z - site.z, x - site.x);
    const share = Math.hypot(x - plaza.x, z - plaza.z) / wallRadiusAt(wall, site, angle);
    return share < 0.42 ? TOWN_CENTRE_TYPES : share < 0.7 ? TOWN_MIDDLE_TYPES : TOWN_EDGE_TYPES;
  };

  /** Walks along one side of a street, setting houses side by side wherever they fit. */
  const buildAlong = (points: readonly Point[], closed: boolean, side: 1 | -1, setback: number): void => {
    const count = closed ? points.length : points.length - 1;
    let carried = random.range(0, 4);
    for (let i = 0; i < count; i += 1) {
      const a = points[i];
      const b = points[(i + 1) % points.length];
      const length = Math.hypot(b.x - a.x, b.z - a.z);
      if (length < 1e-6) continue;
      const dirX = (b.x - a.x) / length;
      const dirZ = (b.z - a.z) / length;
      // Left of the walking direction is (dirZ, -dirX) when north is -Z.
      const outX = dirZ * side;
      const outZ = -dirX * side;
      let at = carried;
      while (at < length) {
        const list = typesAt(a.x + dirX * at, a.z + dirZ * at);
        const type = list[random.integer(list.length)];
        const { width, depth, overhang } = HOUSE_TYPES[type];
        const offset = setback + overhang + 0.75 + depth / 2;
        const x = a.x + dirX * (at + width / 2) + outX * offset;
        const z = a.z + dirZ * (at + width / 2) + outZ * offset;
        const yaw = Math.atan2(-outX, -outZ);
        const box = createBox(x, z, width + 0.1, depth + overhang, yaw);
        if (fits(box)) {
          taken.add(box);
          const front = { x: x - outX * (depth / 2), z: z - outZ * (depth / 2) };
          houses.push({ x, z, y: groundAt(front.x, front.z), yaw, type, variety: random.next() });
          // Wall to wall, with a narrow alley now and then.
          at += width + (random.next() < 0.1 ? random.range(1.4, 2.6) : 0.12);
        } else {
          at += 1.4;
        }
      }
      carried = at - length;
    }
  };

  const square: Point[] = [];
  for (let i = 0; i < 36; i += 1) {
    const angle = (i / 36) * Math.PI * 2;
    square.push({
      x: plaza.x + Math.cos(angle) * PLAZA_RADIUS,
      z: plaza.z + Math.sin(angle) * PLAZA_RADIUS,
    });
  }
  buildAlong(square, true, 1, 0);
  for (const street of streets) {
    if (street.houses === 'both') buildAlong(street.points, street.closed, 1, street.halfWidth);
    buildAlong(street.points, street.closed, -1, street.halfWidth);
  }

  const lamps: Placement[] = [];
  for (const { points, halfWidth, closed } of streets) {
    let since = 12;
    let side = 1;
    const count = closed ? points.length : points.length - 1;
    for (let i = 0; i < count; i += 1) {
      const a = points[i];
      const b = points[(i + 1) % points.length];
      const length = Math.hypot(b.x - a.x, b.z - a.z);
      since += length;
      if (since < 27 || length < 1e-6) continue;
      since = 0;
      side = -side;
      const outX = ((b.z - a.z) / length) * side;
      const outZ = (-(b.x - a.x) / length) * side;
      const x = a.x + outX * (halfWidth + 0.2);
      const z = a.z + outZ * (halfWidth + 0.2);
      const blocked =
        distanceToPaving(paving, x, z) < 0.05 || !taken.isFree(createBox(x, z, 0.3, 0.3, 0));
      if (!blocked) lamps.push({ x, z, y: groundAt(x, z), yaw: Math.atan2(-outX, -outZ) });
    }
  }
  for (let i = 0; i < 8; i += 1) {
    const angle = (i / 8) * Math.PI * 2 + 0.2;
    const x = plaza.x + Math.cos(angle) * 17;
    const z = plaza.z + Math.sin(angle) * 17;
    lamps.push({ x, z, y: groundAt(x, z), yaw: angle });
  }

  // Two lamps on each side of every gate.
  for (const { angle } of gates) {
    const outX = Math.cos(angle);
    const outZ = Math.sin(angle);
    for (const along of [-11.5, 11.5]) {
      for (const side of [-5.6, 5.6]) {
        const x = site.x + outX * (site.radius + along) - outZ * side;
        const z = site.z + outZ * (site.radius + along) + outX * side;
        lamps.push({ x, z, y: groundAt(x, z), yaw: Math.atan2(outZ * side, -outX * side) });
      }
    }
  }

  // Gardens behind the houses.
  const yardTrees: Point[] = [];
  for (let attempt = 0; attempt < 1400 && yardTrees.length < 150; attempt += 1) {
    const angle = random.next() * Math.PI * 2;
    const distance = Math.sqrt(random.next()) * (site.radius - 22);
    const x = site.x + Math.cos(angle) * distance;
    const z = site.z + Math.sin(angle) * distance;
    if (distanceToPaving(paving, x, z) < 2.2) continue;
    if (!taken.isFree(createBox(x, z, 5, 5, 0))) continue;
    if (yardTrees.some((other) => Math.hypot(other.x - x, other.z - z) < 7)) continue;
    yardTrees.push({ x, z });
  }

  return {
    wall,
    plaza,
    hall,
    well: { x: plaza.x, z: plaza.z, y: groundAt(plaza.x, plaza.z), yaw: hall.yaw },
    streets,
    houses,
    lamps,
    yardTrees,
  };
}
