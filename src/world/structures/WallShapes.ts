import { Vector3, Matrix4 } from 'three';
import { WALL, type TownWall } from '../landscape/TownPlan';
import { SURFACE, ShapeBuilder, TONE, type Look } from './ShapeBuilder';
import {
  GATEHOUSE,
  PARAPET_HIGH,
  PARAPET_LOW,
  PARAPET_REACH,
  PARAPET_THICKNESS,
  STAIR_OUTER,
  STAIR_RAIL,
  STAIR_RAIL_HEIGHT,
  TOOTH_PITCH,
  TOOTH_WIDTH,
  WALL_ROOTS,
  archHeight,
  halfThickness,
  walkwayAngles,
  type GroundAt,
  type StairLayout,
  type WallSection,
} from './WallLayout';

type Height = (x: number) => number;

const STONE: Look = { surface: SURFACE.blocks };
const PALE: Look = { surface: SURFACE.blocks, tone: TONE.trim };
const PATH: Look = { surface: SURFACE.blocks, tone: TONE.trodden, print: 2.3 };
const WOOD: Look = { surface: SURFACE.planks, shade: 0.8 };
const IRON: Look = { surface: SURFACE.iron };

const v = (x: number, y: number, z: number): Vector3 => new Vector3(x, y, z);

/** A block along X whose top and bottom follow the slope of the walkway. Skip letters as in `box`. */
function slopedBox(b: ShapeBuilder, x0: number, x1: number, z0: number, z1: number, low: Height, high: Height, look: Look, skip = ''): void {
  const [a, c, d, e] = [low(x0), low(x1), high(x0), high(x1)];
  if (!skip.includes('f')) b.face([v(x0, a, z1), v(x1, c, z1), v(x1, e, z1), v(x0, d, z1)], look);
  if (!skip.includes('n')) b.face([v(x1, c, z0), v(x0, a, z0), v(x0, d, z0), v(x1, e, z0)], look);
  if (!skip.includes('r')) b.face([v(x1, c, z1), v(x1, c, z0), v(x1, e, z0), v(x1, e, z1)], look);
  if (!skip.includes('l')) b.face([v(x0, a, z0), v(x0, a, z1), v(x0, d, z1), v(x0, d, z0)], look);
  if (!skip.includes('t')) b.face([v(x0, d, z1), v(x1, e, z1), v(x1, e, z0), v(x0, d, z0)], look);
  if (!skip.includes('b')) b.face([v(x0, a, z0), v(x1, c, z0), v(x1, c, z1), v(x0, a, z1)], look);
}

