import { Matrix4, Vector3 } from 'three';
import { FOUNDATION_DEPTH, HALL } from '../landscape/HouseTypes';
import { SURFACE, ShapeBuilder, TONE, type Look, type Opening } from './ShapeBuilder';
import { addHipRoof } from './WallShapes';
import { boxSolid, solidFrom, type Solid } from './Solids';

/** The tower stands at the front of the hall, a little proud of it. */
export const TOWER_FORWARD = HALL.depth / 2 - HALL.towerSize / 2 + 1.6;
/** Middle of the clock faces above the square, and the size of a face. */
export const CLOCK_HEIGHT = 20.6;
export const CLOCK_RADIUS = 1.75;

const v = (x: number, y: number, z: number): Vector3 => new Vector3(x, y, z);
const STONE: Look = { surface: SURFACE.blocks, tone: TONE.trim, print: 2.6 };
const WALLS: Look = { surface: SURFACE.plaster };
const SLATE: Look = { surface: SURFACE.tiles, tone: TONE.trim };

/** A tall window under a pale stone frame, with its glass set back. */
function addTallWindow(b: ShapeBuilder, opening: Opening, z: number, light: number, detailed: boolean): void {
  const { left, right, bottom, top } = opening;
  const depth = detailed ? 0.24 : 0;
  b.pane(opening, z - depth, { surface: SURFACE.glass, light }, 3, 5);
  if (!detailed) return;
  b.reveal(opening, z, depth, { ...STONE, shade: 0.6 });
  for (const x of [left - 0.15, right + 0.15]) b.beamOnWall(x, bottom, x, top, z, 0.3, 0.09, STONE);
  b.beamOnWall(left - 0.3, top + 0.17, right + 0.3, top + 0.17, z, 0.34, 0.12, STONE);
  b.box([left - 0.36, bottom - 0.18, z], [right + 0.36, bottom, z + 0.2], STONE, 'n');
}

