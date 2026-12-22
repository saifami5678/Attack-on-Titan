import { Matrix3, Matrix4, Vector3, type BufferGeometry } from 'three';
import {
  BARN,
  FOUNDATION_DEPTH,
  HOUSE_TYPES,
  HOUSE_WALL,
  INDOOR_CEILING,
  INDOOR_FLOOR,
} from '../landscape/HouseTypes';
import { DOOR_RECESS, GLASS_RECESS, buildHouse, groundFloorSides, type Facade, type HouseOpening } from './HouseShapes';
import { SURFACE, ShapeBuilder, TONE, type Look, type Triple } from './ShapeBuilder';
import { boxSolid, solidFrom, type Solid } from './Solids';

/*
 * The ground floor of every kind of house, inside: the inner faces of the outer walls, floor,
 * ceiling, inner walls and furniture, and the same as solid shapes. Everything here is in the
 * house's own coordinates: the door faces +Z, width along X, Y = 0 is the ground before the door.
 */

/** Thickness of an inner wall of timber and plaster. */
const PARTITION = 0.16;
/** Half the width and the height of a doorway in an inner wall. */
const DOORWAY_HALF = 0.48;
const DOORWAY_TOP = 2.12;
/** Free floor kept before a door, and across it on either side. */
const LANDING = 1.3;
const GATE_LANDING = 2.2;
/** Width of the way kept free between the doors of a room. */
const WAY = 1.0;
/** Height of the room from floor to ceiling. */
const ROOM_HEIGHT = INDOOR_CEILING - INDOOR_FLOOR;
/** Gap kept between two pieces of furniture. */
const SPACING = 0.04;
/** Middle of a lantern hung from the ceiling, high enough to walk under. */
const LANTERN_HEIGHT = INDOOR_CEILING - 0.52;

/** A rectangle on the floor. */
export interface Area {
  x0: number;
  z0: number;
  x1: number;
  z1: number;
}

export type RoomRole = 'shop' | 'living' | 'kitchen' | 'workshop' | 'bedroom' | 'cottage' | 'hall' | 'barn';

export interface Room extends Area {
  role: RoomRole;
}

/** An opening in an outer wall of the ground floor. */
export interface WallGap {
  kind: HouseOpening['kind'];
  side: number;
  facade: Facade;
  opening: HouseOpening;
  /** Middle of the opening on the inner face of the wall. */
  x: number;
  z: number;
  /** Direction into the house. */
  inX: number;
  inZ: number;
  /** Half the width of the opening. */
  half: number;
}

/** An inner wall that runs along X at z = `at` (along 'x'), or along Z at x = `at`. */
export interface Partition {
  along: 'x' | 'z';
  at: number;
  from: number;
  to: number;
  doorway: { from: number; to: number };
}

export type FurnitureKind =
  | 'hearth'
  | 'table'
  | 'bench'
  | 'shelf'
  | 'cupboard'
  | 'chest'
  | 'barrel'
  | 'sacks'
  | 'counter'
  | 'bed'
  | 'workbench'
  | 'logs'
  | 'stair'
  | 'stalls'
  | 'hay'
  | 'cart'
  | 'firewood';

interface FurnitureSpec {
  kind: FurnitureKind;
  /** Along the wall it stands against. */
  width: number;
  depth: number;
  height: number;
  /** Against a wall, in a corner, or free in the room. */
  place: 'wall' | 'corner' | 'middle';
  /** Free floor needed in front of it, to use it. */
  front?: number;
  /** Walls tried first. */
  prefers?: 'flank' | 'inner';
}

export interface Furniture {
  kind: FurnitureKind;
  /** Middle of its footprint. */
  x: number;
  z: number;
  /** Turn about the vertical: its front faces (sin turn, cos turn). */
  turn: number;
  width: number;
  depth: number;
  height: number;
  /** Footprint on the floor. */
  area: Area;
}

/** A way into a room: the middle of a door at the room's edge, and the direction into the room. */
interface Passage {
  x: number;
  z: number;
  nx: number;
  nz: number;
  half: number;
  reach: number;
}

/** What lights a room at night: the fire in its hearth, or a lantern hung from the ceiling. */
export interface RoomLight {
  x: number;
  y: number;
  z: number;
  room: Room;
  fire: boolean;
  /** Distance at which the light has fallen to half. */
  reach: number;
}

export interface InteriorPlan {
  type: number;
  /** Between the inner faces of the outer walls. */
  inner: Area;
  rooms: Room[];
  partitions: Partition[];
  gaps: WallGap[];
  furniture: Furniture[];
  /** Floor kept free: before doors and along the ways between them. */
  kept: Area[];
  lights: RoomLight[];
}

const rect = (ax: number, az: number, bx: number, bz: number): Area => ({
  x0: Math.min(ax, bx),
  z0: Math.min(az, bz),
  x1: Math.max(ax, bx),
  z1: Math.max(az, bz),
});

export const overlaps = (a: Area, b: Area, gap = 0): boolean =>
  a.x0 < b.x1 + gap && b.x0 < a.x1 + gap && a.z0 < b.z1 + gap && b.z0 < a.z1 + gap;

export const encloses = (outer: Area, inner: Area, margin = 0): boolean =>
  inner.x0 >= outer.x0 + margin - 1e-6 &&
  inner.x1 <= outer.x1 - margin + 1e-6 &&
  inner.z0 >= outer.z0 + margin - 1e-6 &&
  inner.z1 <= outer.z1 - margin + 1e-6;

const grow = (a: Area, by: number): Area => ({ x0: a.x0 - by, z0: a.z0 - by, x1: a.x1 + by, z1: a.z1 + by });

const clamp = (value: number, low: number, high: number): number => Math.min(high, Math.max(low, value));

/** Splits a stretch into pieces no longer than `most`, keeping the given cuts. */
function cutsBetween(low: number, high: number, most: number, keep: readonly number[] = []): number[] {
  const count = Math.max(1, Math.ceil((high - low) / most));
  const values = Array.from({ length: count + 1 }, (_, i) => low + ((high - low) * i) / count);
  for (const value of keep) if (value > low + 0.02 && value < high - 0.02) values.push(value);
  values.sort((a, b) => a - b);
  return values.filter((value, i) => i === 0 || value - values[i - 1] > 0.02);
}

export function innerArea(index: number): Area {
  const { width, depth } = HOUSE_TYPES[index];
  return { x0: -width / 2 + HOUSE_WALL, z0: -depth / 2 + HOUSE_WALL, x1: width / 2 - HOUSE_WALL, z1: depth / 2 - HOUSE_WALL };
}

function wallGaps(index: number): WallGap[] {
  return groundFloorSides(index).flatMap((facade, side) => {
    const c = Math.round(Math.cos(facade.angle));
    const s = Math.round(Math.sin(facade.angle));
    const d = facade.distance - HOUSE_WALL;
    return facade.openings.map((opening) => {
      const along = (opening.left + opening.right) / 2;
      return {
        kind: opening.kind,
        side,
        facade,
        opening,
        x: c * along + s * d,
        z: -s * along + c * d,
        inX: -s,
        inZ: -c,
        half: (opening.right - opening.left) / 2,
      };
    });
  });
}