/** A parapet with raised teeth to shelter behind, standing on brackets along an outer edge. */
function addToothedParapet(b: ShapeBuilder, x0: number, x1: number, wallZ: number, top: Height, detailed: boolean): void {
  const outer = wallZ + PARAPET_REACH;
  const inner = outer - PARAPET_THICKNESS;
  const at = (rise: number): Height => (x) => top(x) + rise;
  slopedBox(b, x0, x1, inner, outer, at(-0.3), at(PARAPET_LOW), { ...STONE, shade: 0.95 }, 'lrntb');
  slopedBox(b, x0, x1, inner, outer, at(-0.02), at(PARAPET_LOW), { ...STONE, shade: 0.75 }, 'lrfb');
  b.face([v(x0, top(x0) - 0.3, inner), v(x1, top(x1) - 0.3, inner), v(x1, top(x1) - 0.3, outer), v(x0, top(x0) - 0.3, outer)], { ...STONE, shade: 0.35 });
  const count = Math.max(1, Math.round((x1 - x0) / TOOTH_PITCH));
  const pitch = (x1 - x0) / count;
  for (let i = 0; i < count; i += 1) {
    const middle = x0 + (i + 0.5) * pitch;
    const half = (TOOTH_WIDTH / TOOTH_PITCH) * pitch * 0.5;
    slopedBox(b, middle - half, middle + half, inner, outer, at(PARAPET_LOW), at(PARAPET_HIGH), { ...STONE, shade: 0.97 }, 'b');
    if (!detailed) continue;
    slopedBox(b, middle - half - 0.06, middle + half + 0.06, inner - 0.06, outer + 0.06, at(PARAPET_HIGH), at(PARAPET_HIGH + 0.1), PALE);
    for (const x of [middle - half * 0.72, middle + half * 0.72]) {
      const y = top(x) - 0.3;
      // A bracket: a block whose underside slants back to the wall.
      b.face([v(x - 0.19, y - 0.3, outer), v(x + 0.19, y - 0.3, outer), v(x + 0.19, y, outer), v(x - 0.19, y, outer)], { ...PALE, shade: 0.85 });
      b.face([v(x - 0.19, y - 0.95, wallZ), v(x + 0.19, y - 0.95, wallZ), v(x + 0.19, y - 0.3, outer), v(x - 0.19, y - 0.3, outer)], { ...PALE, shade: 0.5 });
      for (const side of [-1, 1]) {
        const cheek = [v(x + 0.19 * side, y - 0.95, wallZ), v(x + 0.19 * side, y, wallZ), v(x + 0.19 * side, y, outer), v(x + 0.19 * side, y - 0.3, outer)];
        b.face(side > 0 ? cheek : cheek.reverse(), { ...PALE, shade: 0.6 });
      }
    }
  }
}

function addPlainParapet(b: ShapeBuilder, x0: number, x1: number, z0: number, z1: number, top: Height): void {
  slopedBox(b, x0, x1, z0, z1, (x) => top(x) - 0.02, (x) => top(x) + PARAPET_LOW, { ...STONE, shade: 0.85 }, 'b');
}

/** The slanting face of the wall on one side, with buttresses. `side` 1 is outside, -1 towards the town. */
function addWallFace(b: ShapeBuilder, x0: number, x1: number, side: 1 | -1, section: WallSection, skipButtress: (x: number) => boolean): void {
  const { topAt, lowestGround } = section;
  const foot = lowestGround - WALL_ROOTS;
  const columns = Math.max(1, Math.round((x1 - x0) / 9.5));
  const zAt = (x: number, y: number): number => side * halfThickness(topAt(x) - y);
  const shade = (p: Vector3): number => 0.72 + 0.28 * Math.min(1, Math.max(0, (section.topAt(p.x) - p.y - 0.4) / 2.2));
  const look: Look = { ...STONE, shade };
  const point = (x: number, y: number): Vector3 => v(x, y, zAt(x, y));
  for (let i = 0; i < columns; i += 1) {
    const a = x0 + ((x1 - x0) * i) / columns;
    const c = x0 + ((x1 - x0) * (i + 1)) / columns;
    const levels: [number, number][] = [[foot, foot], [topAt(a) - 2.6, topAt(c) - 2.6], [topAt(a), topAt(c)]];
    for (let row = 0; row < 2; row += 1) {
      const face = [point(a, levels[row][0]), point(c, levels[row][1]), point(c, levels[row + 1][1]), point(a, levels[row + 1][0])];
      b.face(side > 0 ? face : face.reverse(), look);
    }
  }
  // Buttresses give the huge face a sense of scale.
  for (let i = 0; i <= columns; i += 1) {
    const x = x0 + ((x1 - x0) * i) / columns;
    if (skipButtress(x) || (i === 0 && x0 < -section.half + 1) || (i === columns && x1 > section.half - 1)) continue;
    const half = 1.05;
    const head = topAt(x) - 4.2;
    const proud = side * 0.78;
    const at = (dx: number, y: number, out: number): Vector3 => v(x + dx, y, side * halfThickness(topAt(x) - y) + out);
    const front = [at(-half, foot, proud * 1.5), at(half, foot, proud * 1.5), at(half, head, proud), at(-half, head, proud)];
    b.face(side > 0 ? front : front.reverse(), { ...STONE, shade: 0.97 });
    const cap = [at(-half, head, proud), at(half, head, proud), at(half, head + 1.5, 0), at(-half, head + 1.5, 0)];
    b.face(side > 0 ? cap : cap.reverse(), { ...PALE, shade: 0.95 });
    for (const end of [-1, 1]) {
      const cheek = [at(half * end, foot, 0), at(half * end, foot, proud * 1.5), at(half * end, head, proud), at(half * end, head + 1.5, 0)];
      b.face(end * side < 0 ? cheek : cheek.reverse(), { ...STONE, shade: 0.8 });
    }
  }
}

