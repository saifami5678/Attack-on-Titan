import { Matrix4, Vector3 } from 'three';
import { LAMP_ARM, LAMP_HEIGHT } from '../landscape/LampLight';
import { SURFACE, ShapeBuilder, TONE, type Look } from './ShapeBuilder';
import { boxSolid, roundSolid, type BuiltThing, type Solid } from './Solids';

/** Small things that stand around in streets and on the square. */
export interface PropKind {
  name: BuiltThing;
  build: (b: ShapeBuilder, detailed: boolean) => void;
  solids: (matrix: Matrix4) => Solid[];
}

const IRON: Look = { surface: SURFACE.iron };
const WOOD: Look = { surface: SURFACE.planks };
const GREY: Look = { surface: SURFACE.planks, tone: TONE.weathered };
const POST: Look = { ...WOOD, upright: true };
const v = (x: number, y: number, z: number): Vector3 => new Vector3(x, y, z);

/** A four-sided iron lantern on an oak post, its arm reaching over the street (+Z). */
function buildLamp(b: ShapeBuilder, detailed: boolean): void {
  b.box([-0.09, -0.6, -0.09], [0.09, 3.35, 0.09], { ...POST, shade: 0.9 }, 'b');
  b.box([-0.2, -0.6, -0.2], [0.2, 0.28, 0.2], { surface: SURFACE.blocks, tone: TONE.trim }, 'b');
  b.box([-0.03, 3.14, 0.05], [0.03, 3.2, LAMP_ARM + 0.06], IRON);
  if (detailed) b.quad([0.02, 2.7, 0.09], [0.02, 3.14, LAMP_ARM - 0.12], [-0.02, 3.14, LAMP_ARM - 0.12], [-0.02, 2.7, 0.09], IRON);
  b.within(new Matrix4().makeTranslation(0, LAMP_HEIGHT, LAMP_ARM), () => {
    const low = 0.095;
    const high = 0.135;
    for (let side = 0; side < 4; side += 1) {
      b.within(new Matrix4().makeRotationY((side * Math.PI) / 2), () => {
        b.face([v(-low, -0.2, low), v(low, -0.2, low), v(high, 0.1, high), v(-high, 0.1, high)], { surface: SURFACE.lantern });
        b.face([v(-high - 0.03, 0.1, high + 0.03), v(high + 0.03, 0.1, high + 0.03), v(0, 0.24, 0)], IRON);
        if (!detailed) return;
        b.beamOnWall(-low, -0.2, -high, 0.1, (low + high) / 2 + 0.01, 0.022, 0.012, IRON);
        b.beamOnWall(0, -0.2, 0, 0.1, (low + high) / 2 + 0.01, 0.014, 0.012, IRON);
      });
    }
    b.box([-low - 0.02, -0.24, -low - 0.02], [low + 0.02, -0.2, low + 0.02], IRON);
  });
}

function buildWell(b: ShapeBuilder, detailed: boolean): void {
  const sides = detailed ? 20 : 10;
  b.turned(0, 0, [{ y: -0.8, radius: 1.32 }, { y: 0.82, radius: 1.24 }], sides, { surface: SURFACE.rubble, shade: ({ y }) => (y < 0.2 ? 0.7 : 1) }, false);
  b.turned(0, 0, [{ y: 0.82, radius: 1.34 }, { y: 0.98, radius: 1.34 }, { y: 0.981, radius: 0.92 }, { y: 0.1, radius: 0.92 }], sides, { surface: SURFACE.blocks, tone: TONE.trim }, false);
  b.turned(0, 0, [{ y: 0.1, radius: 0.92 }, { y: 0.101, radius: 0.01 }], sides, { surface: SURFACE.iron, shade: 0.3 }, false);
  for (const x of [-1.12, 1.12]) b.box([x - 0.09, 0.9, -0.09], [x + 0.09, 2.6, 0.09], POST, 'b');
  b.box([-1.3, 2.05, -0.07], [1.3, 2.19, 0.07], WOOD);
  for (const side of [-1, 1]) {
    const slope = [v(-1.55, 2.4, side * 1.05), v(1.55, 2.4, side * 1.05), v(1.55, 3.3, 0), v(-1.55, 3.3, 0)];
    b.face(side > 0 ? slope : slope.reverse(), { surface: SURFACE.tiles });
    const under = [v(-1.55, 2.35, 0.02 * side), v(1.55, 2.35, 0.02 * side), v(1.55, 2.35, side * 1.05), v(-1.55, 2.35, side * 1.05)];
    b.face(side > 0 ? under : under.reverse(), { ...GREY, shade: 0.5 });
  }
  for (const side of [-1, 1]) {
    const gable = [v(1.55 * side, 2.35, 1.05), v(1.55 * side, 2.35, -1.05), v(1.55 * side, 3.3, 0)];
    b.face(side > 0 ? gable : gable.reverse(), GREY);
  }
  if (!detailed) return;
  b.box([-0.012, 1.25, -0.012], [0.012, 2.1, 0.012], GREY, 'tb');
  b.turned(0, 0, [{ y: 1, radius: 0.15 }, { y: 1.28, radius: 0.19 }], 10, WOOD);
}