function divide(index: number, inner: Area, gaps: readonly WallGap[]): { rooms: Room[]; partitions: Partition[] } {
  if (index === BARN || index === 6) {
    return { rooms: [{ ...inner, role: index === BARN ? 'barn' : 'cottage' }], partitions: [] };
  }
  if (index === 7) {
    // A farmhouse: a large hall with the hearth, and a bedroom at one end.
    const at = inner.x0 + 3.6;
    const middle = inner.z1 - 1.5;
    return {
      rooms: [
        { ...inner, x1: at - PARTITION / 2, role: 'bedroom' },
        { ...inner, x0: at + PARTITION / 2, role: 'hall' },
      ],
      partitions: [{ along: 'z', at, from: inner.z0, to: inner.z1, doorway: { from: middle - DOORWAY_HALF, to: middle + DOORWAY_HALF } }],
    };
  }
  // Town houses: a room at the front, for trade, work or company, and the kitchen at the back.
  const at = inner.z1 - 0.55 * (inner.z1 - inner.z0);
  const backDoor = gaps.find(({ side, kind }) => side === 2 && kind !== 'window');
  const middle = clamp(backDoor?.x ?? 0, inner.x0 + 0.75, inner.x1 - 0.75);
  const front: RoomRole = index === 4 || index === 11 ? 'workshop' : index === 2 || index === 5 || index === 10 ? 'living' : 'shop';
  return {
    rooms: [
      { ...inner, z0: at + PARTITION / 2, role: front },
      { ...inner, z1: at - PARTITION / 2, role: 'kitchen' },
    ],
    partitions: [{ along: 'x', at, from: inner.x0, to: inner.x1, doorway: { from: middle - DOORWAY_HALF, to: middle + DOORWAY_HALF } }],
  };
}

function roomAround(rooms: readonly Room[], x: number, z: number): Room | null {
  return rooms.find((r) => x >= r.x0 - 0.05 && x <= r.x1 + 0.05 && z >= r.z0 - 0.05 && z <= r.z1 + 0.05) ?? null;
}

function passagesOf(room: Room, gaps: readonly WallGap[], partitions: readonly Partition[]): Passage[] {
  const passages: Passage[] = [];
  for (const gap of gaps) {
    if (gap.kind === 'window') continue;
    if (roomAround([room], gap.x + gap.inX * 0.3, gap.z + gap.inZ * 0.3) === null) continue;
    passages.push({ x: gap.x, z: gap.z, nx: gap.inX, nz: gap.inZ, half: gap.half, reach: gap.kind === 'gateway' ? GATE_LANDING : LANDING });
  }
  for (const { along, at, doorway } of partitions) {
    const middle = (doorway.from + doorway.to) / 2;
    for (const side of [-1, 1]) {
      const edge = at + (side * PARTITION) / 2;
      const [x, z] = along === 'x' ? [middle, edge] : [edge, middle];
      if (roomAround([room], x + (along === 'z' ? side * 0.3 : 0), z + (along === 'x' ? side * 0.3 : 0)) === null) continue;
      passages.push({ x, z, nx: along === 'z' ? side : 0, nz: along === 'x' ? side : 0, half: DOORWAY_HALF, reach: LANDING });
    }
  }
  return passages;
}

function landing(p: Passage): Area {
  const across = p.half + 0.3;
  const endX = p.x + p.nx * p.reach;
  const endZ = p.z + p.nz * p.reach;
  return p.nx !== 0 ? rect(p.x, p.z - across, endX, p.z + across) : rect(p.x - across, p.z, p.x + across, endZ);
}

/** A way between the landings of two doors, turning at right angles. */
function way(p: Passage, q: Passage, width: number): Area[] {
  const a = { x: p.x + p.nx * p.reach, z: p.z + p.nz * p.reach };
  const b = { x: q.x + q.nx * q.reach, z: q.z + q.nz * q.reach };
  let points: { x: number; z: number }[];
  if (p.nz !== 0 && q.nz !== 0) {
    const middle = (a.z + b.z) / 2;
    points = [a, { x: a.x, z: middle }, { x: b.x, z: middle }, b];
  } else if (p.nx !== 0 && q.nx !== 0) {
    const middle = (a.x + b.x) / 2;
    points = [a, { x: middle, z: a.z }, { x: middle, z: b.z }, b];
  } else if (p.nz !== 0) {
    points = [a, { x: a.x, z: b.z }, b];
  } else {
    points = [a, { x: b.x, z: a.z }, b];
  }
  const half = width / 2;
  const areas: Area[] = [];
  for (let i = 0; i < points.length - 1; i += 1) {
    const u = points[i];
    const v = points[i + 1];
    areas.push(grow(rect(u.x, u.z, v.x, v.z), half));
  }
  return areas;
}

const TABLE: FurnitureSpec = { kind: 'table', width: 2.0, depth: 2.0, height: 0.78, place: 'middle' };
const SMALL_TABLE: FurnitureSpec = { kind: 'table', width: 1.6, depth: 2.0, height: 0.78, place: 'middle' };
const LONG_TABLE: FurnitureSpec = { kind: 'table', width: 2.7, depth: 2.0, height: 0.78, place: 'middle' };
const HEARTH: FurnitureSpec = { kind: 'hearth', width: 1.7, depth: 0.85, height: ROOM_HEIGHT, place: 'wall', front: 0.8, prefers: 'flank' };
const SHELF: FurnitureSpec = { kind: 'shelf', width: 1.3, depth: 0.36, height: 1.85, place: 'wall', front: 0.5, prefers: 'flank' };
const CUPBOARD: FurnitureSpec = { kind: 'cupboard', width: 1.0, depth: 0.5, height: 1.9, place: 'wall', front: 0.6 };
const CHEST: FurnitureSpec = { kind: 'chest', width: 0.95, depth: 0.5, height: 0.6, place: 'wall', front: 0.4 };
const BARREL: FurnitureSpec = { kind: 'barrel', width: 0.62, depth: 0.62, height: 0.86, place: 'corner' };
const SACKS: FurnitureSpec = { kind: 'sacks', width: 1.0, depth: 0.55, height: 0.62, place: 'corner' };
const COUNTER: FurnitureSpec = { kind: 'counter', width: 2.2, depth: 0.6, height: 0.95, place: 'wall', front: 0.8, prefers: 'inner' };
const BED: FurnitureSpec = { kind: 'bed', width: 2.05, depth: 1.25, height: 0.95, place: 'corner', front: 0.5 };
const WORKBENCH: FurnitureSpec = { kind: 'workbench', width: 2.0, depth: 0.7, height: 0.92, place: 'wall', front: 0.8 };
const LOGS: FurnitureSpec = { kind: 'logs', width: 1.5, depth: 0.6, height: 0.52, place: 'corner' };
const BENCH: FurnitureSpec = { kind: 'bench', width: 1.4, depth: 0.34, height: 0.46, place: 'wall', front: 0.4 };
const FIREWOOD: FurnitureSpec = { kind: 'firewood', width: 0.9, depth: 0.45, height: 0.7, place: 'wall', front: 0.3 };
const STAIR: FurnitureSpec = { kind: 'stair', width: 1.4, depth: 0.8, height: ROOM_HEIGHT, place: 'wall', front: 0.5, prefers: 'inner' };
const STALLS: FurnitureSpec = { kind: 'stalls', width: 6.3, depth: 2.6, height: 1.45, place: 'wall', prefers: 'flank' };
const HAY: FurnitureSpec = { kind: 'hay', width: 2.8, depth: 2.2, height: 1.9, place: 'corner' };
const CART: FurnitureSpec = { kind: 'cart', width: 3.0, depth: 1.5, height: 1.2, place: 'wall', front: 0.3 };

function furnishingFor(role: RoomRole, upstairs: boolean): FurnitureSpec[] {
  const stair = upstairs ? [STAIR] : [];
  switch (role) {
    case 'shop':
      return [COUNTER, SHELF, SHELF, BARREL, SACKS, BARREL, CHEST];
    case 'living':
      return [TABLE, CUPBOARD, CHEST, SHELF, BENCH];
    case 'kitchen':
      return [HEARTH, ...stair, SMALL_TABLE, SHELF, BARREL, FIREWOOD];
    case 'workshop':
      return [WORKBENCH, SHELF, LOGS, CHEST, BARREL];
    case 'bedroom':
      return [BED, CHEST, CUPBOARD];
    case 'cottage':
      return [HEARTH, BED, TABLE, CHEST, SHELF, BARREL];
    case 'hall':
      return [HEARTH, LONG_TABLE, ...stair, CUPBOARD, SHELF, BARREL, CHEST, BARREL];
    case 'barn':
      return [STALLS, HAY, HAY, STAIR, CART];
  }
}