/** Depths below the walkway of the pale bands along the outer face, which show its height. */
const COURSES = [3, 15, 27] as const;

function addCourses(b: ShapeBuilder, x0: number, x1: number, section: WallSection): void {
  for (const below of COURSES) {
    const low: Height = (x) => section.topAt(x) - below;
    const z = halfThickness(below);
    const height = below > 3 ? 0.5 : 0.38;
    slopedBox(b, x0, x1, z - 0.2, z + 0.24, low, (x) => low(x) + height, PALE, 'n');
  }
}

function addStairs(b: ShapeBuilder, section: WallSection, stairs: StairLayout, detailed: boolean): void {
  const { landingFrom, landingTo, landingTop, footX, footY, steps } = stairs;
  const foot = section.lowestGround - WALL_ROOTS;
  const outer = -STAIR_OUTER;
  const inner = outer + STAIR_RAIL;
  const slope = (landingTop - footY) / (landingTo - footX);
  const lineAt: Height = (x) => (x >= landingTo ? landingTop : footY + (x - footX) * slope);
  const railAt: Height = (x) => lineAt(x) + STAIR_RAIL_HEIGHT;
  const wallZ = -(WALL.thickness / 2) + 0.05;

  // The mass of stone under the steps, seen from the town.
  const pieces = 6;
  const cuts = Array.from({ length: pieces + 1 }, (_, i) => footX + ((landingTo - footX) * i) / pieces);
  cuts.push(landingFrom);
  for (let i = 0; i < cuts.length - 1; i += 1) {
    const [x0, x1] = [cuts[i], cuts[i + 1]];
    slopedBox(b, x0, x1, outer, inner, () => foot, railAt, { ...STONE, shade: 0.97 }, 'lrbf');
    slopedBox(b, x0, x1, outer, inner, (x) => lineAt(x) - 0.25, railAt, { ...STONE, shade: 0.7 }, 'lrbnt');
    if (detailed) slopedBox(b, x0, x1, outer - 0.07, inner + 0.07, railAt, (x) => railAt(x) + 0.11, PALE, 'lr');
  }
  for (const [x, facing] of [[landingFrom, 1], [footX, -1]] as const) {
    const face = [v(x, foot, inner), v(x, foot, outer), v(x, railAt(x), outer), v(x, railAt(x), inner)];
    b.face(facing > 0 ? face : face.reverse(), STONE);
  }
  const end = [v(landingFrom, foot, wallZ), v(landingFrom, foot, inner), v(landingFrom, landingTop + PARAPET_LOW, inner), v(landingFrom, landingTop + PARAPET_LOW, wallZ)];
  b.face(end, { ...STONE, shade: 0.85 });
  // Landing, and a low wall at its far end.
  b.quad([landingTo, landingTop, wallZ], [landingFrom, landingTop, wallZ], [landingFrom, landingTop, inner], [landingTo, landingTop, inner], PATH);
  b.box([landingFrom - 0.4, landingTop, inner], [landingFrom, landingTop + PARAPET_LOW, wallZ], { ...STONE, shade: 0.85 }, 'bnfr');
  if (!detailed) {
    b.face([v(footX, footY, -halfThickness(landingTop - footY) + 0.3), v(landingTo, landingTop, wallZ), v(landingTo, landingTop, inner), v(footX, footY, inner)], PATH);
    return;
  }
  const run = (landingTo - footX) / steps;
  const rise = (landingTop - footY) / steps;
  for (let i = 0; i < steps; i += 1) {
    const x = footX + i * run;
    const low = footY + i * rise;
    const back = -halfThickness(landingTop - low) + 0.35;
    b.quad([x, low, inner], [x, low, back], [x, low + rise, back], [x, low + rise, inner], { ...PALE, shade: 0.62 });
    b.quad([x, low + rise, back], [x + run, low + rise, back], [x + run, low + rise, inner], [x, low + rise, inner], { ...PATH, shade: 0.95 });
  }
}


