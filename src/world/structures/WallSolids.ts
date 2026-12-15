import { Matrix4 } from 'three';
import { WALL, type TownWall } from '../landscape/TownPlan';
import { boxSolid, roundSolid, solidFrom, type BuiltThing, type Corner, type Solid } from './Solids';
import {
  GATEHOUSE,
  PARAPET_LOW,
  PARAPET_REACH,
  PARAPET_THICKNESS,
  STAIR_OUTER,
  STAIR_RAIL,
  STAIR_RAIL_HEIGHT,
  WALL_ROOTS,
  archHeight,
  halfThickness,
  walkwayAngles,
  type GroundAt,
  type WallSection,
} from './WallLayout';

type Height = (x: number) => number;

/** A block along X whose top and bottom slope with the walkway. */
function sloped(thing: BuiltThing, matrix: Matrix4, x0: number, x1: number, z0: number, z1: number, low: Height, high: Height): Solid {
  const corners: Corner[] = [];
  for (const x of [x0, x1]) for (const z of [z0, z1]) corners.push([x, low(x), z], [x, high(x), z]);
  return solidFrom(thing, matrix, corners);
}

/** Cuts the parapets just high enough to keep a walker in, but low enough to look over. */
function parapets(section: WallSection, x0: number, x1: number, gap: readonly [number, number] | null): Solid[] {
  const { matrix, topAt } = section;
  const edge = halfThickness(0);
  const low: Height = (x) => topAt(x) - 0.3;
  const high: Height = (x) => topAt(x) + PARAPET_LOW;
  const outer = edge + PARAPET_REACH;
  const solids = [sloped('great wall', matrix, x0, x1, outer - PARAPET_THICKNESS, outer, low, high)];
  const pieces: [number, number][] = gap ? [[x0, gap[0]], [gap[1], x1]] : [[x0, x1]];
  for (const [a, b] of pieces) solids.push(sloped('great wall', matrix, a, b, -edge, -edge + 0.42, low, high));
  return solids;
}

/** Everything solid about one section: wall, parapets, gatehouse and stairs. */
export function sectionSolids(section: WallSection): Solid[] {
  const { half, matrix, topAt, lowestGround, gateName, stairs } = section;
  const foot = lowestGround - WALL_ROOTS;
  const solids: Solid[] = [];
  const isGate = gateName !== null;
  const runs: [number, number][] = isGate
    ? [[-half, -GATEHOUSE.halfWidth], [GATEHOUSE.halfWidth, half]]
    : [[-half, half]];
  for (const [x0, x1] of runs) {
    const corners: Corner[] = [];
    for (const x of [x0, x1]) {
      const top = topAt(x);
      for (const side of [-1, 1]) {
        corners.push([x, foot, side * halfThickness(top - foot)], [x, top, side * halfThickness(0)]);
      }
    }
    solids.push(solidFrom('great wall', matrix, corners));
    solids.push(...parapets(section, x0, x1, stairs ? [stairs.landingTo, stairs.landingFrom] : null));
  }

  if (isGate) {
    const { halfWidth, halfDepth } = GATEHOUSE;
    const ground = section.groundAt(0, 0);
    const opening = WALL.gateWidth / 2;
    for (const side of [-1, 1]) {
      const [x0, x1] = side < 0 ? [-halfWidth, -opening] : [opening, halfWidth];
      solids.push(sloped('town gate', matrix, x0, x1, -halfDepth, halfDepth, () => foot, topAt));
      // The open leaf of the gate stands against the side of the passage.
      const door = (opening - 0.32) * side;
      solids.push(boxSolid('town gate', matrix, [Math.min(door, opening * side), ground, -halfDepth + 0.5], [Math.max(door, opening * side), ground + 9.1, -halfDepth + 4.9]));
      solids.push(sloped('town gate', matrix, -halfWidth, halfWidth, halfDepth * side + (side > 0 ? -0.05 : -PARAPET_REACH), halfDepth * side + (side > 0 ? PARAPET_REACH : 0.05), (x) => topAt(x) - 0.3, (x) => topAt(x) + PARAPET_LOW));
      for (const z of [-1, 1]) {
        const [z0, z1] = z > 0 ? [halfThickness(0) + 0.1, halfDepth] : [-halfDepth, -halfThickness(0)];
        const x = side > 0 ? halfWidth - 0.45 : -halfWidth;
        solids.push(boxSolid('town gate', matrix, [x, topAt(x) - 0.3, z0], [x + 0.45, topAt(x) + PARAPET_LOW, z1]));
      }
    }
    // The masonry above the arch, in upright slices that follow its curve.
    const slices = 8;
    for (let i = 0; i < slices; i += 1) {
      const x0 = -opening + (WALL.gateWidth * i) / slices;
      const x1 = x0 + WALL.gateWidth / slices;
      solids.push(sloped('town gate', matrix, x0, x1, -halfDepth, halfDepth, (x) => ground + archHeight(x), topAt));
    }
    for (const x of [-6.2, -2.1, 2.1, 6.2]) {
      for (const z of [-5, 5]) {
        const top = topAt(0);
        solids.push(boxSolid('town gate', matrix, [x - 0.13, top - 0.1, z - 0.13], [x + 0.13, top + 3.1, z + 0.13]));
      }
    }
    const roof = topAt(0) + 3.15;
    solids.push(solidFrom('town gate', matrix, [
      [-7.3, roof - 0.16, -6.1], [7.3, roof - 0.16, -6.1], [-7.3, roof - 0.16, 6.1], [7.3, roof - 0.16, 6.1],
      [-7.3, roof, -6.1], [7.3, roof, -6.1], [-7.3, roof, 6.1], [7.3, roof, 6.1], [-3.2, roof + 5.4, 0], [3.2, roof + 5.4, 0],
    ]));
  }

  if (stairs) {
    const { landingFrom, landingTo, landingTop, footX, footY, steps } = stairs;
    const thing = 'wall staircase';
    const outer = -STAIR_OUTER;
    const back = -WALL.thickness / 2 + 0.3;
    // Bodies walk on a smooth ramp through the inner corners of the steps, which never trips
    // anyone. Feet stand on the steps themselves, which only feet can touch.
    const run = (landingTo - footX) / steps;
    const rise = (landingTop - footY) / steps;
    for (let i = 0; i < steps; i += 1) {
      const x = footX + i * run;
      const top = footY + (i + 1) * rise;
      const step = boxSolid(thing, matrix, [x, top - rise - 0.3, outer + STAIR_RAIL], [x + run, top, back]);
      solids.push({ ...step, onlyForFeet: true });
    }
    // The ramp starts below the street, so that no edge is left to trip over where the
    // paving is uneven.
    const buried = 1.4;
    const startX = footX - buried;
    const startY = footY - (buried * (landingTop - footY)) / (landingTo - footX);
    solids.push(solidFrom(thing, matrix, [
      [startX, startY, outer], [startX, startY, back], [landingTo, landingTop, outer], [landingTo, landingTop, back],
      [landingTo, foot, outer], [landingTo, foot, back], [startX, foot, outer], [startX, foot, back],
    ]));
    solids.push(boxSolid(thing, matrix, [landingTo, foot, outer], [landingFrom, landingTop, back]));
    const inner = outer + STAIR_RAIL;
    const rail = STAIR_RAIL_HEIGHT + 0.1;
    solids.push(solidFrom(thing, matrix, [
      [footX, footY - 0.5, outer], [footX, footY - 0.5, inner], [footX, footY + rail, outer], [footX, footY + rail, inner],
      [landingTo, landingTop - 0.5, outer], [landingTo, landingTop - 0.5, inner], [landingTo, landingTop + rail, outer], [landingTo, landingTop + rail, inner],
    ]));
    solids.push(boxSolid(thing, matrix, [landingTo, landingTop - 0.3, outer], [landingFrom, landingTop + rail, inner]));
    solids.push(boxSolid(thing, matrix, [landingFrom - 0.4, landingTop - 0.3, outer], [landingFrom, landingTop + PARAPET_LOW, back - 0.3]));
  }
  return solids;
}