interface RoomWall {
  /** Position of the wall line: x for walls along Z, z for walls along X. */
  at: number;
  nx: number;
  nz: number;
  from: number;
  to: number;
  /** Outer wall side, or -1 for an inner wall. */
  side: number;
}

function wallsOf(room: Room, inner: Area): RoomWall[] {
  const near = (a: number, b: number): boolean => Math.abs(a - b) < 0.01;
  return [
    { at: room.x0, nx: 1, nz: 0, from: room.z0, to: room.z1, side: near(room.x0, inner.x0) ? 3 : -1 },
    { at: room.x1, nx: -1, nz: 0, from: room.z0, to: room.z1, side: near(room.x1, inner.x1) ? 1 : -1 },
    { at: room.z0, nx: 0, nz: 1, from: room.x0, to: room.x1, side: near(room.z0, inner.z0) ? 2 : -1 },
    { at: room.z1, nx: 0, nz: -1, from: room.x0, to: room.x1, side: near(room.z1, inner.z1) ? 0 : -1 },
  ];
}

/** Where along a wall a gap lies: x for the front and back, z for the flanks. */
const gapAlong = (gap: WallGap): number => (gap.side === 0 || gap.side === 2 ? gap.x : gap.z);

/** Puts furniture into a room, each piece at the first place where it fits. */
function furnish(room: Room, inner: Area, gaps: readonly WallGap[], kept: readonly Area[], specs: readonly FurnitureSpec[]): Furniture[] {
  const placed: { item: Furniture; needs: Area }[] = [];
  const walls = wallsOf(room, inner);
  const fits = (foot: Area, needs: Area): boolean =>
    encloses(room, foot) &&
    !kept.some((k) => overlaps(k, foot)) &&
    !placed.some((p) => overlaps(p.item.area, needs, SPACING) || overlaps(p.needs, foot, SPACING));

  for (const spec of specs) {
    const front = spec.front ?? 0;
    let chosen: { item: Furniture; needs: Area } | null = null;
    if (spec.place === 'middle') {
      const cx = (room.x0 + room.x1) / 2;
      const cz = (room.z0 + room.z1) / 2;
      const candidates: { x: number; z: number; turn: number; away: number }[] = [];
      for (let x = room.x0; x <= room.x1; x += 0.1) {
        for (let z = room.z0; z <= room.z1; z += 0.1) {
          for (const turn of [0, Math.PI / 2]) candidates.push({ x, z, turn, away: Math.hypot(x - cx, z - cz) + turn * 0.01 });
        }
      }
      candidates.sort((a, b) => a.away - b.away);
      for (const { x, z, turn } of candidates) {
        const [w, d] = turn === 0 ? [spec.width, spec.depth] : [spec.depth, spec.width];
        const foot = rect(x - w / 2, z - d / 2, x + w / 2, z + d / 2);
        if (!fits(foot, grow(foot, 0.15))) continue;
        chosen = { item: { kind: spec.kind, x, z, turn, width: spec.width, depth: spec.depth, height: spec.height, area: foot }, needs: grow(foot, 0.15) };
        break;
      }
    } else {
      const order = [...walls].sort((a, b) => {
        const rank = (w: RoomWall): number => {
          if (spec.prefers === 'flank') return w.nx !== 0 ? 0 : 1;
          if (spec.prefers === 'inner') return w.side < 0 ? 0 : w.nx !== 0 ? 1 : 2;
          return 0;
        };
        return rank(a) - rank(b) || b.to - b.from - (a.to - a.from);
      });
      search: for (const wall of order) {
        const length = wall.to - wall.from;
        if (length < spec.width) continue;
        const steps = Math.floor((length - spec.width) / 0.1 + 1e-6);
        const positions: number[] = [];
        if (spec.place === 'corner') {
          for (let i = 0; i <= steps; i += 1) {
            positions.push(wall.from + spec.width / 2 + i * 0.1, wall.to - spec.width / 2 - i * 0.1);
          }
        } else {
          const middle = (wall.from + wall.to) / 2;
          for (let i = 0; i <= steps; i += 1) {
            const offset = Math.ceil(i / 2) * 0.1 * (i % 2 === 0 ? 1 : -1);
            const t = middle + offset;
            if (t - spec.width / 2 >= wall.from - 1e-6 && t + spec.width / 2 <= wall.to + 1e-6) positions.push(t);
          }
        }
        // Tall furniture keeps clear of windows.
        const windows = spec.height > 0.9 && wall.side >= 0 ? gaps.filter((g) => g.side === wall.side && g.kind === 'window') : [];
        for (const t of positions) {
          if (windows.some((g) => Math.abs(gapAlong(g) - t) < g.half + spec.width / 2 + 0.1)) continue;
          const along = wall.nx !== 0;
          const deep = wall.at + (wall.nx + wall.nz) * spec.depth;
          const reach = wall.at + (wall.nx + wall.nz) * (spec.depth + front);
          const foot = along ? rect(wall.at, t - spec.width / 2, deep, t + spec.width / 2) : rect(t - spec.width / 2, wall.at, t + spec.width / 2, deep);
          const needs = along ? rect(wall.at, t - spec.width / 2, reach, t + spec.width / 2) : rect(t - spec.width / 2, wall.at, t + spec.width / 2, reach);
          if (!fits(foot, needs)) continue;
          const x = (foot.x0 + foot.x1) / 2;
          const z = (foot.z0 + foot.z1) / 2;
          chosen = {
            item: { kind: spec.kind, x, z, turn: Math.atan2(wall.nx, wall.nz), width: spec.width, depth: spec.depth, height: spec.height, area: foot },
            needs,
          };
          break search;
        }
      }
    }
    if (chosen) placed.push(chosen);
  }
  return placed.map(({ item }) => item);
}

const plans = new Map<number, InteriorPlan>();

/** Rooms, inner walls and furniture of one kind of house. The same every time. */
export function planInterior(index: number): InteriorPlan {
  const known = plans.get(index);
  if (known) return known;
  const type = HOUSE_TYPES[index];
  const inner = innerArea(index);
  const gaps = wallGaps(index);
  const { rooms, partitions } = divide(index, inner, gaps);
  const kept: Area[] = [];
  const furniture: Furniture[] = [];
  for (const room of rooms) {
    const passages = passagesOf(room, gaps, partitions);
    const ownKept = passages.map(landing);
    const width = passages.some((p) => p.reach === GATE_LANDING) ? 2 * Math.max(...passages.map((p) => p.half)) : WAY;
    for (let i = 0; i < passages.length - 1; i += 1) ownKept.push(...way(passages[i], passages[i + 1], width));
    kept.push(...ownKept);
    furniture.push(...furnish(room, inner, gaps, ownKept, furnishingFor(room.role, type.floors > 1)));
  }
  const plan: InteriorPlan = { type: index, inner, rooms, partitions, gaps, furniture, kept, lights: lightsOf(rooms, furniture) };
  plans.set(index, plan);
  return plan;
}