function addGatehouse(b: ShapeBuilder, section: WallSection, detailed: boolean): void {
  const { halfWidth, halfDepth } = GATEHOUSE;
  const ground = section.groundAt(0, 0);
  const foot = section.lowestGround - WALL_ROOTS;
  const { topAt } = section;
  const opening = WALL.gateWidth / 2;
  const arch: Height = (x) => ground + archHeight(x);
  const steps = detailed ? 14 : 8;
  const curve = Array.from({ length: steps + 1 }, (_, i) => -Math.cos((i / steps) * Math.PI) * opening);
  const shade = (p: Vector3): number => 0.75 + 0.25 * Math.min(1, Math.max(0, (topAt(p.x) - p.y - 0.4) / 2.2));
  const look: Look = { ...STONE, shade };

  for (const side of [1, -1] as const) {
    const z = halfDepth * side;
    const wall = (x0: number, x1: number, low0: number, low1: number): void => {
      const middle0 = Math.max(low0, topAt(x0) - 2.6);
      const middle1 = Math.max(low1, topAt(x1) - 2.6);
      const lower = [v(x0, low0, z), v(x1, low1, z), v(x1, middle1, z), v(x0, middle0, z)];
      const upper = [v(x0, middle0, z), v(x1, middle1, z), v(x1, topAt(x1), z), v(x0, topAt(x0), z)];
      for (const face of [lower, upper]) b.face(side > 0 ? face : face.reverse(), look);
    };
    wall(-halfWidth, -opening, foot, foot);
    wall(opening, halfWidth, foot, foot);
    for (let i = 0; i < steps; i += 1) wall(curve[i], curve[i + 1], arch(curve[i]), arch(curve[i + 1]));

    // Pale wedge stones frame the arch.
    const rim = 0.85;
    const proud = z + 0.1 * side;
    const stones = detailed ? 17 : 8;
    const springing = ground + GATEHOUSE.springing;
    const around = (angle: number, radius: number): Vector3 => v(-Math.cos(angle) * radius, springing + Math.sin(angle) * radius, proud);
    for (let i = 0; i < stones; i += 1) {
      const a = (i / stones) * Math.PI;
      const c = ((i + 1) / stones) * Math.PI;
      const reach = opening + rim * (i % 2 === 0 ? 1 : 0.82);
      const stone = [around(a, opening), around(c, opening), around(c, reach), around(a, reach)];
      b.face(side > 0 ? stone : stone.reverse(), { ...PALE, shade: i % 2 === 0 ? 1 : 0.9 });
    }
    for (const edge of [-1, 1]) {
      const x0 = Math.min(edge * opening, edge * (opening + rim * 0.9));
      const jamb = [v(x0, foot, proud), v(x0 + rim * 0.9, foot, proud), v(x0 + rim * 0.9, springing, proud), v(x0, springing, proud)];
      b.face(side > 0 ? jamb : jamb.reverse(), PALE);
    }
    addGateFront(b, section, side, detailed);
  }
  // The flanks that stand proud of the wall on either side.
  for (const side of [-1, 1]) {
    const x = halfWidth * side;
    const flank = [v(x, foot, halfDepth), v(x, foot, -halfDepth), v(x, topAt(x), -halfDepth), v(x, topAt(x), halfDepth)];
    b.face(side > 0 ? flank : flank.reverse(), look);
  }

  // The passage: walls, vault, doors standing open, and the iron grille pulled up.
  const cuts = [halfDepth, halfDepth * 0.5, 0, -halfDepth * 0.5, -halfDepth];
  const dim = (p: Vector3): number => 0.32 + 0.6 * Math.pow(Math.abs(p.z) / halfDepth, 3);
  for (let k = 0; k < 4; k += 1) {
    const [z0, z1] = [cuts[k], cuts[k + 1]];
    const springing = ground + GATEHOUSE.springing;
    b.face([v(-opening, foot, z0), v(-opening, foot, z1), v(-opening, springing, z1), v(-opening, springing, z0)], { ...STONE, shade: dim });
    b.face([v(opening, foot, z1), v(opening, foot, z0), v(opening, springing, z0), v(opening, springing, z1)], { ...STONE, shade: dim });
    for (let i = 0; i < steps; i += 1) {
      const [x0, x1] = [curve[i], curve[i + 1]];
      b.face([v(x0, arch(x0), z1), v(x1, arch(x1), z1), v(x1, arch(x1), z0), v(x0, arch(x0), z0)], { ...STONE, shade: dim, print: 2.4 });
    }
  }
  const doorTop = ground + 9.1;
  for (const side of [-1, 1]) {
    const x = (opening - 0.32) * side;
    const [z0, z1] = [-halfDepth + 0.5, -halfDepth + 4.9];
    b.box([Math.min(x, x + 0.2 * side), ground + 0.06, z0], [Math.max(x, x + 0.2 * side), doorTop, z1], { surface: SURFACE.planks, shade: 0.62, upright: true });
    if (!detailed) continue;
    for (const y of [1.2, 3.4, 5.6, 7.9]) {
      const inner = x - 0.03 * side;
      b.box([Math.min(inner, x), ground + y, z0 + 0.1], [Math.max(inner, x), ground + y + 0.22, z1 - 0.1], { ...IRON, shade: 0.7 });
    }
  }
  if (detailed) {
    const z = 2.6;
    const low = ground + GATEHOUSE.springing + 2.2;
    for (let i = -8; i <= 8; i += 1) {
      const x = i * 0.5;
      if (arch(x) - low < 0.3) continue;
      b.box([x - 0.05, low - 0.4, z - 0.05], [x + 0.05, arch(x), z + 0.05], IRON, 't');
    }
    for (const y of [0, 0.8, 1.6]) {
      const reach = Math.sqrt(Math.max(0, opening ** 2 - (low + y - ground - GATEHOUSE.springing) ** 2));
      if (reach > 0.5) b.box([-reach, low + y - 0.05, z - 0.04], [reach, low + y + 0.05, z + 0.04], IRON, 'lr');
    }
  }

  // Walkway on top, parapets, and a hipped roof over the middle.
  const floor = [v(-halfWidth, topAt(-halfWidth), halfDepth), v(halfWidth, topAt(halfWidth), halfDepth), v(halfWidth, topAt(halfWidth), -halfDepth), v(-halfWidth, topAt(-halfWidth), -halfDepth)];
  b.face(floor, PATH);
  addToothedParapet(b, -halfWidth, halfWidth, halfDepth, topAt, detailed);
  b.within(new Matrix4().makeRotationY(Math.PI), () => {
    addToothedParapet(b, -halfWidth, halfWidth, halfDepth, (x) => topAt(-x), detailed);
  });
  for (const x of [-1, 1]) {
    for (const z of [-1, 1]) {
      // Short side walls where the gatehouse is deeper than the wall.
      const [z0, z1] = z > 0 ? [halfThickness(0) + 0.1, halfDepth] : [-halfDepth, -halfThickness(0)];
      const x0 = x > 0 ? halfWidth - 0.45 : -halfWidth;
      b.box([x0, topAt(x * halfWidth) - 0.02, z0], [x0 + 0.45, topAt(x * halfWidth) + PARAPET_LOW, z1], { ...STONE, shade: 0.85 }, 'b');
    }
  }
  const top = topAt(0);
  // Posts carry an open roof, which shelters the guards.
  for (const x of [-6.2, -2.1, 2.1, 6.2]) {
    for (const z of [-5, 5]) {
      b.box([x - 0.13, top - 0.1, z - 0.13], [x + 0.13, top + 3.15, z + 0.13], { ...WOOD, upright: true }, 'tb');
    }
  }
  addHipRoof(b, 7.3, 6.1, top + 3.15, 5.4, 3.2);
}

