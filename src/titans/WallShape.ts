import type { Point } from '../world/landscape/PlanningGrid';
import type { TownWall } from '../world/landscape/TownPlan';

/** Titans never come closer than this to the middle of a gate. */
export const GATE_ROOM = 70;

/**
 * The outline of the great wall, as seen from above. Titans are kept outside it, and well
 * away from the two gates, which are open archways.
 */
export class WallShape {
  private readonly xs: Float64Array;
  private readonly zs: Float64Array;
  /** The middle of each gate. */
  readonly gates: readonly Point[];

  constructor(wall: Pick<TownWall, 'corners' | 'gates'>) {
    const { corners } = wall;
    this.xs = Float64Array.from(corners, ({ x }) => x);
    this.zs = Float64Array.from(corners, ({ z }) => z);
    this.gates = wall.gates.map(({ section }) => {
      const a = corners[section];
      const b = corners[(section + 1) % corners.length];
      return { x: (a.x + b.x) / 2, z: (a.z + b.z) / 2 };
    });
  }

  /** Metres to the middle of the nearest gate. */
  gateDistance(x: number, z: number): number {
    let nearest = Infinity;
    for (const gate of this.gates) nearest = Math.min(nearest, Math.hypot(x - gate.x, z - gate.z));
    return nearest;
  }

  /** Moves a point out of the space in front of the gates. */
  keepFromGates(x: number, z: number, room = GATE_ROOM): { x: number; z: number } {
    for (const gate of this.gates) {
      const dx = x - gate.x;
      const dz = z - gate.z;
      const distance = Math.hypot(dx, dz);
      if (distance >= room) continue;
      if (distance < 1e-6) return { x: gate.x + room, z: gate.z };
      return { x: gate.x + (dx / distance) * room, z: gate.z + (dz / distance) * room };
    }
    return { x, z };
  }

  /** Inside the town, measured to the middle of the wall. */
  isInside(x: number, z: number): boolean {
    const { xs, zs } = this;
    let inside = false;
    for (let i = 0, j = xs.length - 1; i < xs.length; j = i, i += 1) {
      if (zs[i] > z !== zs[j] > z && x < ((xs[j] - xs[i]) * (z - zs[i])) / (zs[j] - zs[i]) + xs[i]) inside = !inside;
    }
    return inside;
  }

  /** The nearest point on the middle of the wall. */
  nearest(x: number, z: number): { x: number; z: number; distance: number } {
    const { xs, zs } = this;
    let best = { x: xs[0], z: zs[0], distance: Infinity };
    for (let i = 0; i < xs.length; i += 1) {
      const j = (i + 1) % xs.length;
      const dx = xs[j] - xs[i];
      const dz = zs[j] - zs[i];
      const t = Math.min(1, Math.max(0, ((x - xs[i]) * dx + (z - zs[i]) * dz) / (dx * dx + dz * dz || 1)));
      const px = xs[i] + dx * t;
      const pz = zs[i] + dz * t;
      const distance = Math.hypot(x - px, z - pz);
      if (distance < best.distance) best = { x: px, z: pz, distance };
    }
    return best;
  }

  /** Metres from the middle of the wall: positive outside the town, negative inside. */
  outsideBy(x: number, z: number): number {
    const { distance } = this.nearest(x, z);
    return this.isInside(x, z) ? -distance : distance;
  }

  /**
   * Moves a point that came closer to the wall than `clearance` back out, straight away
   * from the wall.
   */
  keepOut(x: number, z: number, clearance: number): { x: number; z: number } {
    const near = this.nearest(x, z);
    const inside = this.isInside(x, z);
    const outside = inside ? -near.distance : near.distance;
    if (outside >= clearance) return { x, z };
    let awayX = x - near.x;
    let awayZ = z - near.z;
    const length = Math.hypot(awayX, awayZ);
    if (length < 1e-6 || inside) {
      // Straight out from the middle of the town.
      const middle = this.middle;
      awayX = near.x - middle.x;
      awayZ = near.z - middle.z;
    }
    const scale = 1 / (Math.hypot(awayX, awayZ) || 1);
    return { x: near.x + awayX * scale * clearance, z: near.z + awayZ * scale * clearance };
  }

  get middle(): { x: number; z: number } {
    let x = 0;
    let z = 0;
    for (let i = 0; i < this.xs.length; i += 1) {
      x += this.xs[i] / this.xs.length;
      z += this.zs[i] / this.zs.length;
    }
    return { x, z };
  }
}