/** Rooms with a hearth are lit by its fire; the others by a lantern in their middle. */
function lightsOf(rooms: readonly Room[], furniture: readonly Furniture[]): RoomLight[] {
  return rooms.map((room) => {
    const hearth = furniture.find((f) => f.kind === 'hearth' && f.x > room.x0 && f.x < room.x1 && f.z > room.z0 && f.z < room.z1);
    if (hearth) {
      return { x: hearth.x + Math.sin(hearth.turn) * 0.15, y: INDOOR_FLOOR + 0.55, z: hearth.z + Math.cos(hearth.turn) * 0.15, room, fire: true, reach: 2.4 };
    }
    return { x: (room.x0 + room.x1) / 2, y: LANTERN_HEIGHT, z: (room.z0 + room.z1) / 2, room, fire: false, reach: 2.1 };
  });
}

/** A door that is drawn on its own, so that it can swing open. */
export interface DoorLeaf {
  kind: 'door' | 'gateway';
  /** The hinge, at the foot of the door's outer face. */
  x: number;
  y: number;
  z: number;
  /** Turn of the wall the door is in: the closed door's outer face looks along (sin turn, cos turn). */
  turn: number;
  /** The door reaches from the hinge to the right (+1) or the left (-1), seen from outside. */
  hand: 1 | -1;
  width: number;
  height: number;
  /** Middle of the doorway at floor level: doors open for somebody near it. */
  middleX: number;
  middleZ: number;
}

/** The doors of the ground floor, which open inwards. Gateways have two leaves. */
export function doorLeaves(index: number): DoorLeaf[] {
  const leaves: DoorLeaf[] = [];
  for (const gap of planInterior(index).gaps) {
    if (gap.kind === 'window') continue;
    const { facade, opening } = gap;
    const c = Math.round(Math.cos(facade.angle));
    const s = Math.round(Math.sin(facade.angle));
    const z = facade.distance - DOOR_RECESS;
    const toHouse = (along: number): { x: number; z: number } => ({ x: c * along + s * z, z: -s * along + c * z });
    const height = opening.top - opening.bottom;
    const middle = toHouse((opening.left + opening.right) / 2);
    const add = (along: number, hand: 1 | -1, width: number): void => {
      const hinge = toHouse(along);
      leaves.push({ kind: gap.kind === 'gateway' ? 'gateway' : 'door', x: hinge.x, y: opening.bottom, z: hinge.z, turn: facade.angle, hand, width, height, middleX: middle.x, middleZ: middle.z });
    };
    if (gap.kind === 'gateway') {
      const half = (opening.right - opening.left) / 2;
      add(opening.left, 1, half);
      add(opening.right, -1, half);
    } else {
      add(opening.left, 1, opening.right - opening.left);
    }
  }
  return leaves;
}

// ---------------------------------------------------------------------------------------
// Drawing
// ---------------------------------------------------------------------------------------

const smooth = (low: number, high: number, value: number): number => {
  const t = clamp((value - low) / (high - low), 0, 1);
  return t * t * (3 - 2 * t);
};

/**
 * How much of the sky a point indoors sees through the doors and windows of its own room,
 * as the structure shader's "openness": a little everywhere, much more beside a window.
 */
function daylightFor(plan: InteriorPlan): (point: Vector3) => number {
  const sources = plan.gaps.map((gap) => ({
    gap,
    y: (gap.opening.bottom + gap.opening.top) / 2,
    size: 2 * gap.half * (gap.opening.top - gap.opening.bottom) * (gap.kind === 'window' ? 1 : 0.35),
    room: roomAround(plan.rooms, gap.x + gap.inX * 0.3, gap.z + gap.inZ * 0.3),
  }));
  return (p) => {
    const room = roomAround(plan.rooms, p.x, p.z);
    let seen = 0;
    for (const { gap, y, size, room: own } of sources) {
      if (room && own !== room) continue;
      const dx = p.x - gap.x;
      const dy = p.y - y;
      const dz = p.z - gap.z;
      const squared = dx * dx + dy * dy + dz * dz;
      const facing = (dx * gap.inX + dz * gap.inZ) / Math.sqrt(squared + 1e-6);
      if (facing <= 0) continue;
      seen += (size * facing) / (Math.PI * (squared + 0.8));
    }
    const height = p.y - INDOOR_FLOOR;
    const corners = (0.62 + 0.38 * smooth(0, 0.6, height)) * (1 - 0.2 * smooth(ROOM_HEIGHT - 0.5, ROOM_HEIGHT, height));
    return clamp(0.07 + 1.5 * seen, 0.07, 0.85) * corners;
  };
}

/**
 * How strongly the fire or lantern of its own room lights a point indoors, 0 to almost 1:
 * fading with distance, and less on surfaces turned away from it. Without a surface (null),
 * as on a body, which is lit on one side and not the other.
 */
function lampLightFor(plan: InteriorPlan): (point: Vector3, normal: Vector3 | null) => number {
  return (p, n) => {
    const room = roomAround(plan.rooms, p.x, p.z);
    let share = 0;
    for (const light of plan.lights) {
      if (room && light.room !== room) continue;
      const dx = light.x - p.x;
      const dy = light.y - p.y;
      const dz = light.z - p.z;
      const distance = Math.hypot(dx, dy, dz);
      const facing = !n ? 0.5 : distance < 1e-3 ? 1 : (dx * n.x + dy * n.y + dz * n.z) / distance;
      share += (0.3 + 0.7 * Math.max(0, facing)) / (1 + (distance / light.reach) ** 2);
    }
    return clamp(share, 0, 0.999);
  };
}

const lighting = new Map<number, { daylight: (point: Vector3) => number; lamp: (point: Vector3, normal: Vector3 | null) => number }>();

/**
 * The light on a body at a point inside a house of this kind, in the house's own coordinates,
 * as the surfaces there are lit: the share of the sky it sees through doors and windows, and
 * how near its room's fire or lantern is (0 to almost 1).
 */
export function lightIndoors(index: number, point: Vector3): { daylight: number; lamp: number } {
  let known = lighting.get(index);
  if (!known) {
    const plan = planInterior(index);
    known = { daylight: daylightFor(plan), lamp: lampLightFor(plan) };
    lighting.set(index, known);
  }
  return { daylight: known.daylight(point), lamp: known.lamp(point, null) };
}

/**
 * Draws with looks marked as indoors, shaded by daylight and lit by the room's lamp at the
 * point where each corner ends up.
 */
class Interior {
  private matrix = new Matrix4();
  private readonly point = new Vector3();
  private readonly normal = new Vector3();

  constructor(
    readonly builder: ShapeBuilder,
    private readonly daylight: (point: Vector3) => number,
    private readonly lamp: (point: Vector3, normal: Vector3 | null) => number,
  ) {}

  within(matrix: Matrix4, draw: () => void): void {
    const outer = this.matrix;
    this.matrix = outer.clone().multiply(matrix);
    this.builder.within(matrix, draw);
    this.matrix = outer;
  }

  look(surface: number, tone = 0, darker = 1, upright = false): Look {
    const matrix = this.matrix;
    const turn = new Matrix3().setFromMatrix4(matrix);
    return {
      surface,
      tone,
      light: (p, n) => 1 + this.lamp(this.point.copy(p).applyMatrix4(matrix), this.normal.copy(n).applyMatrix3(turn).normalize()),
      upright,
      shade: (p) => this.daylight(this.point.copy(p).applyMatrix4(matrix)) * darker,
    };
  }

  box(from: Triple, to: Triple, look: Look, skip = 'b'): void {
    this.builder.box(from, to, look, skip);
  }

  /** A long block cut into short pieces along its length, so that the light can change along it. */
  bar(from: Triple, to: Triple, look: Look, skip = ''): void {
    const lengths = [0, 1, 2].map((i) => to[i] - from[i]);
    const axis = lengths.indexOf(Math.max(...lengths));
    const count = Math.max(1, Math.ceil(lengths[axis] / 0.8));
    const low = 'lbn'[axis];
    const high = 'rtf'[axis];
    for (let i = 0; i < count; i += 1) {
      const a = [...from];
      const b = [...to];
      a[axis] = from[axis] + (lengths[axis] * i) / count;
      b[axis] = from[axis] + (lengths[axis] * (i + 1)) / count;
      this.builder.box([a[0], a[1], a[2]], [b[0], b[1], b[2]], look, skip + (i > 0 ? low : '') + (i < count - 1 ? high : ''));
    }
  }