/**
 * Pale pillars at the corners, bands over the arch and below the walkway, and the three narrow
 * windows of the guard room between them mark a gate from afar. `side` 1 is outside.
 */
function addGateFront(b: ShapeBuilder, section: WallSection, side: 1 | -1, detailed: boolean): void {
  const { halfWidth, halfDepth } = GATEHOUSE;
  const { topAt } = section;
  const ground = section.groundAt(0, 0);
  const foot = section.lowestGround - WALL_ROOTS;
  const face = halfDepth * side;
  /** From the face to this far in front of it. */
  const out = (proud: number): [number, number] => (side > 0 ? [face, face + proud] : [face - proud, face]);
  const back = side > 0 ? 'n' : 'f';
  const pillar = 1.7;
  for (const edge of [-1, 1]) {
    const x0 = edge > 0 ? halfWidth - pillar : -halfWidth;
    const [z0, z1] = out(0.4);
    b.box([x0, foot, z0], [x0 + pillar, topAt(x0 + pillar / 2) - 2.9, z1], { ...PALE, shade: 0.9 }, `${back}b`);
  }
  const [z0, z1] = out(0.55);
  slopedBox(b, -halfWidth, halfWidth, z0, z1, (x) => topAt(x) - 3.1, (x) => topAt(x) - 2.55, PALE, back);
  const crown = ground + GATEHOUSE.springing + WALL.gateWidth / 2 + 0.85;
  const inner = halfWidth - pillar;
  const [b0, b1] = out(0.3);
  b.box([-inner, crown + 0.7, b0], [inner, crown + 1.15, b1], PALE, back);
  if (crown + 7 > topAt(0) - 3.1) return;
  for (const x of [-2.6, 0, 2.6]) {
    const [low, high] = [crown + 3.2, crown + 6];
    const [w0, w1] = out(0.03);
    const opening = [v(x - 0.3, low, side > 0 ? w1 : w0), v(x + 0.3, low, side > 0 ? w1 : w0), v(x + 0.3, high, side > 0 ? w1 : w0), v(x - 0.3, high, side > 0 ? w1 : w0)];
    b.face(side > 0 ? opening : opening.reverse(), { ...STONE, shade: 0.1 });
    if (!detailed) continue;
    const [s0, s1] = out(0.22);
    b.box([x - 0.55, low - 0.28, s0], [x + 0.55, low, s1], PALE, back);
    b.box([x - 0.5, high, s0], [x + 0.5, high + 0.32, s1], PALE, back);
  }
}