function buildStall(b: ShapeBuilder, detailed: boolean, variant: number): void {
  const half = 1.55;
  for (const x of [-half, half]) {
    b.box([x - 0.05, -0.2, -0.95], [x + 0.05, 2.15, -0.85], POST, 'b');
    b.box([x - 0.05, -0.2, 0.85], [x + 0.05, 2.5, 0.95], POST, 'b');
  }
  // A striped awning that hangs a little between its poles, seen from above and below.
  const strips = detailed ? 5 : 1;
  const sag = (t: number): number => -0.16 * Math.sin(Math.PI * t);
  const cloth: Look = { surface: SURFACE.cloth, tone: variant };
  for (let i = 0; i < strips; i += 1) {
    const t0 = i / strips;
    const t1 = (i + 1) / strips;
    const at = (t: number, x: number): Vector3 => v(x, 2.05 + 0.5 * t + sag(t), -1.15 + 2.4 * t);
    const top = [at(t0, half + 0.15), at(t0, -half - 0.15), at(t1, -half - 0.15), at(t1, half + 0.15)];
    b.face(top, cloth);
    b.face([...top].reverse(), { ...cloth, shade: 0.75 });
  }
  const flap = [v(-half - 0.15, 2.3, 1.25), v(half + 0.15, 2.3, 1.25), v(half + 0.15, 2.55, 1.25), v(-half - 0.15, 2.55, 1.25)];
  b.face(flap, cloth);
  b.face([...flap].reverse(), { ...cloth, shade: 0.7 });
  b.box([-half + 0.08, 0.82, -0.2], [half - 0.08, 0.88, 0.75], GREY);
  for (const x of [-half + 0.2, half - 0.2]) b.box([x - 0.04, -0.2, -0.12], [x + 0.04, 0.82, 0.68], { ...WOOD, shade: 0.7 }, 'bt');
  if (!detailed) return;
  // Baskets and boxes of goods.
  const goods = [[-1.05, 0.25], [-0.4, 0.3], [0.25, 0.2], [0.95, 0.3]];
  goods.forEach(([x, z], i) => {
    if ((i + variant) % 2 === 0) {
      b.turned(x, z, [{ y: 0.88, radius: 0.17 }, { y: 1.06, radius: 0.24 }], 10, { ...GREY, shade: 0.9 }, false);
      b.turned(x, z, [{ y: 1.04, radius: 0.22 }, { y: 1.14, radius: 0.12 }, { y: 1.17, radius: 0.01 }], 10, { surface: SURFACE.cloth, tone: i * 2 + variant }, false);
    } else {
      b.box([x - 0.26, 0.88, z - 0.18], [x + 0.26, 1.04, z + 0.18], GREY, 'b');
      b.box([x - 0.22, 0.9, z - 0.14], [x + 0.22, 1.09, z + 0.14], { surface: SURFACE.cloth, tone: i * 2 + 1 + variant }, 'b');
    }
  });
}

function buildBarrel(b: ShapeBuilder, detailed: boolean): void {
  const sides = detailed ? 14 : 8;
  b.turned(0, 0, [{ y: 0, radius: 0.27 }, { y: 0.24, radius: 0.335 }, { y: 0.62, radius: 0.335 }, { y: 0.86, radius: 0.27 }], sides, { ...GREY, upright: true, shade: ({ y }) => (y < 0.1 ? 0.6 : 1) });
  if (!detailed) return;
  for (const [y, radius] of [[0.12, 0.31], [0.3, 0.345], [0.54, 0.345], [0.72, 0.31]]) {
    b.turned(0, 0, [{ y, radius }, { y: y + 0.045, radius }], sides, IRON, false);
  }
}

