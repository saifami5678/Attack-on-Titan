import { HOUSE_TYPES } from './HouseTypes';
import type { Placement, TownPlan } from './TownPlan';

/**
 * A map of how brightly the street lamps light each spot of the town. Working it out once
 * lets any number of lamps shine at night at the cost of reading a single picture.
 */
export const LAMP_MAP_SIZE = 512;
/** Half the width of the square of land that the map covers, centred on the town square. */
export const LAMP_MAP_REACH = 300;
/** Height of the flame, and how far the arm holds it out over the street. */
export const LAMP_HEIGHT = 2.95;
export const LAMP_ARM = 0.5;
const LAMP_RANGE = 17;
/** Light still reaches this far past the outer face of a house, so its walls are lit. */
const WALL_MARGIN = 1.4;

export interface LampLight {
  centreX: number;
  centreZ: number;
  levels: Uint8Array<ArrayBuffer>;
}

/** Where the flame of a lamp hangs. Its post stands at the placement and its arm points along +Z. */
export function lampFlame({ x, z, yaw }: Placement): { x: number; z: number } {
  return { x: x + Math.sin(yaw) * LAMP_ARM, z: z + Math.cos(yaw) * LAMP_ARM };
}

interface Blocker {
  x: number;
  z: number;
  cos: number;
  sin: number;
  halfWidth: number;
  halfDepth: number;
}

/** True if the straight line from a to b passes through a house. */
function crosses(box: Blocker, ax: number, az: number, bx: number, bz: number): boolean {
  const toLocal = (x: number, z: number): [number, number] => [
    (x - box.x) * box.cos - (z - box.z) * box.sin,
    (x - box.x) * box.sin + (z - box.z) * box.cos,
  ];
  const [x0, z0] = toLocal(ax, az);
  const [x1, z1] = toLocal(bx, bz);
  let enter = 0;
  let leave = 1;
  for (const [from, to, half] of [[x0, x1, box.halfWidth], [z0, z1, box.halfDepth]]) {
    const change = to - from;
    if (Math.abs(change) < 1e-9) {
      if (Math.abs(from) > half) return false;
      continue;
    }
    const a = (-half - from) / change;
    const b = (half - from) / change;
    enter = Math.max(enter, Math.min(a, b));
    leave = Math.min(leave, Math.max(a, b));
  }
  return enter < leave;
}

export function buildLampLight(plan: TownPlan): LampLight {
  const size = LAMP_MAP_SIZE;
  const spacing = (LAMP_MAP_REACH * 2) / size;
  const { x: centreX, z: centreZ } = plan.plaza;
  const light = new Float32Array(size * size);
  const houses: Blocker[] = plan.houses.map(({ x, z, yaw, type }) => ({
    x,
    z,
    cos: Math.cos(yaw),
    sin: Math.sin(yaw),
    halfWidth: Math.max(0.5, HOUSE_TYPES[type].width / 2 - WALL_MARGIN * 0.4),
    halfDepth: Math.max(0.5, HOUSE_TYPES[type].depth / 2 - WALL_MARGIN),
  }));

  for (const lamp of plan.lamps) {
    const flame = lampFlame(lamp);
    const near = houses.filter((house) => Math.hypot(house.x - flame.x, house.z - flame.z) < LAMP_RANGE + 8);
    const column = (flame.x - centreX + LAMP_MAP_REACH) / spacing - 0.5;
    const row = (flame.z - centreZ + LAMP_MAP_REACH) / spacing - 0.5;
    const reach = Math.ceil(LAMP_RANGE / spacing);
    for (let j = Math.max(0, Math.floor(row) - reach); j <= Math.min(size - 1, row + reach + 1); j += 1) {
      for (let i = Math.max(0, Math.floor(column) - reach); i <= Math.min(size - 1, column + reach + 1); i += 1) {
        const distance = Math.hypot(i - column, j - row) * spacing;
        if (distance >= LAMP_RANGE) continue;
        const x = (i + 0.5) * spacing - LAMP_MAP_REACH + centreX;
        const z = (j + 0.5) * spacing - LAMP_MAP_REACH + centreZ;
        if (near.some((house) => crosses(house, flame.x, flame.z, x, z))) continue;
        const edge = 1 - (distance / LAMP_RANGE) ** 2;
        light[j * size + i] += (edge * edge) / (1 + (distance / 3.1) ** 2);
      }
    }
  }
  // The square root keeps faint light smooth when stored in whole steps.
  return { centreX, centreZ, levels: Uint8Array.from(light, (value) => Math.round(Math.sqrt(Math.min(1, value / 1.5)) * 255)) };
}