/** A roof that slopes on all four sides up to a short ridge along X. */
export function addHipRoof(b: ShapeBuilder, halfX: number, halfZ: number, base: number, height: number, halfRidge: number, tone: number = TONE.plain): void {
  const tiles: Look = { surface: SURFACE.tiles, tone };
  const peak = base + height;
  for (const side of [-1, 1]) {
    const long = [v(-halfX, base, halfZ * side), v(halfX, base, halfZ * side), v(halfRidge, peak, 0), v(-halfRidge, peak, 0)];
    b.face(side > 0 ? long : long.reverse(), tiles);
    const short = [v(halfX * side, base, halfZ), v(halfX * side, base, -halfZ), v(halfRidge * side, peak, 0)];
    b.face(side > 0 ? short : short.reverse(), tiles);
  }
  b.box([-halfX, base - 0.16, -halfZ], [halfX, base, halfZ], { surface: SURFACE.planks, tone: TONE.weathered, shade: 0.5 }, 't');
}

export function buildSectionShape(section: WallSection, detailed: boolean): ShapeBuilder {
  const b = new ShapeBuilder();
  const { half, topAt, gateName, stairs } = section;
  const isGate = gateName !== null;
  const runs: [number, number][] = isGate
    ? [[-half, -GATEHOUSE.halfWidth], [GATEHOUSE.halfWidth, half]]
    : [[-half, half]];
  for (const [x0, x1] of runs) {
    const overStairs = (x: number): boolean => stairs !== null && x > stairs.footX - 2 && x < stairs.landingFrom + 1.4;
    const atGatehouse = (x: number): boolean => isGate && Math.abs(Math.abs(x) - GATEHOUSE.halfWidth) < 2;
    addWallFace(b, x0, x1, 1, section, atGatehouse);
    addWallFace(b, x0, x1, -1, section, (x) => atGatehouse(x) || overStairs(x));
    addCourses(b, x0, x1, section);
    addToothedParapet(b, x0, x1, halfThickness(0), topAt, detailed);
    const inner = -halfThickness(0);
    if (stairs) {
      addPlainParapet(b, x0, stairs.landingTo, inner, inner + 0.42, topAt);
      addPlainParapet(b, stairs.landingFrom, x1, inner, inner + 0.42, topAt);
    } else {
      addPlainParapet(b, x0, x1, inner, inner + 0.42, topAt);
    }
    const pieces = Math.max(1, Math.round((x1 - x0) / 20));
    for (let i = 0; i < pieces; i += 1) {
      const a = x0 + ((x1 - x0) * i) / pieces;
      const c = x0 + ((x1 - x0) * (i + 1)) / pieces;
      b.face([v(a, topAt(a), -inner + 0.02), v(c, topAt(c), -inner + 0.02), v(c, topAt(c), inner), v(a, topAt(a), inner)], PATH);
    }
  }
  if (isGate) addGatehouse(b, section, detailed);
  if (stairs) addStairs(b, section, stairs, detailed);
  return b;
}