  /** A surface facing +Z at depth z, cut into cells for soft light, with holes in it. */
  wall(x0: number, x1: number, y0: number, y1: number, z: number, look: Look, holes: readonly { left: number; right: number; bottom: number; top: number }[] = []): void {
    const xs = cutsBetween(x0, x1, 0.8, holes.flatMap(({ left, right }) => [left, right]));
    const ys = cutsBetween(y0, y1, 0.8, [y0 + 0.3, ...holes.flatMap(({ bottom, top }) => [bottom, top])]);
    for (let j = 0; j < ys.length - 1; j += 1) {
      for (let i = 0; i < xs.length - 1; i += 1) {
        const mx = (xs[i] + xs[i + 1]) / 2;
        const my = (ys[j] + ys[j + 1]) / 2;
        if (holes.some((h) => mx > h.left && mx < h.right && my > h.bottom && my < h.top)) continue;
        this.builder.quad([xs[i], ys[j], z], [xs[i + 1], ys[j], z], [xs[i + 1], ys[j + 1], z], [xs[i], ys[j + 1], z], look);
      }
    }
  }

  /** A level surface facing up (or down), cut into cells. */
  level(area: Area, y: number, look: Look, down = false): void {
    const xs = cutsBetween(area.x0, area.x1, 0.8);
    const zs = cutsBetween(area.z0, area.z1, 0.8);
    for (let j = 0; j < zs.length - 1; j += 1) {
      for (let i = 0; i < xs.length - 1; i += 1) {
        const [a, b, c, d]: Triple[] = [
          [xs[i], y, zs[j + 1]],
          [xs[i + 1], y, zs[j + 1]],
          [xs[i + 1], y, zs[j]],
          [xs[i], y, zs[j]],
        ];
        if (down) this.builder.quad(d, c, b, a, look);
        else this.builder.quad(a, b, c, d, look);
      }
    }
  }
}

const turnY = (angle: number): Matrix4 => new Matrix4().makeRotationY(angle);
const moveTo = (x: number, y: number, z: number): Matrix4 => new Matrix4().makeTranslation(x, y, z);

/** The inner face of one outer wall, its window and door reveals, sills and glazing bars. */
function drawOuterWall(d: Interior, facade: Facade, barn: boolean): void {
  const { area, distance, openings } = facade;
  const inner = distance - HOUSE_WALL;
  d.within(turnY(facade.angle), () => {
    const plaster = barn ? d.look(SURFACE.planks, TONE.weathered, 0.9, true) : d.look(SURFACE.plaster, TONE.trim);
    // Seen from inside, the wall faces the other way: turn half round about the vertical.
    d.within(turnY(Math.PI), () => {
      const look = barn ? d.look(SURFACE.planks, TONE.weathered, 0.9, true) : d.look(SURFACE.plaster, TONE.trim);
      const holes = openings.map((o) => ({ left: -o.right, right: -o.left, bottom: o.bottom, top: o.top }));
      d.wall(-(area.right - HOUSE_WALL), -(area.left + HOUSE_WALL), INDOOR_FLOOR, INDOOR_CEILING, -inner, look, holes);
    });
    for (const opening of openings) {
      const { left, right, bottom, top } = opening;
      const isWindow = opening.kind === 'window';
      const from = distance - (isWindow ? GLASS_RECESS : DOOR_RECESS);
      const b = d.builder;
      // Sides and head of the hole between the glass or door and the room.
      b.quad([left, bottom, from], [left, bottom, inner], [left, top, inner], [left, top, from], plaster);
      b.quad([right, bottom, inner], [right, bottom, from], [right, top, from], [right, top, inner], plaster);
      b.quad([left, top, inner], [right, top, inner], [right, top, from], [left, top, from], plaster);
      if (isWindow) {
        const wood = d.look(SURFACE.planks, TONE.plain, 0.8);
        d.box([left - 0.05, bottom - 0.05, inner - 0.06], [right + 0.05, bottom, from], wood, 'f');
        // The glazing bars, seen from inside; the glass itself shows only from outside.
        const across = right - left > 1 ? 3 : 2;
        const bars = d.look(SURFACE.planks, TONE.plain, 0.6);
        const glass = from - 0.005;
        for (let i = 0; i <= across; i += 1) {
          const x = left + ((right - left) * i) / across;
          const w = i === 0 || i === across ? 0.05 : 0.025;
          d.box([x - w, bottom, glass - 0.03], [x + w, top, glass], bars, 'fbt');
        }
        for (let j = 0; j <= 3; j += 1) {
          const y = bottom + ((top - bottom) * j) / 3;
          const h = j === 0 || j === 3 ? 0.05 : 0.02;
          d.box([left, y - h, glass - 0.03], [right, y + h, glass], bars, 'flr');
        }
      } else {
        const floor = barn ? d.look(SURFACE.planks, TONE.plain) : d.look(SURFACE.blocks, TONE.trodden);
        b.quad([left, bottom, from], [right, bottom, from], [right, bottom, inner], [left, bottom, inner], floor);
      }
    }
  });
}

function drawPartition(d: Interior, partition: Partition): void {
  const { along, at, from, to, doorway } = partition;
  const frame = along === 'x' ? moveTo(0, 0, at) : moveTo(at, 0, 0).multiply(turnY(-Math.PI / 2));
  const half = PARTITION / 2;
  d.within(frame, () => {
    const hole = { left: doorway.from, right: doorway.to, bottom: INDOOR_FLOOR, top: DOORWAY_TOP };
    d.wall(from, to, INDOOR_FLOOR, INDOOR_CEILING, half, d.look(SURFACE.plaster, TONE.trim), [hole]);
    d.within(turnY(Math.PI), () => {
      const mirrored = { left: -doorway.to, right: -doorway.from, bottom: INDOOR_FLOOR, top: DOORWAY_TOP };
      d.wall(-to, -from, INDOOR_FLOOR, INDOOR_CEILING, half, d.look(SURFACE.plaster, TONE.trim), [mirrored]);
    });
    const wood = d.look(SURFACE.planks, TONE.plain, 0.85);
    const b = d.builder;
    const { from: l, to: r } = doorway;
    b.quad([l, INDOOR_FLOOR, half], [l, INDOOR_FLOOR, -half], [l, DOORWAY_TOP, -half], [l, DOORWAY_TOP, half], wood);
    b.quad([r, INDOOR_FLOOR, -half], [r, INDOOR_FLOOR, half], [r, DOORWAY_TOP, half], [r, DOORWAY_TOP, -half], wood);
    b.quad([l, DOORWAY_TOP, -half], [r, DOORWAY_TOP, -half], [r, DOORWAY_TOP, half], [l, DOORWAY_TOP, half], wood);
    // The timber frame shows on both faces: posts beside the doorway and at the ends, and a head beam.
    for (const face of [1, -1]) {
      d.within(turnY(face > 0 ? 0 : Math.PI), () => {
        const beam = d.look(SURFACE.planks, TONE.plain, 0.9);
        const s = face;
        const posts = [from + 0.08, l - 0.07, r + 0.07, to - 0.08];
        for (const x of posts) b.beamOnWall(s * x, INDOOR_FLOOR, s * x, INDOOR_CEILING, half, 0.14, 0.03, beam);
        b.beamOnWall(s * (l - 0.14), DOORWAY_TOP + 0.07, s * (r + 0.14), DOORWAY_TOP + 0.07, half, 0.14, 0.03, beam);
        b.beamOnWall(s * from, INDOOR_FLOOR + 0.06, s * to, INDOOR_FLOOR + 0.06, half, 0.12, 0.02, beam);
      });
    }
  });
}

