import { Matrix4, Vector3, type BufferGeometry } from 'three';
import {
  BARN,
  FOUNDATION_DEPTH,
  GROUND_FLOOR_HEIGHT,
  HOUSE_TYPES,
  INDOOR_CEILING,
  INDOOR_FLOOR,
  UPPER_FLOOR_HEIGHT,
  frontBays,
  wallHeightOf,
  type HouseType,
} from '../landscape/HouseTypes';
import { SeededRandom } from '../WorldSeed';
import { SURFACE, ShapeBuilder, TONE, type Look, type Opening } from './ShapeBuilder';

/** 0 shows every window frame and beam, 1 is for across the street, 2 for across the town. */
export type HouseLevel = 0 | 1 | 2;
export const HOUSE_LEVELS = 3;

const COTTAGE = 6;
/** Metres the roof reaches past the walls. */
export const EAVES = 0.45;
/** The lowest part of a roof is a little flatter, starting this far inside the wall. */
const FLARE = 0.55;
const FLARE_SLOPE = 0.68;

export interface RoofShape {
  /** Half the distance between the walls that carry the roof. */
  halfSpan: number;
  height: number;
  /** The upper floors reach out over the street, so the roof sits a little forward. */
  forward: number;
  /** Half the length of the ridge. */
  halfLength: number;
}

/** Shared by the drawn roof and the solid one. */
export function roofShapeOf(type: HouseType): RoofShape {
  const depth = type.depth + type.overhang;
  const halfSpan = (type.gableFront ? type.width : depth) / 2;
  return {
    halfSpan,
    height: halfSpan * type.roofSlope,
    forward: type.overhang / 2,
    halfLength: (type.gableFront ? depth : type.width) / 2,
  };
}

export interface HouseOpening extends Opening {
  kind: 'window' | 'door' | 'gateway';
  light: number;
  shutters: boolean;
}

/** Barn gateways are this high, a little below the boards of the loft. */
const GATEWAY_TOP = INDOOR_CEILING - 0.1;

/** One storey of one side of a house, drawn as a wall that faces +Z. */
export interface Facade {
  /** Turn around the vertical axis that makes this side face +Z. */
  angle: number;
  distance: number;
  area: Opening;
  openings: HouseOpening[];
  isGroundFloor: boolean;
}

/** Decides where doors and windows go. The same for every level of detail. */
function planFacades(type: HouseType, index: number): Facade[] {
  const random = new SeededRandom(700 + index * 31);
  const facades: Facade[] = [];
  const isBarn = index === BARN;
  for (let floor = 0; floor < type.floors; floor += 1) {
    const isGroundFloor = floor === 0;
    const bottom = isGroundFloor ? -FOUNDATION_DEPTH : GROUND_FLOOR_HEIGHT + (floor - 1) * UPPER_FLOOR_HEIGHT;
    const top = GROUND_FLOOR_HEIGHT + floor * UPPER_FLOOR_HEIGHT;
    const level = isGroundFloor ? 0 : bottom;
    const front = type.depth / 2 + (isGroundFloor ? 0 : type.overhang);
    const back = type.depth / 2;
    const half = type.width / 2;
    const sides = [
      { angle: 0, distance: front, left: -half, right: half },
      { angle: Math.PI / 2, distance: half, left: -front, right: back },
      { angle: Math.PI, distance: back, left: -half, right: half },
      { angle: -Math.PI / 2, distance: half, left: -back, right: front },
    ];
    sides.forEach(({ angle, distance, left, right }, side) => {
      const openings: HouseOpening[] = [];
      const width = right - left;
      const facesStreet = side === 0;
      const isFlank = side === 1 || side === 3;
      const bays = Math.max(1, Math.round(width / (isBarn ? 5 : 2.35)));
      const doorBay = facesStreet && isGroundFloor ? frontBays(index).doorBay : -1;
      for (let bay = 0; bay < bays; bay += 1) {
        const middle = left + ((bay + 0.5) / bays) * width;
        const light = random.next();
        const roll = random.next();
        if (isBarn) {
          if (bay === doorBay || (side === 2 && bay === 1)) {
            openings.push({ kind: 'gateway', light, shutters: false, left: middle - 1.7, right: middle + 1.7, bottom: INDOOR_FLOOR, top: GATEWAY_TOP });
          }
          continue;
        }
        if (bay === doorBay || (side === 2 && isGroundFloor && bay === 0)) {
          openings.push({ kind: 'door', light, shutters: false, left: middle - 0.52, right: middle + 0.52, bottom: INDOOR_FLOOR, top: 2.26 });
          continue;
        }
        // Houses stand wall to wall, so their flanks have few windows.
        if (isFlank && (isGroundFloor || roll < 0.45)) continue;
        if (side === 2 && roll < 0.2) continue;
        const halfWidth = isGroundFloor && facesStreet ? 0.6 : 0.46;
        const sill = level + (isGroundFloor ? 0.95 : 0.82);
        openings.push({
          kind: 'window',
          light,
          shutters: facesStreet && (type.timber < 2 || isGroundFloor) && width / bays > 2,
          left: middle - halfWidth,
          right: middle + halfWidth,
          bottom: sill,
          top: sill + (isGroundFloor ? 1.3 : 1.28),
        });
      }
      facades.push({ angle, distance, area: { left, right, bottom, top }, openings, isGroundFloor });
    });
  }
  return facades;
}

