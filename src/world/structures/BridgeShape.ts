import { Matrix4, Vector3 } from 'three';
import type { Bridge } from '../landscape/Roads';
import { SURFACE, ShapeBuilder, TONE, type Look } from './ShapeBuilder';
import { solidFrom, type Corner, type Solid } from './Solids';

const RAIL = 0.42;
const RAIL_HEIGHT = 0.95;
/** Arches, as middle and half width along the bridge. Piers stand in between. */
const ARCHES = [
  { middle: -8.3, half: 2.6 },
  { middle: 0, half: 4.2 },
  { middle: 8.3, half: 2.6 },
] as const;
/** Stone between the top of an arch and the roadway. */
const CROWN = 0.6;

const v = (x: number, y: number, z: number): Vector3 => new Vector3(x, y, z);

/** X runs along the bridge, away from the town. Y is height above sea level. */
export function bridgeMatrix({ x, z, directionX, directionZ }: Bridge): Matrix4 {
  return new Matrix4()
    .makeBasis(v(directionX, 0, directionZ), v(0, 1, 0), v(-directionZ, 0, directionX))
    .setPosition(x, 0, z);
}

/** The roadway rises to the middle in one smooth curve through its three known heights. */
export function deckHeight(bridge: Bridge, x: number): number {
  const t = x / bridge.halfLength;
  const { nearHeight, middleHeight, farHeight } = bridge;
  return middleHeight + ((farHeight - nearHeight) / 2) * t + ((farHeight + nearHeight) / 2 - middleHeight) * t * t;
}

interface Slice {
  x0: number;
  x1: number;
  /** Underside of the masonry at both ends: an arch, or the footing of a pier. */
  low0: number;
  low1: number;
  isArch: boolean;
}

/** Cuts the bridge into upright slices, finer where an arch curves. */
function sliceBridge(bridge: Bridge, perArch: number): Slice[] {
  const footing = bridge.riverBed - 1.6;
  const slices: Slice[] = [];
  let x = -bridge.halfLength;
  const solid = (to: number): void => {
    const pieces = Math.max(1, Math.round((to - x) / 3));
    const from = x;
    for (let i = 0; i < pieces; i += 1) {
      slices.push({ x0: from + ((to - from) * i) / pieces, x1: from + ((to - from) * (i + 1)) / pieces, low0: footing, low1: footing, isArch: false });
    }
    x = to;
  };
  for (const { middle, half } of ARCHES) {
    solid(middle - half);
    const springing = bridge.waterLevel + 0.15;
    const rise = deckHeight(bridge, middle) - CROWN - springing;
    const low = (angle: number): number => springing + rise * Math.sin(angle);
    for (let i = 0; i < perArch; i += 1) {
      const a = (i / perArch) * Math.PI;
      const b = ((i + 1) / perArch) * Math.PI;
      slices.push({ x0: middle - Math.cos(a) * half, x1: middle - Math.cos(b) * half, low0: low(a), low1: low(b), isArch: true });
    }
    x = middle + half;
  }
  solid(bridge.halfLength);
  return slices;
}