function drawCeiling(d: Interior, plan: InteriorPlan): void {
  const { inner } = plan;
  // Over an inner wall the ceiling is hidden by the wall itself. Into the outer walls it reaches
  // a little further, so that no sunlight slips in along the edge in the shadow map.
  const into = HOUSE_WALL / 2;
  for (const room of plan.rooms) {
    const sealed: Area = {
      x0: room.x0 - (room.x0 <= inner.x0 + 1e-6 ? into : 0),
      z0: room.z0 - (room.z0 <= inner.z0 + 1e-6 ? into : 0),
      x1: room.x1 + (room.x1 >= inner.x1 - 1e-6 ? into : 0),
      z1: room.z1 + (room.z1 >= inner.z1 - 1e-6 ? into : 0),
    };
    d.level(sealed, INDOOR_CEILING, d.look(SURFACE.planks, TONE.plain, 0.95), true);
  }
  // Joists across the shorter span, resting on a main beam along the longer one.
  const wide = inner.x1 - inner.x0 > inner.z1 - inner.z0;
  const wood = d.look(SURFACE.planks, TONE.plain, 0.9);
  const deep = 0.17;
  const [from, to] = wide ? [inner.x0, inner.x1] : [inner.z0, inner.z1];
  const count = Math.max(2, Math.round((to - from) / 0.85));
  for (let i = 1; i < count; i += 1) {
    const t = from + ((to - from) * i) / count;
    if (wide) d.bar([t - 0.065, INDOOR_CEILING - deep, inner.z0], [t + 0.065, INDOOR_CEILING, inner.z1], wood, 'tnf');
    else d.bar([inner.x0, INDOOR_CEILING - deep, t - 0.065], [inner.x1, INDOOR_CEILING, t + 0.065], wood, 'tlr');
  }
  const beam = 0.28;
  if (wide) d.bar([inner.x0, INDOOR_CEILING - deep - 0.12, -beam / 2], [inner.x1, INDOOR_CEILING - deep, beam / 2], wood, 'tlr');
  else d.bar([-beam / 2, INDOOR_CEILING - deep - 0.12, inner.z0], [beam / 2, INDOOR_CEILING - deep, inner.z1], wood, 'tnf');
}

/**
 * The underside of the floor above, which only the sun sees. Shadows are tested with some
 * slack (the light's bias), so with the ceiling as the only thing above, sunlight would fall
 * on the joists and the tops of the walls just under it. Nobody sees this surface: it faces
 * down onto the ceiling planks, inside the walls.
 */
function drawFloorAbove(builder: ShapeBuilder, plan: InteriorPlan): void {
  const y = INDOOR_CEILING + 0.3;
  const { x0, z0, x1, z1 } = grow(plan.inner, HOUSE_WALL / 2);
  builder.quad([x0, y, z0], [x1, y, z0], [x1, y, z1], [x0, y, z1], { surface: SURFACE.planks, shade: 0, light: 0 });
}

/** An iron lantern with glass sides, hung on a rod from the ceiling. */
function drawLantern(d: Interior, light: RoomLight): void {
  const { x, y, z } = light;
  const iron = d.look(SURFACE.iron);
  const glass = d.look(SURFACE.lantern);
  d.box([x - 0.012, y + 0.16, z - 0.012], [x + 0.012, INDOOR_CEILING, z + 0.012], iron, 'tb');
  d.box([x - 0.1, y + 0.1, z - 0.1], [x + 0.1, y + 0.16, z + 0.1], iron, '');
  d.box([x - 0.075, y - 0.12, z - 0.075], [x + 0.075, y + 0.1, z + 0.075], glass, 'tb');
  for (const [sx, sz] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
    const cx = x + sx * 0.075;
    const cz = z + sz * 0.075;
    d.box([cx - 0.012, y - 0.12, cz - 0.012], [cx + 0.012, y + 0.1, cz + 0.012], iron, 'tb');
  }
  d.box([x - 0.09, y - 0.16, z - 0.09], [x + 0.09, y - 0.12, z + 0.09], iron, '');
}