/** Builds the town hall. Its door faces +Z and Y = 0 is the square in front of it. */
export function buildHallShape(detailed: boolean): ShapeBuilder {
  const b = new ShapeBuilder();
  const { width, depth, wallHeight, roofHeight, towerSize, towerHeight, spireHeight } = HALL;
  const halfTower = towerSize / 2;
  const shade = ({ y }: Vector3): number =>
    (0.66 + 0.34 * Math.min(1, Math.max(0, y / 1.8))) * (1 - 0.35 * Math.min(1, Math.max(0, (y - wallHeight + 1) / 1)));
  let light = 0.11;
  const nextLight = (): number => (light = (light * 7.13 + 0.317) % 1);

  const sides = [
    { angle: 0, distance: depth / 2, half: width / 2, bays: 8 },
    { angle: Math.PI / 2, distance: width / 2, half: depth / 2, bays: 4 },
    { angle: Math.PI, distance: depth / 2, half: width / 2, bays: 8 },
    { angle: -Math.PI / 2, distance: width / 2, half: depth / 2, bays: 4 },
  ];
  for (const { angle, distance, half, bays } of sides) {
    b.within(new Matrix4().makeRotationY(angle), () => {
      const openings: Opening[] = [];
      for (let i = 0; i < bays; i += 1) {
        const middle = -half + ((i + 0.5) / bays) * half * 2;
        // The tower covers the middle of the front.
        if (angle === 0 && Math.abs(middle) < halfTower + 0.9) continue;
        openings.push({ left: middle - 0.55, right: middle + 0.55, bottom: 1.35, top: 3.65 });
        openings.push({ left: middle - 0.55, right: middle + 0.55, bottom: 5.05, top: 8.15 });
      }
      b.wallWithOpenings({ left: -half, right: half, bottom: -FOUNDATION_DEPTH, top: 0.9 }, distance + 0.12, [], { ...STONE, shade });
      b.quad([-half, 0.9, distance + 0.12], [half, 0.9, distance + 0.12], [half, 0.96, distance], [-half, 0.96, distance], STONE);
      b.wallWithOpenings({ left: -half, right: half, bottom: 0.9, top: wallHeight }, distance, openings, { ...WALLS, shade }, [wallHeight - 1]);
      for (const opening of openings) addTallWindow(b, opening, distance, nextLight(), detailed);
      for (const x of [-half + 0.4, half - 0.4]) b.beamOnWall(x, 0.9, x, wallHeight, distance, 0.8, 0.1, { ...STONE, shade });
      b.box([-half - 0.1, 4.25, distance - 0.1], [half + 0.1, 4.5, distance + 0.16], { ...STONE, shade: 0.95 }, 'n');
      b.box([-half - 0.35, wallHeight - 0.32, distance - 0.1], [half + 0.35, wallHeight, distance + 0.42], { ...STONE, shade: 0.8 }, 'n');
    });
  }
  addHipRoof(b, width / 2 + 0.55, depth / 2 + 0.55, wallHeight + 0.02, roofHeight, width / 2 - depth / 2 + 1.5, TONE.trim);

  // The bell tower.
  b.within(new Matrix4().makeTranslation(0, 0, TOWER_FORWARD), () => {
    const belfry = { bottom: 24.2, top: 28.2 };
    for (let side = 0; side < 4; side += 1) {
      b.within(new Matrix4().makeRotationY((side * Math.PI) / 2), () => {
        const isFront = side === 0;
        const openings: Opening[] = [
          { left: -2.1, right: -0.45, ...belfry },
          { left: 0.45, right: 2.1, ...belfry },
        ];
        const windows: Opening[] = [{ left: -0.5, right: 0.5, bottom: 13.4, top: 16.2 }];
        const door: Opening = { left: -1.5, right: 1.5, bottom: 0.48, top: 4.4 };
        if (isFront) {
          openings.push(door);
          windows.push({ left: -0.75, right: 0.75, bottom: 7.2, top: 10.6 });
        }
        openings.push(...windows);
        const face: Look = { ...STONE, shade: ({ y }) => 0.7 + 0.3 * Math.min(1, Math.max(0, y / 2)) };
        b.wallWithOpenings({ left: -halfTower, right: halfTower, bottom: -FOUNDATION_DEPTH, top: towerHeight }, halfTower, openings, face);
        for (const window of windows) addTallWindow(b, window, halfTower, nextLight(), detailed);
        for (const opening of openings.slice(0, 2)) {
          b.reveal(opening, halfTower, 0.5, { ...STONE, shade: 0.55 });
          // Slanting boards let the sound of the bells out and keep the rain from coming in.
          const boards = detailed ? 9 : 4;
          for (let i = 0; i < boards; i += 1) {
            const y = opening.bottom + ((opening.top - opening.bottom) * i) / boards;
            const step = (opening.top - opening.bottom) / boards;
            const board: Look = { surface: SURFACE.planks, tone: TONE.weathered, shade: 0.5 };
            const [front, rear] = [halfTower - 0.12, halfTower - 0.48];
            b.quad([opening.left, y, front], [opening.right, y, front], [opening.right, y + step * 0.8, rear], [opening.left, y + step * 0.8, rear], board);
            b.quad([opening.left, y + step * 0.8, rear], [opening.right, y + step * 0.8, rear], [opening.right, y, front], [opening.left, y, front], { ...board, shade: 0.3 });
          }
          b.quad([opening.left, opening.bottom, halfTower - 0.5], [opening.right, opening.bottom, halfTower - 0.5], [opening.right, opening.top, halfTower - 0.5], [opening.left, opening.top, halfTower - 0.5], { surface: SURFACE.iron, shade: 0.3 });
        }
        for (const y of [4.95, 12.4, 18, 23.3]) {
          b.box([-halfTower - 0.14, y, halfTower - 0.1], [halfTower + 0.14, y + 0.3, halfTower + 0.16], { ...STONE, shade: 0.95 }, 'n');
        }
        b.box([-halfTower - 0.45, towerHeight - 0.45, halfTower - 0.1], [halfTower + 0.45, towerHeight, halfTower + 0.45], { ...STONE, shade: 0.8 }, 'n');
        if (isFront) {
          b.reveal(door, halfTower, 0.55, { ...STONE, shade: 0.5 });
          b.quad([door.left, door.bottom, halfTower - 0.55], [door.right, door.bottom, halfTower - 0.55], [door.right, door.top, halfTower - 0.55], [door.left, door.top, halfTower - 0.55], { surface: SURFACE.planks, shade: 0.7, upright: true });
          for (const x of [door.left - 0.25, door.right + 0.25]) b.beamOnWall(x, 0.48, x, door.top, halfTower, 0.5, 0.16, STONE);
          b.beamOnWall(door.left - 0.55, door.top + 0.28, door.right + 0.55, door.top + 0.28, halfTower, 0.56, 0.24, STONE);
          for (let step = 0; step < 3; step += 1) {
            const reach = 0.45 + (2 - step) * 0.36;
            b.box([-2.3 - reach * 0.4, -0.8, halfTower - 0.1], [2.3 + reach * 0.4, 0.16 * (step + 1), halfTower + reach], { ...STONE, tone: TONE.trodden, shade: 0.95 }, 'nb');
          }
        }
        addClockFace(b, halfTower + 0.02, detailed);
      });
    }
    // The spire, with four small corner turrets.
    const top = towerHeight;
    const reach = halfTower + 0.5;
    const peak = top + spireHeight;
    for (let side = 0; side < 4; side += 1) {
      b.within(new Matrix4().makeRotationY((side * Math.PI) / 2), () => {
        const knee = 1.9;
        b.face([v(-reach, top, reach), v(reach, top, reach), v(knee + 0.4, top + 2.4, knee + 0.4), v(-knee - 0.4, top + 2.4, knee + 0.4)], SLATE);
        b.face([v(-knee - 0.4, top + 2.4, knee + 0.4), v(knee + 0.4, top + 2.4, knee + 0.4), v(0, peak, 0)], SLATE);
      });
    }
    for (const x of [-1, 1]) {
      for (const z of [-1, 1]) {
        const at = halfTower - 0.15;
        b.turned(x * at, z * at, [{ y: top, radius: 0.42 }, { y: top + 1.5, radius: 0.42 }], 8, STONE, false);
        b.turned(x * at, z * at, [{ y: top + 1.5, radius: 0.56 }, { y: top + 3.3, radius: 0.02 }], 8, SLATE, false);
      }
    }
    b.box([-0.05, peak - 0.3, -0.05], [0.05, peak + 1.8, 0.05], { surface: SURFACE.iron }, 'b');
    b.turned(0, 0, [{ y: peak + 0.2, radius: 0.02 }, { y: peak + 0.42, radius: 0.24 }, { y: peak + 0.64, radius: 0.02 }], 8, { surface: SURFACE.iron });
  });
  return b;
}