export function buildBridgeShape(bridge: Bridge, detailed: boolean): ShapeBuilder {
  const b = new ShapeBuilder();
  const rubble: Look = { surface: SURFACE.rubble };
  const pale: Look = { surface: SURFACE.blocks, tone: TONE.trim };
  const deck = (x: number): number => deckHeight(bridge, x);
  const edge = bridge.halfWidth + RAIL;
  const footing = bridge.riverBed - 1.6;

  for (const { x0, x1, low0, low1, isArch } of sliceBridge(bridge, detailed ? 12 : 6)) {
    for (const side of [1, -1]) {
      const z = edge * side;
      const face = [v(x0, low0, z), v(x1, low1, z), v(x1, deck(x1) + RAIL_HEIGHT, z), v(x0, deck(x0) + RAIL_HEIGHT, z)];
      b.face(side > 0 ? face : face.reverse(), rubble);
      const inside = bridge.halfWidth * side;
      const inner = [v(x1, deck(x1), inside), v(x0, deck(x0), inside), v(x0, deck(x0) + RAIL_HEIGHT, inside), v(x1, deck(x1) + RAIL_HEIGHT, inside)];
      b.face(side > 0 ? inner : inner.reverse(), { ...rubble, shade: 0.8 });
      // Flat coping stones along the top, a little wider than the wall.
      const [za, zb] = [Math.min(inside, z) - 0.06, Math.max(inside, z) + 0.06];
      const at = (x: number, up: number, zz: number): Vector3 => v(x, deck(x) + RAIL_HEIGHT + up, zz);
      b.face([at(x0, 0.14, zb), at(x1, 0.14, zb), at(x1, 0.14, za), at(x0, 0.14, za)], pale);
      b.face([at(x0, 0, zb), at(x1, 0, zb), at(x1, 0.14, zb), at(x0, 0.14, zb)], { ...pale, shade: 0.9 });
      b.face([at(x1, 0, za), at(x0, 0, za), at(x0, 0.14, za), at(x1, 0.14, za)], { ...pale, shade: 0.9 });
      if (isArch && detailed) {
        // Wedge stones along the rim of the arch.
        const rim = (x: number, low: number): number => Math.min(low + 0.46, deck(x) - 0.05);
        const proud = z + 0.05 * side;
        const stone = [v(x0, low0, proud), v(x1, low1, proud), v(x1, rim(x1, low1), proud), v(x0, rim(x0, low0), proud)];
        b.face(side > 0 ? stone : stone.reverse(), pale);
      }
    }
    b.face([v(x0, deck(x0), bridge.halfWidth), v(x1, deck(x1), bridge.halfWidth), v(x1, deck(x1), -bridge.halfWidth), v(x0, deck(x0), -bridge.halfWidth)], { surface: SURFACE.blocks, tone: TONE.trodden, print: 2.1 });
    if (isArch) {
      const shade = (p: Vector3): number => 0.4 + 0.3 * Math.abs(p.z / edge);
      b.face([v(x0, low0, -edge), v(x1, low1, -edge), v(x1, low1, edge), v(x0, low0, edge)], { ...rubble, shade });
    }
  }

  for (const { middle, half } of ARCHES) {
    for (const end of [-1, 1]) {
      // The sides of the piers below the arches.
      const x = middle + half * end;
      const top = bridge.waterLevel + 0.15;
      const face = [v(x, footing, -edge), v(x, footing, edge), v(x, top, edge), v(x, top, -edge)];
      b.face(end > 0 ? face : face.reverse(), { ...rubble, shade: 0.6 });
    }
  }
  // Pointed stones split the current in front of each pier, upstream and downstream.
  for (const pier of [-1, 1]) {
    const x0 = Math.min(pier * 4.2, pier * 5.7);
    const x1 = x0 + 1.5;
    const top = bridge.waterLevel + 1.25;
    for (const side of [1, -1]) {
      const z = edge * side;
      const nose = v((x0 + x1) / 2, 0, z + 1.35 * side);
      const pieces = [
        [v(x0, footing, z), v(nose.x, footing, nose.z), v(nose.x, top, nose.z), v(x0, top, z)],
        [v(nose.x, footing, nose.z), v(x1, footing, z), v(x1, top, z), v(nose.x, top, nose.z)],
        [v(x0, top, z), v(nose.x, top, nose.z), v((x0 + x1) / 2, top + 1.1, z)],
        [v(nose.x, top, nose.z), v(x1, top, z), v((x0 + x1) / 2, top + 1.1, z)],
      ];
      for (const face of pieces) b.face(side > 0 ? face : face.reverse(), pale);
    }
  }
  return b;
}

export function bridgeSolids(bridge: Bridge): Solid[] {
  const matrix = bridgeMatrix(bridge);
  const edge = bridge.halfWidth + RAIL;
  const thing = 'stone bridge';
  const solids: Solid[] = [];
  const block = (x0: number, x1: number, z0: number, z1: number, low: [number, number], high: [number, number]): void => {
    const corners: Corner[] = [];
    [x0, x1].forEach((x, i) => {
      for (const z of [z0, z1]) corners.push([x, low[i], z], [x, high[i], z]);
    });
    solids.push(solidFrom(thing, matrix, corners));
  };
  for (const { x0, x1, low0, low1 } of sliceBridge(bridge, 6)) {
    const deck: [number, number] = [deckHeight(bridge, x0), deckHeight(bridge, x1)];
    block(x0, x1, -edge, edge, [Math.min(low0, deck[0] - 0.2), Math.min(low1, deck[1] - 0.2)], deck);
    const rail: [number, number] = [deck[0] + RAIL_HEIGHT + 0.14, deck[1] + RAIL_HEIGHT + 0.14];
    for (const side of [-1, 1]) {
      const [z0, z1] = side < 0 ? [-edge, -bridge.halfWidth] : [bridge.halfWidth, edge];
      block(x0, x1, z0, z1, [deck[0] - 0.2, deck[1] - 0.2], rail);
    }
  }
  return solids;
}
