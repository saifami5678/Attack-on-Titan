import type { Vector3 } from 'three';
import { WALL, type TownWall } from '../world/landscape/TownPlan';

/** The view all around is divided into this many directions. */
const DIRECTIONS = 360;
const STEP = (Math.PI * 2) / DIRECTIONS;
/** The gatehouse around a gate is ignored: one can look through the opening. */
const GATE_ROOM = WALL.gateWidth / 2 + 1.5;
/** Look again when the viewer has moved this far, in metres. */
const MOVE_LIMIT = 0.8;
/** Counts as hidden only if the wall reaches this much higher, in metres, to allow for that movement. */
const MARGIN = 1.2;

/** Where a line of sight meets the wall. */
interface Crossing {
  section: number;
  distance: number;
  /** Height gained per metre of distance by a line of sight that just passes over the wall. */
  slope: number;
  /** False where one can look through a gate. */
  solid: boolean;
  /** On which side of a gate it is: -1 or 1, or 0 on a section without one. */
  side: number;
}

/**
 * Knows what the great wall hides from the viewer. From outside, that is nearly the whole
 * town; from a street, most of the land outside. Leaving those things out saves a lot of drawing.
 */
export class WallHorizon {
  /** Per direction: how steeply one must look up to see past the wall, and how far away it is. */
  private readonly slopes = new Float32Array(DIRECTIONS).fill(-Infinity);
  private readonly distances = new Float32Array(DIRECTIONS).fill(Infinity);
  private readonly viewer = { x: Infinity, y: 0, z: 0 };

  constructor(private readonly wall: TownWall) {}

  /** @returns true if what is hidden may have changed */
  look({ x, y, z }: Pick<Vector3, 'x' | 'y' | 'z'>): boolean {
    const { viewer } = this;
    if (Math.hypot(x - viewer.x, y - viewer.y, z - viewer.z) < MOVE_LIMIT) return false;
    viewer.x = x;
    viewer.y = y;
    viewer.z = z;
    let before = this.crossings(0);
    for (let i = 0; i < DIRECTIONS; i += 1) {
      const after = this.crossings((i + 1) * STEP);
      this.slopes[i] = -Infinity;
      this.distances[i] = Infinity;
      for (const a of before) {
        for (const b of after) {
          if (!a.solid || !b.solid || !this.connected(a.section, b.section)) continue;
          // Seen at a sharp angle, the whole gate can lie between two directions.
          if (a.section === b.section && a.side !== b.side) continue;
          const slope = Math.min(a.slope, b.slope);
          if (slope <= this.slopes[i]) continue;
          this.slopes[i] = slope;
          this.distances[i] = Math.max(a.distance, b.distance);
        }
      }
      before = after;
    }
    return true;
  }

  /** The wall has no gap between two meeting points on the same section or on neighbours. */
  private connected(a: number, b: number): boolean {
    const apart = Math.abs(a - b);
    return apart <= 1 || apart === this.wall.corners.length - 1;
  }

  /** Every place where a line of sight in one direction crosses the wall. */
  private crossings(angle: number): Crossing[] {
    const { corners, gates } = this.wall;
    const { x, y, z } = this.viewer;
    const dx = Math.cos(angle);
    const dz = Math.sin(angle);
    const found: Crossing[] = [];
    corners.forEach((a, section) => {
      const b = corners[(section + 1) % corners.length];
      const ex = b.x - a.x;
      const ez = b.z - a.z;
      const across = dx * ez - dz * ex;
      if (Math.abs(across) < 1e-9) return;
      const distance = ((a.x - x) * ez - (a.z - z) * ex) / across;
      const along = ((a.x - x) * dz - (a.z - z) * dx) / across;
      if (distance <= 0 || along < 0 || along > 1) return;
      const length = Math.hypot(ex, ez);
      const isGate = gates.some((gate) => gate.section === section);
      found.push({
        section,
        distance,
        slope: (a.top + (b.top - a.top) * along - MARGIN - y) / Math.max(distance, 0.5),
        side: isGate ? Math.sign(along - 0.5) : 0,
        solid: !isGate || Math.abs(along - 0.5) * length > GATE_ROOM + distance * STEP,
      });
    });
    return found;
  }

  /**
   * Whether the wall hides everything within `radius` of a spot, up to the height `top`.
   * In doubt the answer is no.
   */
  hides(x: number, z: number, radius: number, top: number): boolean {
    const { viewer, slopes, distances } = this;
    const dx = x - viewer.x;
    const dz = z - viewer.z;
    const distance = Math.hypot(dx, dz);
    const nearest = distance - radius - MOVE_LIMIT;
    if (nearest <= 1) return false;
    const rise = top - viewer.y;
    const slope = rise / (rise > 0 ? nearest : distance + radius);
    const middle = Math.atan2(dz, dx);
    const spread = Math.asin(Math.min(1, (radius + MOVE_LIMIT) / distance));
    const first = Math.floor((middle - spread) / STEP);
    const last = Math.floor((middle + spread) / STEP);
    for (let i = first; i <= last; i += 1) {
      const direction = ((i % DIRECTIONS) + DIRECTIONS) % DIRECTIONS;
      if (slope > slopes[direction] || nearest < distances[direction]) return false;
    }
    return true;
  }
}