function buildCrates(b: ShapeBuilder, detailed: boolean): void {
  const crate = (x: number, y: number, z: number, size: number, turn: number): void => {
    b.within(new Matrix4().makeRotationY(turn).setPosition(x, y, z), () => {
      const half = size / 2;
      b.box([-half, 0, -half], [half, size * 0.85, half], { ...GREY, shade: ({ y: h }) => (y + h < 0.1 ? 0.6 : 0.95) }, 'b');
      if (!detailed) return;
      for (let side = 0; side < 4; side += 1) {
        b.within(new Matrix4().makeRotationY((side * Math.PI) / 2), () => {
          for (const sx of [-half + 0.04, half - 0.04]) b.beamOnWall(sx, 0, sx, size * 0.85, half, 0.08, 0.018, WOOD);
          b.beamOnWall(-half + 0.08, 0.06, half - 0.08, size * 0.85 - 0.06, half, 0.07, 0.014, WOOD);
        });
      }
    });
  };
  crate(0, 0, 0, 0.72, 0.1);
  crate(0.82, 0, 0.06, 0.6, -0.25);
  crate(0.12, 0.62, -0.02, 0.52, 0.5);
}

function buildBench(b: ShapeBuilder): void {
  b.box([-0.85, 0.42, -0.19], [0.85, 0.48, 0.19], GREY);
  for (const x of [-0.62, 0.62]) b.box([x - 0.05, -0.1, -0.15], [x + 0.05, 0.42, 0.15], { ...WOOD, upright: true, shade: 0.7 }, 'bt');
}

function buildCart(b: ShapeBuilder, detailed: boolean): void {
  b.box([-0.62, 0.62, -1.1], [0.62, 0.7, 1.1], GREY);
  for (const x of [-0.62, 0.62]) b.box([x - 0.03, 0.7, -1.1], [x + 0.03, 1.08, 1.1], GREY, 'b');
  for (const z of [-1.1, 1.07]) b.box([-0.62, 0.7, z], [0.62, 1.08, z + 0.03], GREY, 'b');
  // Two shafts rest on the ground in front.
  for (const x of [-0.42, 0.42]) {
    b.face([v(x - 0.04, 0.68, 1.1), v(x + 0.04, 0.68, 1.1), v(x + 0.04, 0.1, 2.5), v(x - 0.04, 0.1, 2.5)].reverse(), WOOD);
    b.face([v(x - 0.04, 0.6, 1.1), v(x + 0.04, 0.6, 1.1), v(x + 0.04, 0.02, 2.5), v(x - 0.04, 0.02, 2.5)], { ...WOOD, shade: 0.5 });
    for (const side of [-1, 1]) {
      const cheek = [v(x + 0.04 * side, 0.02, 2.5), v(x + 0.04 * side, 0.6, 1.1), v(x + 0.04 * side, 0.68, 1.1), v(x + 0.04 * side, 0.1, 2.5)];
      b.face(side > 0 ? cheek : cheek.reverse(), WOOD);
    }
  }
  const spokes = detailed ? 10 : 0;
  for (const side of [-1, 1]) {
    b.within(new Matrix4().makeRotationY((side * Math.PI) / 2).setPosition(0.74 * side, 0.55, -0.1), () => {
      const rim = detailed ? 16 : 8;
      for (let i = 0; i < rim; i += 1) {
        const a = (i / rim) * Math.PI * 2;
        const c = ((i + 1) / rim) * Math.PI * 2;
        const at = (angle: number, r: number, z: number): Vector3 => v(Math.sin(angle) * r, Math.cos(angle) * r, z);
        b.face([at(c, 0.46, 0.04), at(a, 0.46, 0.04), at(a, 0.56, 0.04), at(c, 0.56, 0.04)].reverse(), WOOD);
        b.face([at(c, 0.46, -0.04), at(a, 0.46, -0.04), at(a, 0.56, -0.04), at(c, 0.56, -0.04)], { ...WOOD, shade: 0.6 });
        b.face([at(a, 0.56, 0.04), at(a, 0.56, -0.04), at(c, 0.56, -0.04), at(c, 0.56, 0.04)].reverse(), IRON);
        b.face([at(a, 0.46, 0.04), at(a, 0.46, -0.04), at(c, 0.46, -0.04), at(c, 0.46, 0.04)], { ...WOOD, shade: 0.6 });
      }
      for (let i = 0; i < spokes; i += 1) {
        const angle = (i / spokes) * Math.PI * 2;
        b.beamOnWall(0, 0, Math.sin(angle) * 0.48, Math.cos(angle) * 0.48, -0.01, 0.045, 0.03, WOOD);
      }
      b.box([-0.08, -0.08, -0.1], [0.08, 0.08, 0.1], WOOD);
    });
  }
}

