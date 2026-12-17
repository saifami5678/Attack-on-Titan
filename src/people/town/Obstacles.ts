import { HALL, HOUSE_TYPES } from '../../world/landscape/HouseTypes';
import type { LandscapePlan } from '../../world/landscape/Landscape';
import type { Placement } from '../../world/landscape/TownPlan';
import type { PlacedProp } from '../../world/structures/PropPlacement';
import { PROP } from '../../world/structures/PropShapes';

interface Box {
  x: number;
  z: number;
  cos: number;
  sin: number;
  left: number;
  right: number;
  back: number;
  front: number;
}

/** Ground that each kind of prop takes up, in its own directions: left, right, back, front. */
const PROP_AREAS: Readonly<Record<number, readonly [number, number, number, number]>> = {
  [PROP.lamp]: [-0.15, 0.15, -0.15, 0.15],
  [PROP.well]: [-1.35, 1.35, -1.35, 1.35],
  [PROP.stallA]: [-1.65, 1.65, -0.95, 0.95],
  [PROP.stallB]: [-1.65, 1.65, -0.95, 0.95],
  [PROP.barrel]: [-0.33, 0.33, -0.33, 0.33],
  [PROP.crates]: [-0.4, 1.1, -0.4, 0.4],
  [PROP.bench]: [-0.85, 0.85, -0.2, 0.2],
  [PROP.cart]: [-0.8, 0.8, -1.1, 1.15],
  [PROP.woodpile]: [-0.92, 0.92, -0.32, 0.32],
};
const CELL = 12;

/** Finds out quickly whether people can stand or walk somewhere without bumping into houses or props. */
export class Obstacles {
  private readonly cells = new Map<number, Box[]>();

  constructor(plan: LandscapePlan, props: readonly PlacedProp[]) {
    for (const house of [...plan.townPlan.houses, ...plan.countryHouses]) {
      const { width, depth } = HOUSE_TYPES[house.type];
      this.add(house, [-width / 2, width / 2, -depth / 2, depth / 2]);
    }
    // The tower and its steps stand out in front of the hall.
    const { hall } = plan.townPlan;
    this.add(hall, [-HALL.width / 2, HALL.width / 2, -HALL.depth / 2, HALL.depth / 2]);
    this.add(hall, [-HALL.towerSize / 2, HALL.towerSize / 2, 0, HALL.depth / 2 + HALL.towerSize / 2 + 1.5]);
    for (const prop of props) this.add(prop, PROP_AREAS[prop.kind]);
  }

  private key(x: number, z: number): number {
    return (Math.floor(x / CELL) + 4096) * 8192 + Math.floor(z / CELL) + 4096;
  }

  private add({ x, z, yaw }: Placement, [left, right, back, front]: readonly [number, number, number, number]): void {
    const box: Box = { x, z, cos: Math.cos(yaw), sin: Math.sin(yaw), left, right, back, front };
    // Found from any spot up to a metre away from it.
    const reach = Math.hypot(Math.max(-left, right), Math.max(-back, front)) + 1;
    for (let cx = Math.floor((x - reach) / CELL); cx <= Math.floor((x + reach) / CELL); cx += 1) {
      for (let cz = Math.floor((z - reach) / CELL); cz <= Math.floor((z + reach) / CELL); cz += 1) {
        const key = this.key(cx * CELL, cz * CELL);
        const list = this.cells.get(key);
        if (list) list.push(box);
        else this.cells.set(key, [box]);
      }
    }
  }

  /** @param clearance metres to keep from the nearest edge, up to 1 */
  isFree(x: number, z: number, clearance: number): boolean {
    for (const box of this.cells.get(this.key(x, z)) ?? []) {
      const dx = x - box.x;
      const dz = z - box.z;
      const across = dx * box.cos - dz * box.sin;
      const ahead = dx * box.sin + dz * box.cos;
      const outside = Math.hypot(
        Math.max(box.left - across, 0, across - box.right),
        Math.max(box.back - ahead, 0, ahead - box.front),
      );
      if (outside < clearance) return false;
    }
    return true;
  }

  /** Whether one can walk straight from a to b. The last `slack` metres before b are not checked. */
  isWayFree(ax: number, az: number, bx: number, bz: number, clearance: number, slack = 0): boolean {
    const length = Math.hypot(bx - ax, bz - az);
    const steps = Math.ceil(length / 0.35);
    for (let i = 0; i <= steps; i += 1) {
      const t = i / Math.max(1, steps);
      if ((1 - t) * length < slack) break;
      if (!this.isFree(ax + (bx - ax) * t, az + (bz - az) * t, clearance)) return false;
    }
    return true;
  }
}