/** A round tower with its parapet, the posts of its shelter and the pointed roof. */
export function towerSolids(wall: TownWall, corner: number, groundAt: GroundAt): Solid[] {
  const thing = 'wall tower';
  const { x, z, top } = wall.corners[corner];
  const matrix = new Matrix4().makeTranslation(x, 0, z);
  const foot = groundAt(x, z) - WALL_ROOTS - 1;
  const radius = WALL.towerRadius;
  const lip = radius + PARAPET_REACH;
  const solids = [
    roundSolid(thing, matrix, 0, 0, { y: foot, radius: radius + 1.25 }, { y: top - 0.3, radius }, 18),
    roundSolid(thing, matrix, 0, 0, { y: top - 0.3, radius: lip }, { y: top, radius: lip }, 18),
    roundSolid(thing, matrix, 0, 0, { y: top + 2.85, radius: 5.5 }, { y: top + 8, radius: 0.05 }, 12),
  ];
  const gaps = walkwayAngles(wall, corner);
  const opening = Math.asin(halfThickness(0) / radius);
  const pieces = 36;
  for (let i = 0; i < pieces; i += 1) {
    const a = (i / pieces) * Math.PI * 2;
    const b = ((i + 1) / pieces) * Math.PI * 2;
    const middle = (a + b) / 2;
    if (gaps.some((gap) => Math.abs(Math.atan2(Math.sin(middle - gap), Math.cos(middle - gap))) < opening)) continue;
    const corners: Corner[] = [];
    for (const angle of [a, b]) {
      for (const r of [lip - PARAPET_THICKNESS, lip]) {
        for (const y of [top - 0.1, top + PARAPET_LOW]) corners.push([Math.sin(angle) * r, y, Math.cos(angle) * r]);
      }
    }
    solids.push(solidFrom(thing, matrix, corners));
  }
  for (let i = 0; i < 8; i += 1) {
    const angle = ((i + 0.5) / 8) * Math.PI * 2 + gaps[0];
    const [px, pz] = [Math.sin(angle) * 4.7, Math.cos(angle) * 4.7];
    solids.push(boxSolid(thing, matrix, [px - 0.13, top - 0.1, pz - 0.13], [px + 0.13, top + 3, pz + 0.13]));
  }
  return solids;
}