function buildWoodpile(b: ShapeBuilder, detailed: boolean): void {
  const rows = detailed ? 5 : 1;
  if (!detailed) {
    b.box([-0.9, 0, -0.32], [0.9, 0.8, 0.32], GREY, 'b');
    return;
  }
  for (let row = 0; row < rows; row += 1) {
    const count = 11 - (row % 2);
    for (let i = 0; i < count; i += 1) {
      const x = -0.9 + (i + 0.5 + (row % 2) * 0.5) * 0.165;
      const y = 0.085 + row * 0.15;
      const r = 0.083;
      const log = Array.from({ length: 6 }, (_, k) => {
        const angle = (k / 6) * Math.PI * 2 + i;
        return v(x - Math.sin(angle) * r, y + Math.cos(angle) * r, 0.32);
      });
      b.face(log, { ...GREY, shade: 0.95 - 0.06 * ((i * 7 + row * 3) % 4) });
      if (row === rows - 1) b.box([x - r, y, -0.32], [x + r, y + r * 0.8, 0.31], { ...WOOD, shade: 0.9 }, 'bf');
    }
  }
  b.box([-0.92, 0, -0.32], [0.92, 0.72, 0.28], { ...WOOD, shade: 0.35 }, 'bt');
}

const block = (name: BuiltThing, from: [number, number, number], to: [number, number, number]) => (matrix: Matrix4): Solid[] => [
  boxSolid(name, matrix, from, to),
];

/** Index of each kind, for placing them. */
export const PROP = { lamp: 0, well: 1, stallA: 2, stallB: 3, barrel: 4, crates: 5, bench: 6, cart: 7, woodpile: 8 } as const;

export const PROP_KINDS: readonly PropKind[] = [
  { name: 'street lamp', build: buildLamp, solids: block('street lamp', [-0.12, -0.3, -0.12], [0.12, 3.3, 0.12]) },
  {
    name: 'well',
    build: buildWell,
    solids: (matrix) => [
      roundSolid('well', matrix, 0, 0, { y: -0.5, radius: 1.32 }, { y: 0.98, radius: 1.3 }, 12),
      boxSolid('well', matrix, [-1.22, 0.9, -0.1], [-1.02, 2.5, 0.1]),
      boxSolid('well', matrix, [1.02, 0.9, -0.1], [1.22, 2.5, 0.1]),
      boxSolid('well', matrix, [-1.55, 2.35, -1.05], [1.55, 2.9, 1.05]),
    ],
  },
  ...[0, 1].map((variant): PropKind => ({
    name: 'market stall',
    build: (b, detailed) => buildStall(b, detailed, variant),
    solids: (matrix) => [
      boxSolid('market stall', matrix, [-1.6, -0.2, -0.3], [1.6, 1, 0.95]),
      boxSolid('market stall', matrix, [-1.6, -0.2, -0.95], [-1.5, 2.1, 0.95]),
      boxSolid('market stall', matrix, [1.5, -0.2, -0.95], [1.6, 2.1, 0.95]),
    ],
  })),
  {
    name: 'street furniture',
    build: buildBarrel,
    solids: (matrix) => [roundSolid('street furniture', matrix, 0, 0, { y: 0, radius: 0.33 }, { y: 0.86, radius: 0.3 }, 10)],
  },
  { name: 'street furniture', build: buildCrates, solids: block('street furniture', [-0.4, -0.1, -0.4], [1.1, 0.65, 0.4]) },
  { name: 'street furniture', build: buildBench, solids: block('street furniture', [-0.85, -0.1, -0.19], [0.85, 0.48, 0.19]) },
  { name: 'street furniture', build: buildCart, solids: block('street furniture', [-0.8, 0, -1.1], [0.8, 1.08, 1.15]) },
  { name: 'street furniture', build: buildWoodpile, solids: block('street furniture', [-0.92, -0.1, -0.32], [0.92, 0.82, 0.32]) },
];