/**
 * The four sides of the ground floor with their doors and windows. Side 0 is the front,
 * 1 faces +X, 2 the back and 3 faces -X; each is described as a wall facing +Z, turned
 * by `angle`.
 */
export function groundFloorSides(index: number): Facade[] {
  return planFacades(HOUSE_TYPES[index], index).filter(({ isGroundFloor }) => isGroundFloor);
}

const smooth = (low: number, high: number, value: number): number => {
  const t = Math.min(1, Math.max(0, (value - low) / (high - low)));
  return t * t * (3 - 2 * t);
};

/** Walls are darker near the ground, under the eaves and beneath an overhanging floor. */
function wallShade(type: HouseType, facade: Facade): (point: Vector3) => number {
  const eaves = wallHeightOf(type);
  const sheltered = facade.isGroundFloor && facade.angle === 0 && type.overhang > 0;
  return ({ y }) => {
    const ground = 0.62 + 0.38 * smooth(-0.1, 1.5, y);
    const roof = 1 - 0.4 * smooth(eaves - 0.9, eaves, y);
    const overhang = sheltered ? 1 - 0.5 * smooth(GROUND_FLOOR_HEIGHT - 1.2, GROUND_FLOOR_HEIGHT, y) : 1;
    return ground * roof * overhang;
  };
}

/** Doors and gateways are set this far into the wall. */
export const DOOR_RECESS = 0.22;
/** Window glass is set this far into the wall. */
export const GLASS_RECESS = 0.13;

/**
 * @param leaf false leaves out the door itself, for a house whose doors are drawn on their
 *   own so that they can open
 */