/** A round tower where two sections meet, in world coordinates relative to its corner (Y stays absolute). */
export function buildTowerShape(wall: TownWall, corner: number, groundAt: GroundAt, detailed: boolean): ShapeBuilder {
  const b = new ShapeBuilder();
  const { x, z, top } = wall.corners[corner];
  const foot = Math.min(groundAt(x, z), groundAt(x + 7, z), groundAt(x - 7, z), groundAt(x, z + 7), groundAt(x, z - 7)) - WALL_ROOTS;
  const sides = detailed ? 28 : 16;
  const radius = WALL.towerRadius;
  const lip = radius + PARAPET_REACH;
  const shade = (p: Vector3): number => 0.78 + 0.22 * Math.min(1, Math.max(0, (top - 1.2 - p.y) / 2));
  b.turned(0, 0, [{ y: foot, radius: radius + 1.25 }, { y: top - 3, radius: radius + 0.1 }, { y: top - 1.1, radius }], sides, { ...STONE, shade }, false);
  b.turned(0, 0, [{ y: top - 3.01, radius: radius + 0.1 }, { y: top - 3, radius: radius + 0.34 }, { y: top - 2.62, radius: radius + 0.34 }, { y: top - 2.55, radius: radius + 0.02 }], sides, PALE, false);
  b.turned(0, 0, [{ y: top - 1.1, radius }, { y: top - 0.3, radius: lip }], sides, { ...PALE, shade: 0.6 }, false);
  b.turned(0, 0, [{ y: top - 0.3, radius: lip }, { y: top, radius: lip }], sides, STONE, false);

  const ring = Array.from({ length: sides }, (_, i) => {
    const angle = (i / sides) * Math.PI * 2;
    return v(Math.sin(angle) * lip, top, Math.cos(angle) * lip);
  });
  b.face(ring, PATH);

  // The parapet leaves gaps where the walkway passes through.
  const gaps = walkwayAngles(wall, corner);
  const opening = Math.asin(halfThickness(0) / radius);
  const teeth = 18;
  const inner = lip - PARAPET_THICKNESS;
  const at = (angle: number, r: number, y: number): Vector3 => v(Math.sin(angle) * r, y, Math.cos(angle) * r);
  for (let i = 0; i < teeth * 2; i += 1) {
    const a = (i / (teeth * 2)) * Math.PI * 2;
    const c = ((i + 1) / (teeth * 2)) * Math.PI * 2;
    const middle = (a + c) / 2;
    const inGap = gaps.some((gap) => Math.abs(Math.atan2(Math.sin(middle - gap), Math.cos(middle - gap))) < opening);
    if (inGap) continue;
    const high = top + (i % 2 === 0 ? PARAPET_HIGH : PARAPET_LOW);
    const low = top;
    b.face([at(a, lip, low), at(c, lip, low), at(c, lip, high), at(a, lip, high)], STONE);
    b.face([at(c, inner, top), at(a, inner, top), at(a, inner, high), at(c, inner, high)], { ...STONE, shade: 0.75 });
    b.face([at(a, lip, high), at(c, lip, high), at(c, inner, high), at(a, inner, high)], PALE);
    for (const [angle, facing] of [[a, -1], [c, 1]] as const) {
      const end = [at(angle, lip, top), at(angle, inner, top), at(angle, inner, high), at(angle, lip, high)];
      b.face(facing > 0 ? end : end.reverse(), { ...STONE, shade: 0.9 });
    }
  }

  const posts = 8;
  for (let i = 0; i < posts; i += 1) {
    const angle = ((i + 0.5) / posts) * Math.PI * 2 + gaps[0];
    b.within(new Matrix4().makeTranslation(Math.sin(angle) * 4.7, 0, Math.cos(angle) * 4.7), () => {
      b.box([-0.13, top - 0.1, -0.13], [0.13, top + 2.82, 0.13], { ...WOOD, upright: true }, 'tb');
    });
  }
  b.turned(0, 0, [{ y: top + 2.8, radius: 4.85 }, { y: top + 3.05, radius: 4.85 }], 16, { ...WOOD, shade: 0.5 }, false);
  b.turned(0, 0, [{ y: top + 3.05, radius: 4.6 }, { y: top + 2.8, radius: 4.6 }, { y: top + 2.79, radius: 4.85 }], 16, { ...WOOD, shade: 0.4 }, false);
  // Seen from below, the roof shows its boards.
  b.turned(0, 0, [{ y: top + 7.6, radius: 0.02 }, { y: top + 2.85, radius: 5.5 }], 16, { surface: SURFACE.planks, tone: TONE.weathered, shade: 0.4 }, false);
  b.turned(0, 0, [{ y: top + 2.85, radius: 5.6 }, { y: top + 3.5, radius: 4.75 }, { y: top + 8, radius: 0.04 }], detailed ? 24 : 14, { surface: SURFACE.tiles }, false);
  b.box([-0.05, top + 7.8, -0.05], [0.05, top + 10.6, 0.05], IRON, 'b');
  b.quad([0, top + 9.5, 0], [1.7, top + 9.95, 0.25], [1.7, top + 10.05, 0.25], [0, top + 10.5, 0], { surface: SURFACE.cloth, tone: corner });
  b.quad([1.7, top + 9.95, 0.25], [0, top + 9.5, 0], [0, top + 10.5, 0], [1.7, top + 10.05, 0.25], { surface: SURFACE.cloth, tone: corner });
  return b;
}