/** A round white face with twelve marks. The hands move, so they are drawn separately. */
function addClockFace(b: ShapeBuilder, z: number, detailed: boolean): void {
  const sides = detailed ? 32 : 16;
  const disc = (radius: number, out: number, look: Look): void => {
    const points = Array.from({ length: sides }, (_, i) => {
      const angle = (i / sides) * Math.PI * 2;
      return v(-Math.sin(angle) * radius, CLOCK_HEIGHT + Math.cos(angle) * radius, z + out);
    });
    b.face(points, look);
  };
  disc(CLOCK_RADIUS + 0.2, 0.03, { surface: SURFACE.iron });
  disc(CLOCK_RADIUS, 0.06, { surface: SURFACE.blocks, tone: TONE.trim, print: 9, shade: 1 });
  for (let hour = 0; hour < 12; hour += 1) {
    const angle = (hour / 12) * Math.PI * 2;
    const [x, y] = [Math.sin(angle), Math.cos(angle)];
    const from = CLOCK_RADIUS * (hour % 3 === 0 ? 0.7 : 0.8);
    b.beamOnWall(x * from, CLOCK_HEIGHT + y * from, x * CLOCK_RADIUS * 0.93, CLOCK_HEIGHT + y * CLOCK_RADIUS * 0.93, z + 0.07, hour % 3 === 0 ? 0.16 : 0.1, 0.02, { surface: SURFACE.iron });
  }
}

export function hallSolids(matrix: Matrix4): Solid[] {
  const thing = 'town hall';
  const { width, depth, wallHeight, roofHeight, towerSize, towerHeight, spireHeight } = HALL;
  const half = towerSize / 2;
  const [x, z] = [width / 2 + 0.55, depth / 2 + 0.55];
  const ridge = width / 2 - depth / 2 + 1.5;
  const solids: Solid[] = [
    boxSolid(thing, matrix, [-width / 2 - 0.1, -FOUNDATION_DEPTH, -depth / 2 - 0.1], [width / 2 + 0.1, wallHeight, depth / 2 + 0.1]),
    solidFrom(thing, matrix, [
      [-x, wallHeight, -z], [x, wallHeight, -z], [-x, wallHeight, z], [x, wallHeight, z],
      [-ridge, wallHeight + roofHeight, 0], [ridge, wallHeight + roofHeight, 0],
    ]),
    boxSolid(thing, matrix, [-half, -FOUNDATION_DEPTH, TOWER_FORWARD - half], [half, towerHeight, TOWER_FORWARD + half]),
    solidFrom(thing, matrix, [
      [-half - 0.5, towerHeight, TOWER_FORWARD - half - 0.5], [half + 0.5, towerHeight, TOWER_FORWARD - half - 0.5],
      [-half - 0.5, towerHeight, TOWER_FORWARD + half + 0.5], [half + 0.5, towerHeight, TOWER_FORWARD + half + 0.5],
      [0, towerHeight + spireHeight, TOWER_FORWARD],
    ]),
  ];
  for (let step = 0; step < 3; step += 1) {
    const reach = 0.45 + (2 - step) * 0.36;
    const front = TOWER_FORWARD + half;
    solids.push(boxSolid(thing, matrix, [-2.3 - reach * 0.4, -0.8, front - 0.1], [2.3 + reach * 0.4, 0.16 * (step + 1), front + reach]));
  }
  return solids;
}