function addOpening(
  builder: ShapeBuilder,
  opening: HouseOpening,
  z: number,
  level: HouseLevel,
  shade: (p: Vector3) => number,
  leaf = true,
): void {
  const { left, right, bottom, top, kind, light, shutters } = opening;
  const width = right - left;
  const detailed = level === 0;
  if (kind !== 'window') {
    const depth = detailed ? DOOR_RECESS : 0;
    const look: Look = { surface: SURFACE.planks, tone: kind === 'door' ? TONE.painted : TONE.weathered, shade: detailed ? 0.72 : 0.6, upright: true };
    if (leaf) builder.quad([left, bottom, z - depth], [right, bottom, z - depth], [right, top, z - depth], [left, top, z - depth], look);
    if (!detailed) return;
    builder.reveal(opening, z, depth, { surface: SURFACE.blocks, tone: TONE.trim, shade: 0.55 });
    const stone: Look = { surface: SURFACE.blocks, tone: TONE.trim, shade };
    const wood: Look = { surface: SURFACE.planks, shade };
    // Frame, threshold and strap hinges.
    for (const side of [left - 0.09, right + 0.09]) builder.beamOnWall(side, bottom, side, top, z, 0.18, 0.06, kind === 'door' ? stone : wood);
    builder.beamOnWall(left - 0.24, top + 0.11, right + 0.24, top + 0.11, z, 0.22, 0.08, wood);
    // A stone step before the door, level with the floor inside.
    const step = kind === 'door' ? 0.2 : 0.08;
    builder.box([left - step, -0.5, z - 0.1], [right + step, bottom, z + 0.34], { ...stone, shade: 0.8 }, 'bn');
    if (!leaf) return;
    const iron: Look = { surface: SURFACE.iron, shade: 0.8 };
    for (const at of [0.2, 0.78]) {
      const y = bottom + (top - bottom) * at;
      builder.beamOnWall(left + 0.04, y, left + width * 0.62, y, z - depth, 0.05, 0.012, iron);
    }
    builder.beamOnWall(right - 0.14, bottom + 0.95, right - 0.14, bottom + 1.13, z - depth, 0.035, 0.05, iron);
    return;
  }

  const depth = detailed ? GLASS_RECESS : 0;
  const glass: Look = { surface: SURFACE.glass, light, shade: 1 };
  builder.pane(opening, z - depth, glass, width > 1 ? 3 : 2, 3);
  const wood: Look = { surface: SURFACE.planks, shade };
  if (detailed) {
    builder.reveal(opening, z, depth, { surface: SURFACE.planks, shade: 0.6 });
    builder.box([left - 0.12, bottom - 0.08, z], [right + 0.12, bottom, z + 0.11], { surface: SURFACE.blocks, tone: TONE.trim, shade }, 'n');
    builder.beamOnWall(left - 0.12, top + 0.07, right + 0.12, top + 0.07, z, 0.14, 0.055, wood);
  }
  if (shutters && level < 2) {
    const leaf = width * 0.5;
    const look: Look = { surface: SURFACE.planks, tone: TONE.painted, shade, upright: true };
    for (const x0 of [left - leaf - 0.05, right + 0.05]) {
      if (detailed) {
        builder.box([x0, bottom - 0.02, z], [x0 + leaf, top + 0.02, z + 0.065], look, 'n');
        for (const at of [0.2, 0.8]) {
          const y = bottom + (top - bottom) * at;
          builder.beamOnWall(x0 + 0.04, y, x0 + leaf - 0.04, y, z + 0.065, 0.09, 0.02, look);
        }
      } else {
        builder.beamOnWall(x0 + leaf / 2, bottom, x0 + leaf / 2, top, z, leaf, 0.045, look);
      }
    }
  }
}

/** Oak posts, rails and slanting braces, laid out around the windows as carpenters did. */
function addTimberFrame(builder: ShapeBuilder, facade: Facade, type: HouseType, level: HouseLevel, shade: (p: Vector3) => number): void {
  const { area, openings, distance: z } = facade;
  const wood: Look = { surface: SURFACE.planks, shade };
  const thick = level === 0 ? 1 : 0.68;
  const post = 0.2;
  const bottom = Math.max(0.5, area.bottom);
  const posts = new Set<number>([area.left + post / 2, area.right - post / 2]);
  const windows = openings.filter(({ kind }) => kind === 'window');
  for (const { left, right, shutters, kind } of openings) {
    if (kind === 'gateway' || !shutters) {
      posts.add(left - post * 0.45);
      posts.add(right + post * 0.45);
    }
  }
  const sorted = [...posts].sort((a, b) => a - b);
  for (let i = 0; i < sorted.length - 1; i += 1) {
    const gap = sorted[i + 1] - sorted[i];
    const blocked = openings.some((o) => o.left < sorted[i + 1] && o.right > sorted[i]);
    if (gap > 2.3 && !blocked) posts.add((sorted[i] + sorted[i + 1]) / 2);
  }
  for (const x of posts) builder.beamOnWall(x, bottom, x, area.top, z, post, 0.06 * thick, wood);
  for (const y of [bottom + 0.11, area.top - 0.11]) {
    builder.beamOnWall(area.left, y, area.right, y, z, 0.22, 0.052 * thick, wood);
  }
  if (windows.length > 0) {
    const sill = windows[0].bottom - 0.07;
    const lintel = windows[0].top + 0.07;
    const ends = [...posts].sort((a, b) => a - b);
    for (let i = 0; i < ends.length - 1; i += 1) {
      const inWindow = openings.some((o) => o.left < ends[i + 1] - 0.02 && o.right > ends[i] + 0.02);
      builder.beamOnWall(ends[i], sill, ends[i + 1], sill, z, 0.13, 0.046 * thick, wood);
      if (inWindow) builder.beamOnWall(ends[i], lintel, ends[i + 1], lintel, z, 0.13, 0.046 * thick, wood);
    }
  }
  if (type.timber < 2) return;
  const ends = [...posts].sort((a, b) => a - b);
  for (let i = 0; i < ends.length - 1; i += 1) {
    const [a, b] = [ends[i], ends[i + 1]];
    const blocked = openings.some((o) => o.left < b - 0.02 && o.right > a + 0.02);
    if (blocked || b - a < 0.5 || b - a > 2.8) continue;
    const leansRight = (a + b) / 2 < (area.left + area.right) / 2;
    const foot = leansRight ? b : a;
    const head = leansRight ? a : b;
    builder.beamOnWall(foot, bottom + 0.2, head, area.top - 0.2, z, 0.15, 0.04 * thick, wood);
  }
}