/** One piece of furniture, the same in every house of a kind. */
function drawFurniture(d: Interior, item: Furniture, index: number): void {
  d.within(moveTo(item.x, INDOOR_FLOOR, item.z).multiply(turnY(item.turn)), () => {
    const w = item.width / 2;
    const h = item.depth / 2;
    const wood = d.look(SURFACE.planks, TONE.plain);
    const painted = d.look(SURFACE.planks, TONE.painted, 0.9, true);
    const grey = d.look(SURFACE.planks, TONE.weathered, 0.9);
    const iron = d.look(SURFACE.iron);
    const pottery = d.look(SURFACE.tiles, TONE.plain, 0.9);
    const straw = d.look(SURFACE.straw);
    const stone = d.look(SURFACE.blocks, TONE.plain, 0.9);
    const b = d.builder;
    const legs = (x: number, z: number, top: number, size = 0.07): void => {
      for (const sx of [-1, 1]) for (const sz of [-1, 1]) d.box([sx * x - size / 2, 0, sz * z - size / 2], [sx * x + size / 2, top, sz * z + size / 2], wood, 'tb');
    };
    switch (item.kind) {
      case 'hearth': {
        const top = item.height;
        d.box([-w, 0, -h], [w, 0.32, h], stone);
        d.box([-w + 0.18, 0.32, -h], [w - 0.18, 1.45, -h + 0.16], d.look(SURFACE.blocks, TONE.plain, 0.35), 'b');
        for (const s of [-1, 1]) d.box([s > 0 ? w - 0.2 : -w, 0.32, -h], [s > 0 ? w : -w + 0.2, 1.45, h - 0.05], stone);
        d.box([-w - 0.06, 1.45, -h], [w + 0.06, 1.62, h + 0.04], wood);
        d.box([-w + 0.12, 1.62, -h], [w - 0.12, top, h - 0.18], d.look(SURFACE.plaster, TONE.trim, 0.8), 'b');
        d.box([-0.45, 0.32, -0.25], [0.45, 0.37, 0.15], d.look(SURFACE.embers), 'b');
        d.box([-0.42, 0.37, -0.12], [0.36, 0.48, -0.02], wood);
        d.box([-0.3, 0.37, 0.0], [0.42, 0.47, 0.09], wood);
        b.turned(0, -0.05, [{ y: 0.62, radius: 0.12 }, { y: 0.72, radius: 0.19 }, { y: 0.86, radius: 0.17 }], 9, iron);
        d.box([-0.012, 0.86, -0.062], [0.012, 1.45, -0.038], iron, 'tb');
        break;
      }
      case 'table': {
        const length = item.width - 0.3;
        const l = length / 2;
        d.box([-l, 0.72, -0.4], [l, 0.78, 0.4], wood, '');
        legs(l - 0.1, 0.3, 0.72);
        d.box([-l + 0.1, 0.14, -0.03], [l - 0.1, 0.2, 0.03], wood, 'lr');
        for (const s of [-1, 1]) {
          const z = s * 0.72;
          d.box([-l + 0.05, 0.42, z - 0.15], [l - 0.05, 0.47, z + 0.15], wood, '');
          for (const x of [-l + 0.25, l - 0.25]) d.box([x - 0.03, 0, z - 0.12], [x + 0.03, 0.42, z + 0.12], wood, 'tb');
        }
        b.turned(-0.3, 0.05, [{ y: 0.78, radius: 0.06 }, { y: 0.83, radius: 0.12 }], 8, pottery, false);
        b.turned(0.35, -0.1, [{ y: 0.78, radius: 0.07 }, { y: 0.95, radius: 0.09 }, { y: 1.02, radius: 0.05 }], 8, pottery);
        break;
      }
      case 'bench': {
        d.box([-w, 0.41, -h], [w, 0.46, h], wood, '');
        for (const x of [-w + 0.15, w - 0.15]) d.box([x - 0.03, 0, -h + 0.03], [x + 0.03, 0.41, h - 0.03], wood, 'tb');
        break;
      }
      case 'shelf': {
        for (const x of [-w, w - 0.04]) d.box([x, 0, -h], [x + 0.04, item.height, h], wood);
        d.box([-w + 0.04, 0, -h], [w - 0.04, item.height, -h + 0.02], wood, 'nb');
        const boards = [0.1, 0.56, 1.02, 1.48, item.height - 0.03];
        for (const y of boards) d.box([-w + 0.04, y, -h + 0.02], [w - 0.04, y + 0.03, h], wood, 'lr');
        // Jars and bowls on the shelves.
        boards.slice(0, 4).forEach((y, row) => {
          for (let k = 0; k < 3; k += 1) {
            if ((row + k + index) % 3 === 1) continue;
            const x = -w + 0.25 + k * ((item.width - 0.5) / 2);
            const r = 0.07 + 0.03 * ((row + k) % 2);
            b.turned(x, 0.02, [{ y: y + 0.03, radius: r * 0.8 }, { y: y + 0.03 + r * 1.6, radius: r }, { y: y + 0.03 + r * 2.4, radius: r * 0.6 }], 7, pottery);
          }
        });
        break;
      }
      case 'cupboard': {
        d.box([-w, 0, -h], [w, item.height, h], painted);
        b.beamOnWall(0, 0.1, 0, item.height - 0.1, h, 0.03, 0.01, wood);
        for (const x of [-0.08, 0.08]) d.box([x - 0.015, 1.0, h], [x + 0.015, 1.12, h + 0.03], iron, 'n');
        break;
      }
      case 'chest': {
        d.box([-w, 0, -h], [w, 0.48, h], painted);
        d.box([-w - 0.02, 0.48, -h - 0.02], [w + 0.02, 0.6, h + 0.02], painted, '');
        for (const x of [-w + 0.15, w - 0.15]) {
          d.box([x - 0.03, 0.02, h], [x + 0.03, 0.6, h + 0.025], iron, 'n');
          d.box([x - 0.03, 0.6, -h - 0.02], [x + 0.03, 0.62, h + 0.025], iron, 'b');
        }
        break;
      }
      case 'barrel': {
        const profile = [{ y: 0, radius: 0.26 }, { y: 0.22, radius: 0.295 }, { y: 0.43, radius: 0.31 }, { y: 0.64, radius: 0.295 }, { y: 0.86, radius: 0.26 }];
        b.turned(0, 0, profile, 12, d.look(SURFACE.planks, TONE.plain, 1, true));
        for (const y of [0.1, 0.76]) b.turned(0, 0, [{ y, radius: 0.29 }, { y: y + 0.05, radius: 0.29 }], 12, iron, false);
        break;
      }
      case 'sacks': {
        for (const [x, z, r] of [[-0.24, -0.02, 0.25], [0.25, 0.02, 0.24]] as const) {
          b.turned(x, z, [{ y: 0, radius: r * 0.8 }, { y: 0.18, radius: r }, { y: 0.45, radius: r * 0.85 }, { y: 0.6, radius: r * 0.3 }], 8, d.look(SURFACE.straw, 1));
        }
        break;
      }
      case 'counter': {
        d.box([-w, 0, -h], [w, 0.9, h], wood);
        d.box([-w - 0.03, 0.9, -h - 0.03], [w + 0.03, 0.95, h + 0.05], wood, '');
        b.turned(-0.6, 0, [{ y: 0.95, radius: 0.08 }, { y: 1.15, radius: 0.1 }, { y: 1.24, radius: 0.05 }], 8, pottery);
        d.box([0.2, 0.95, -0.2], [0.7, 1.15, 0.15], d.look(SURFACE.planks, TONE.weathered, 0.9), 'b');
        break;
      }
      case 'bed': {
        d.box([-w, 0, -h], [w, 0.35, h], wood);
        d.box([-w + 0.06, 0.35, -h + 0.05], [w - 0.05, 0.5, h - 0.05], straw, 'b');
        d.box([-w + 0.55, 0.5, -h + 0.03], [w - 0.03, 0.56, h - 0.03], d.look(SURFACE.cloth, index), 'b');
        d.box([-w + 0.12, 0.5, -h + 0.12], [-w + 0.5, 0.62, h - 0.12], straw, 'b');
        d.box([-w, 0, -h], [-w + 0.06, item.height, h], wood);
        d.box([w - 0.06, 0, -h], [w, 0.62, h], wood);
        break;
      }
      case 'workbench': {
        d.box([-w, 0.82, -h], [w, 0.92, h], wood, '');
        legs(w - 0.08, h - 0.08, 0.82, 0.1);
        d.box([-w + 0.08, 0.18, -h + 0.08], [w - 0.08, 0.22, h - 0.08], wood, '');
        d.box([w - 0.32, 0.92, h - 0.2], [w - 0.12, 1.04, h], iron);
        for (const x of [-0.6, -0.4, 0.1]) d.box([x, 0.92, -0.1], [x + 0.04, 0.94, 0.2], iron, 'b');
        d.box([-0.2, 0.92, -0.25], [0.5, 1.0, -0.15], wood);
        break;
      }
      case 'logs':
      case 'firewood': {
        const rows = item.kind === 'logs' ? [3, 2, 1] : [3, 2];
        const size = item.kind === 'logs' ? 0.17 : 0.14;
        rows.forEach((count, row) => {
          for (let k = 0; k < count; k += 1) {
            const z = -h + size / 2 + 0.02 + (k + row * 0.5) * (size + 0.01);
            const y = row * size * 0.92;
            d.box([-w + 0.03 * ((k + row) % 2), y, z - size / 2], [w - 0.03 * (k % 2), y + size, z + size / 2], wood, 'b');
          }
        });
        break;
      }
      case 'stair': {
        // A steep stair up to a closed hatch in the ceiling.
        const top = item.height;
        for (const z of [-h + 0.04, h - 0.04]) {
          const at = (x: number, y: number, side: number): Vector3 => new Vector3(x, y, z + side * 0.03);
          const foot = -w;
          const head = w - 0.12;
          for (const side of [1, -1]) {
            const face = [at(foot, 0, side), at(foot + 0.16, 0, side), at(head + 0.12, top, side), at(head, top, side)];
            b.face(side > 0 ? face : face.reverse(), wood);
          }
          b.face([at(foot, 0, -1), at(foot, 0, 1), at(head, top, 1), at(head, top, -1)], wood);
          b.face([at(foot + 0.16, 0, 1), at(foot + 0.16, 0, -1), at(head + 0.12, top, -1), at(head + 0.12, top, 1)], wood);
        }
        const steps = 10;
        for (let i = 1; i < steps; i += 1) {
          const t = i / steps;
          const x = -w + 0.08 + t * (item.width - 0.2);
          const y = t * top;
          d.box([x - 0.1, y - 0.035, -h + 0.07], [x + 0.1, y, h - 0.07], wood, 'lr');
        }
        d.box([w - 0.95, top - 0.03, -h - 0.05], [w + 0.05, top - 0.005, h + 0.05], grey, 't');
        break;
      }
      case 'stalls': {
        const count = 3;
        const span = item.width / count;
        for (let k = 0; k <= count; k += 1) {
          const x = -w + k * span;
          const x0 = Math.max(-w, x - 0.04);
          const x1 = Math.min(w, x + 0.04);
          d.box([x0, 0, -h], [x1, 1.3, h - 0.35], grey);
          d.box([x0 - 0.04, 0, h - 0.5], [x1 + 0.04, item.height, h - 0.35], wood);
        }
        d.box([-w, 0.5, -h], [w, 0.85, -h + 0.5], wood);
        for (let k = 0; k < count; k += 1) {
          const x = -w + (k + 0.5) * span;
          d.box([x - span * 0.4, 0, -h + 0.6], [x + span * 0.35, 0.05, h - 0.6], straw, 'b');
        }
        break;
      }
      case 'hay': {
        d.box([-w, 0, -h], [w, 1.0, h], straw);
        d.box([-w + 0.25, 1.0, -h + 0.1], [w - 0.35, 1.6, h - 0.25], straw);
        d.box([-w + 0.7, 1.6, -h + 0.3], [w - 0.8, item.height, h - 0.5], straw);
        break;
      }
      case 'cart': {
        d.box([-1.0, 0.6, -0.62], [1.0, 0.68, 0.62], grey, '');
        for (const s of [-1, 1]) d.box([-1.0, 0.68, s > 0 ? 0.58 : -0.62], [1.0, 1.02, s > 0 ? 0.62 : -0.58], grey, '');
        for (const x of [-1.0, 0.96]) d.box([x, 0.68, -0.58], [x + 0.04, 1.02, 0.58], grey, 'tb');
        for (const s of [-1, 1]) {
          d.within(moveTo(-0.15, 0.48, s * 0.7).multiply(new Matrix4().makeRotationX((s * Math.PI) / 2)), () => {
            b.turned(0, 0, [{ y: -0.04, radius: 0.47 }, { y: 0.04, radius: 0.47 }], 14, grey);
          });
          d.box([1.0, 0.6, s * 0.4 - 0.04], [1.48, 0.66, s * 0.4 + 0.04], grey, '');
        }
        break;
      }
    }
  });
}
/** Adds the inside of the ground floor to a house's shape. */
export function addInterior(builder: ShapeBuilder, index: number): void {
  const plan = planInterior(index);
  const barn = index === BARN;
  const d = new Interior(builder, daylightFor(plan), lampLightFor(plan));
  const floor = barn ? d.look(SURFACE.planks, TONE.plain) : d.look(SURFACE.blocks, TONE.trodden);
  for (const room of plan.rooms) d.level(room, INDOOR_FLOOR, floor);
  for (const { along, at, doorway } of plan.partitions) {
    const strip = along === 'x' ? rect(doorway.from, at - PARTITION / 2, doorway.to, at + PARTITION / 2) : rect(at - PARTITION / 2, doorway.from, at + PARTITION / 2, doorway.to);
    d.level(strip, INDOOR_FLOOR, floor);
  }
  groundFloorSides(index).forEach((facade) => drawOuterWall(d, facade, barn));
  for (const partition of plan.partitions) drawPartition(d, partition);
  drawCeiling(d, plan);
  drawFloorAbove(builder, plan);
  for (const item of plan.furniture) drawFurniture(d, item, index);
  for (const light of plan.lights) if (!light.fire) drawLantern(d, light);
}