/** The triangular end of a house, in the XY plane facing +Z, with or without a window. */
function addGable(builder: ShapeBuilder, half: number, base: number, height: number, z: number, look: Look, window: HouseOpening | null, level: HouseLevel): void {
  const edge = (y: number): number => half * (1 - (y - base) / height);
  const at = (x: number, y: number): Vector3 => new Vector3(x, y, z);
  const peak = at(0, base + height);
  if (!window) {
    builder.face([at(-half, base), at(half, base), peak], look);
  } else {
    const { left, right, bottom, top } = window;
    builder.face([at(-half, base), at(half, base), at(edge(bottom), bottom), at(-edge(bottom), bottom)], look);
    builder.face([at(-edge(bottom), bottom), at(left, bottom), at(left, top), at(-edge(top), top)], look);
    builder.face([at(right, bottom), at(edge(bottom), bottom), at(edge(top), top), at(right, top)], look);
    builder.face([at(-edge(top), top), at(edge(top), top), peak], look);
    addOpening(builder, window, z, level, () => 1);
  }
}

interface RoofOptions {
  halfSpan: number;
  height: number;
  base: number;
  /** Ends of the ridge along X. */
  from: number;
  to: number;
  tone?: number;
  level: HouseLevel;
}

/** A pitched roof with its ridge along X: tiles, boards underneath, and edge boards. */
export function addRoof(builder: ShapeBuilder, { halfSpan, height, base, from, to, tone, level }: RoofOptions): void {
  const slope = height / halfSpan;
  const inner = halfSpan - FLARE;
  const outer = halfSpan + EAVES;
  const breakY = base + FLARE * slope;
  const eaveY = breakY - (FLARE + EAVES) * slope * FLARE_SLOPE;
  const ridgeY = base + height + 0.04;
  const thick = 0.12;
  const tiles: Look = { surface: SURFACE.tiles, tone };
  const x0 = from - 0.32;
  const x1 = to + 0.32;
  // Old ridges sag a little between the gables.
  const steps = level === 0 ? 4 : 1;
  const sag = (t: number): number => (level === 0 ? -0.07 * Math.sin(Math.PI * t) : 0);
  for (const side of [1, -1]) {
    const at = (t: number, across: number, y: number): Vector3 => new Vector3(x0 + (x1 - x0) * t, y + sag(t), across * side);
    const strip = (acrossLow: number, yLow: number, acrossHigh: number, yHigh: number, look: Look, flip = false): void => {
      for (let i = 0; i < steps; i += 1) {
        const a = i / steps;
        const b = (i + 1) / steps;
        const points = [at(a, acrossLow, yLow), at(b, acrossLow, yLow), at(b, acrossHigh, yHigh), at(a, acrossHigh, yHigh)];
        builder.face(side > 0 !== flip ? points : points.reverse(), look);
      }
    };
    strip(inner, breakY, 0, ridgeY, tiles);
    strip(outer, eaveY, inner, breakY, tiles);
    if (level < 2) {
      strip(outer, eaveY - thick, outer, eaveY, { ...tiles, shade: 0.55 });
      strip(outer, eaveY - thick, halfSpan - 0.05, base - 0.02, { surface: SURFACE.planks, tone: TONE.weathered, shade: 0.4 }, true);
    }
    // Boards along the slanting edges at both ends.
    for (const [x, facing] of [[x0, -1], [x1, 1]] as const) {
      const edge = (across: number, y: number): Vector3 => new Vector3(x, y, across * side);
      const deep = 0.24;
      const board: Look = { surface: SURFACE.planks, tone: TONE.weathered, shade: 0.85 };
      for (const [aAcross, aY, bAcross, bY] of [[outer, eaveY, inner, breakY], [inner, breakY, 0, ridgeY]] as const) {
        const points = [edge(aAcross, aY - deep), edge(bAcross, bY - deep), edge(bAcross, bY + 0.02), edge(aAcross, aY + 0.02)];
        builder.face(facing * side > 0 ? points : points.reverse(), board);
        if (level === 0) {
          const inside = points.map((p) => new Vector3(p.x - facing * 0.05, p.y, p.z)).reverse();
          builder.face(inside, { ...board, shade: 0.45 });
          // The underside of the tiles that reach past the wall.
          const wallX = facing > 0 ? to : from;
          const under = [
            new Vector3(x, aY - 0.1, aAcross * side),
            new Vector3(wallX, aY - 0.1, aAcross * side),
            new Vector3(wallX, bY - 0.1, bAcross * side),
            new Vector3(x, bY - 0.1, bAcross * side),
          ];
          builder.face(facing * side > 0 ? under : under.reverse(), { ...board, shade: 0.35 });
        }
      }
    }
  }
  if (level === 0) {
    // Rounded ridge tiles.
    for (let i = 0; i < steps; i += 1) {
      const a = x0 + ((x1 - x0) * i) / steps;
      const b = x0 + ((x1 - x0) * (i + 1)) / steps;
      const ya = ridgeY + sag(i / steps);
      const yb = ridgeY + sag((i + 1) / steps);
      const rim = [[-0.17, -0.12], [-0.09, 0.06], [0.09, 0.06], [0.17, -0.12]];
      for (let k = 0; k < 3; k += 1) {
        const [z0, h0] = rim[k];
        const [z1, h1] = rim[k + 1];
        builder.face(
          [new Vector3(a, ya + h1, z1), new Vector3(b, yb + h1, z1), new Vector3(b, yb + h0, z0), new Vector3(a, ya + h0, z0)],
          { ...tiles, shade: 0.9 },
        );
      }
    }
  }
}

/** A little house of its own on the front slope of the roof, with one window. */
function addDormer(builder: ShapeBuilder, x: number, roof: RoofShape, base: number, light: number, level: HouseLevel): void {
  const slope = roof.height / roof.halfSpan;
  const half = 0.72;
  const front = roof.halfSpan * 0.62;
  const heightAt = (z: number): number => base + (roof.halfSpan - z) * slope;
  const depthAt = (y: number): number => roof.halfSpan - (y - base) / slope;
  const foot = heightAt(front) - 0.05;
  const top = foot + 1.32;
  const ridge = top + half * 1.05;
  builder.within(new Matrix4().makeTranslation(x, 0, 0), () => {
    const plaster: Look = { surface: SURFACE.plaster };
    const window: HouseOpening = { kind: 'window', light, shutters: false, left: -0.42, right: 0.42, bottom: foot + 0.22, top: foot + 1.2 };
    builder.wallWithOpenings({ left: -half, right: half, bottom: foot, top }, front, [window], plaster);
    addOpening(builder, window, front, level, () => 1);
    builder.face([new Vector3(-half, top, front), new Vector3(half, top, front), new Vector3(0, ridge, front)], plaster);
    for (const side of [-1, 1]) {
      const wall = [new Vector3(half * side, foot, front), new Vector3(half * side, top, depthAt(top)), new Vector3(half * side, top, front)];
      builder.face(side > 0 ? wall : wall.reverse(), { ...plaster, shade: 0.75 });
      const reach = half + 0.2;
      const eave = top - 0.2 * 1.05;
      const slopeFace = [
        new Vector3(reach * side, eave, front + 0.28),
        new Vector3(reach * side, eave, depthAt(eave) + 0.02),
        new Vector3(0, ridge, depthAt(ridge) + 0.02),
        new Vector3(0, ridge, front + 0.28),
      ];
      builder.face(side > 0 ? slopeFace : slopeFace.reverse(), { surface: SURFACE.tiles });
      const board = [
        new Vector3(reach * side, eave - 0.15, front + 0.28),
        new Vector3(reach * side, eave + 0.01, front + 0.28),
        new Vector3(0, ridge + 0.01, front + 0.28),
        new Vector3(0, ridge - 0.15, front + 0.28),
      ];
      builder.face(side > 0 ? board : board.reverse(), { surface: SURFACE.planks, shade: 0.9 });
    }
  });
}