/** A house's shape with its ground floor inside, and without the doors, which are drawn apart. */
export function createInsideGeometry(index: number): BufferGeometry {
  const builder = buildHouse(index, 0, true);
  addInterior(builder, index);
  return builder.build();
}

// ---------------------------------------------------------------------------------------
// Solid shapes
// ---------------------------------------------------------------------------------------

/** Solid boxes of furniture: one for most pieces, several where people can step between the parts. */
function furnitureBoxes(item: Furniture): [Triple, Triple][] {
  const w = item.width / 2;
  const h = item.depth / 2;
  switch (item.kind) {
    case 'table': {
      const l = (item.width - 0.3) / 2;
      return [
        [[-l, 0, -0.4], [l, 0.78, 0.4]],
        [[-l + 0.05, 0, 0.57], [l - 0.05, 0.47, 0.87]],
        [[-l + 0.05, 0, -0.87], [l - 0.05, 0.47, -0.57]],
      ];
    }
    case 'stalls': {
      const boxes: [Triple, Triple][] = [[[-w, 0, -h], [w, 0.85, -h + 0.5]]];
      for (let k = 0; k <= 3; k += 1) {
        const x = -w + (k * item.width) / 3;
        boxes.push([[Math.max(-w, x - 0.08), 0, -h], [Math.min(w, x + 0.08), 1.3, h - 0.35]]);
      }
      return boxes;
    }
    case 'cart':
      return [[[-1.0, 0, -0.75], [1.5, 1.02, 0.75]]];
    default:
      return [[[-w, 0, -h], [w, item.height, h]]];
  }
}

/**
 * The ground floor as solid shapes: floor, outer walls with their doorways, a step before
 * each door, inner walls and furniture. Above the ceiling the house stays one solid block.
 */
export function interiorSolids(index: number, matrix: Matrix4): Solid[] {
  const type = HOUSE_TYPES[index];
  const plan = planInterior(index);
  const solids: Solid[] = [];
  const half = type.width / 2;
  solids.push(boxSolid('house', matrix, [-half, -FOUNDATION_DEPTH, -type.depth / 2], [half, INDOOR_FLOOR, type.depth / 2]));
  for (const facade of groundFloorSides(index)) {
    const frame = matrix.clone().multiply(turnY(facade.angle));
    const { area, distance } = facade;
    const inner = distance - HOUSE_WALL;
    const doors = facade.openings.filter(({ kind }) => kind !== 'window').sort((a, b) => a.left - b.left);
    let start = area.left;
    for (const door of doors) {
      solids.push(boxSolid('house', frame, [start, INDOOR_FLOOR - 0.01, inner], [door.left, INDOOR_CEILING, distance]));
      solids.push(boxSolid('house', frame, [door.left, door.top, inner], [door.right, INDOOR_CEILING, distance]));
      // Feet stand on the step; the body glides up a ramp hidden inside it, as on stairs.
      const step = door.kind === 'door' ? 0.2 : 0.08;
      const [l, r] = [door.left - step, door.right + step];
      const [back, front] = [distance - 0.02, distance + 0.34];
      solids.push({ ...boxSolid('house', frame, [l, -0.5, back], [r, door.bottom, front]), onlyForFeet: true });
      solids.push(
        solidFrom('house', frame, [
          [l, -0.5, back], [r, -0.5, back], [l, door.bottom, back], [r, door.bottom, back],
          [l, -0.5, front], [r, -0.5, front], [l, 0, front], [r, 0, front],
        ]),
      );
      start = door.right;
    }
    solids.push(boxSolid('house', frame, [start, INDOOR_FLOOR - 0.01, inner], [area.right, INDOOR_CEILING, distance]));
  }
  for (const { along, at, from, to, doorway } of plan.partitions) {
    const frame = along === 'x' ? matrix.clone().multiply(moveTo(0, 0, at)) : matrix.clone().multiply(moveTo(at, 0, 0)).multiply(turnY(-Math.PI / 2));
    const p = PARTITION / 2;
    solids.push(boxSolid('house', frame, [from, INDOOR_FLOOR - 0.01, -p], [doorway.from, INDOOR_CEILING, p]));
    solids.push(boxSolid('house', frame, [doorway.to, INDOOR_FLOOR - 0.01, -p], [to, INDOOR_CEILING, p]));
    solids.push(boxSolid('house', frame, [doorway.from, DOORWAY_TOP, -p], [doorway.to, INDOOR_CEILING, p]));
  }
  for (const item of plan.furniture) {
    const frame = matrix.clone().multiply(moveTo(item.x, INDOOR_FLOOR, item.z)).multiply(turnY(item.turn));
    for (const [from, to] of furnitureBoxes(item)) solids.push(boxSolid('furniture', frame, from, to));
  }
  return solids;
}