function addChimney(builder: ShapeBuilder, x: number, z: number, from: number, top: number, level: HouseLevel): void {
  const look: Look = { surface: SURFACE.rubble, shade: ({ y }) => (y > top - 0.5 ? 0.75 : 1) };
  builder.box([x - 0.42, from, z - 0.34], [x + 0.42, top, z + 0.34], look, 'b');
  if (level === 2) return;
  builder.box([x - 0.52, top, z - 0.44], [x + 0.52, top + 0.14, z + 0.44], { surface: SURFACE.blocks, tone: TONE.trim });
  if (level === 1) return;
  for (const offset of [-0.2, 0.2]) {
    builder.turned(x + offset, z, [{ y: top + 0.14, radius: 0.13 }, { y: top + 0.52, radius: 0.1 }], 7, { surface: SURFACE.tiles, shade: 0.7 });
  }
}

/**
 * Builds one kind of house. Its door faces +Z and Y = 0 is the ground in front of it.
 * @param ownDoors leaves out the doors of the ground floor, which are then drawn on their own
 */
export function buildHouse(index: number, level: HouseLevel, ownDoors = false): ShapeBuilder {
  const type = HOUSE_TYPES[index];
  const builder = new ShapeBuilder();
  const roof = roofShapeOf(type);
  const wallTop = wallHeightOf(type);
  const isBarn = index === BARN;
  const random = new SeededRandom(900 + index * 17);

  for (const facade of planFacades(type, index)) {
    const shade = wallShade(type, facade);
    const { area, distance, openings, isGroundFloor } = facade;
    builder.within(new Matrix4().makeRotationY(facade.angle), () => {
      const rows = isGroundFloor ? [0, 1.1, 2.1] : [area.top - 0.7];
      const coarse = level === 2 ? (isGroundFloor ? [0.8] : []) : rows;
      const upper: Look = isBarn ? { surface: SURFACE.planks, tone: TONE.weathered, shade, upright: true } : { surface: SURFACE.plaster, shade };
      if (isGroundFloor && (isBarn || index === COTTAGE)) {
        // Only the foot of the wall is stone.
        const plinth = 0.55;
        builder.wallWithOpenings({ ...area, top: plinth }, distance + 0.03, openings, { surface: SURFACE.rubble, shade }, coarse);
        builder.wallWithOpenings({ ...area, bottom: plinth }, distance, openings, upper, coarse);
      } else {
        builder.wallWithOpenings(area, distance, openings, isGroundFloor ? { surface: SURFACE.rubble, shade } : upper, coarse);
      }
      for (const opening of openings) addOpening(builder, opening, distance, level, shade, !(ownDoors && isGroundFloor));
      const framed = type.timber > 0 && (!isGroundFloor || isBarn);
      if (framed && level < 2) addTimberFrame(builder, facade, type, level, shade);
      if (isGroundFloor && !isBarn && level === 0) {
        // Large pale stones strengthen the corners.
        for (const x of [area.left + 0.17, area.right - 0.17]) {
          builder.beamOnWall(x, 0, x, area.top, distance, 0.34, 0.035, { surface: SURFACE.blocks, tone: TONE.trim, shade, print: 2.1 });
        }
      }
    });
  }

  if (type.overhang > 0 && level < 2) {
    const z0 = type.depth / 2;
    const z1 = z0 + type.overhang;
    const half = type.width / 2;
    const y = GROUND_FLOOR_HEIGHT;
    builder.quad([-half, y, z0], [half, y, z0], [half, y, z1], [-half, y, z1], { surface: SURFACE.planks, shade: 0.3 });
    if (level === 0) {
      const count = Math.round(type.width / 0.85);
      for (let i = 0; i <= count; i += 1) {
        const x = -half + 0.12 + ((type.width - 0.24) * i) / count;
        builder.box([x - 0.08, y - 0.17, z0 - 0.05], [x + 0.08, y, z1 + 0.07], { surface: SURFACE.planks, shade: 0.55 }, 'nt');
      }
    }
  }

  const gableLook: Look = isBarn ? { surface: SURFACE.planks, tone: TONE.weathered, upright: true } : { surface: SURFACE.plaster };
  const frontZ = type.depth / 2 + (type.floors > 1 ? type.overhang : 0);
  const atticWindow = (): HouseOpening => ({
    kind: 'window', light: random.next(), shutters: false, left: -0.4, right: 0.4, bottom: wallTop + 0.75, top: wallTop + 1.8,
  });
  const ends = type.gableFront
    ? [{ angle: 0, distance: frontZ, shift: 0 }, { angle: Math.PI, distance: type.depth / 2, shift: 0 }]
    : [
        { angle: Math.PI / 2, distance: type.width / 2, shift: -roof.forward },
        { angle: -Math.PI / 2, distance: type.width / 2, shift: roof.forward },
      ];
  for (const { angle, distance, shift } of ends) {
    builder.within(new Matrix4().makeRotationY(angle).multiply(new Matrix4().makeTranslation(shift, 0, 0)), () => {
      addGable(builder, roof.halfSpan, wallTop, roof.height, distance, gableLook, isBarn ? null : atticWindow(), level);
      if (type.timber === 0 || level === 2) return;
      const wood: Look = { surface: SURFACE.planks, shade: 0.95 };
      const thick = level === 0 ? 0.05 : 0.038;
      const collar = wallTop + roof.height * 0.52;
      const reach = roof.halfSpan * 0.46;
      builder.beamOnWall(-reach, collar, reach, collar, distance, 0.18, thick, wood);
      builder.beamOnWall(0, collar, 0, wallTop + roof.height - 0.2, distance, 0.17, thick * 0.9, wood);
      builder.beamOnWall(-roof.halfSpan, wallTop + 0.1, roof.halfSpan, wallTop + 0.1, distance, 0.22, thick, wood);
      for (const side of [-1, 1]) {
        builder.beamOnWall(side * 0.52, wallTop + 0.2, side * 0.52, collar, distance, 0.15, thick * 0.9, wood);
        if (type.timber > 1) {
          builder.beamOnWall(side * roof.halfSpan * 0.62, wallTop + 0.2, side * 0.6, collar - 0.1, distance, 0.14, thick * 0.8, wood);
        }
      }
    });
  }

  const placeRoof = type.gableFront
    ? new Matrix4().makeTranslation(0, 0, roof.forward).multiply(new Matrix4().makeRotationY(Math.PI / 2))
    : new Matrix4().makeTranslation(0, 0, roof.forward);
  builder.within(placeRoof, () => {
    addRoof(builder, { halfSpan: roof.halfSpan, height: roof.height, base: wallTop, from: -roof.halfLength, to: roof.halfLength, level });
    for (let i = 0; i < type.dormers; i += 1) {
      const x = ((i + 0.5) / type.dormers - 0.5) * roof.halfLength * 1.7;
      addDormer(builder, x, roof, wallTop, random.next(), level);
    }
    if (isBarn) return;
    const peak = wallTop + roof.height;
    const along = roof.halfLength * (type.gableFront ? 0.3 : 0.62);
    addChimney(builder, along, -0.75, peak - 2.2, peak + 0.95, level);
    if (type.width > 11) addChimney(builder, -along, -0.75, peak - 2.2, peak + 0.85, level);
  });
  return builder;
}

export function createHouseGeometry(index: number, level: HouseLevel): BufferGeometry {
  return buildHouse(index, level).build();
}
