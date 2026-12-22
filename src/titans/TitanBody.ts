import { Vector3 } from 'three';
import { REACH_CHEST, REACH_PELVIS, REACH_SINK } from '../people/CrowdPoses';

/*
 * The body of a Titan as a few rounded rods (legs, body, arms, neck, head), for what touches
 * it: hooks that bite it, knives, and the player, who cannot go through it. The drawn body
 * moves more than this; the rods stand as a Titan stands, and the upper ones bend forwards
 * about the hips when it reaches down.
 */

/** A Titan's figure as made, before it is made bigger. */
export interface BodyMeasures {
  height: number;
  /** Height of the eyes above the soles. */
  eyes: number;
  /** Height of the neck joint above the soles, and how far it is ahead of them. */
  neck: { y: number; z: number };
}

/** Where a Titan is and how it holds itself right now. */
export interface BodyState {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  /** Direction the body faces: 0 is north, positive turns left. */
  readonly yaw: number;
  /** How many times bigger than the figure as made. */
  readonly size: number;
  /** How far it is bent down to reach, 0 to 1. */
  readonly bend: number;
  /** True once it has fallen over. */
  readonly lying: boolean;
}

/** Hips of a figure are this share of its height above the soles; the upper body bends about them. */
export const HIP_SHARE = 0.53;
/** How far the upper body turns forwards at the lowest point of a reach. */
const LEAN = REACH_PELVIS + REACH_CHEST;

/** A rounded rod in the figure's own measures: X to its left, Y up, Z forwards, metres at size 1. */
interface Rod {
  from: Vector3;
  to: Vector3;
  radius: number;
  /** Part of the upper body, which bends forwards with a reach. */
  upper: boolean;
}

export class TitanShape {
  readonly rods: readonly Rod[];
  /** The one rod of a Titan that lies on its front. */
  private readonly lyingRod: Rod;
  /** Height of the hips at size 1. */
  readonly hips: number;
  private readonly sink: number;
  private readonly lower = { origin: new Vector3(), direction: new Vector3() };
  private readonly upper = { origin: new Vector3(), direction: new Vector3() };
  private readonly point = new Vector3();
  private readonly nearest = new Vector3();
  private readonly normal = new Vector3();

  constructor(readonly measures: BodyMeasures) {
    const h = measures.height;
    const { y: neckY, z: neckZ } = measures.neck;
    const rod = (from: number[], to: number[], radius: number, upper: boolean): Rod => ({
      from: new Vector3(from[0] * h, from[1] * h, from[2] * h),
      to: new Vector3(to[0] * h, to[1] * h, to[2] * h),
      radius: radius * h,
      upper,
    });
    const neck = (up: number, ahead: number): number[] => [0, neckY / h + up, neckZ / h + ahead];
    const rods: Rod[] = [];
    for (const side of [1, -1]) {
      rods.push(
        rod([0.07 * side, HIP_SHARE, 0], [0.1 * side, 0.06, 0.01], 0.055, false),
        rod([0.045 * side, HIP_SHARE, -0.01], [0.05 * side, 0.8, -0.005], 0.08, true),
        rod([0.13 * side, 0.79, 0], [0.16 * side, 0.52, 0.02], 0.04, true),
      );
    }
    rods.push(rod(neck(-0.05, -0.005), neck(0.04, 0.01), 0.042, true), rod(neck(0.07, 0.025), neck(0.07, 0.025), 0.062, true));
    this.rods = rods;
    this.lyingRod = rod([0, 0.08, -0.25], [0, 0.1, 0.62], 0.11, false);
    this.hips = HIP_SHARE * h;
    this.sink = REACH_SINK * (measures.eyes / 1.63);
  }

  /** Where a point given in the Titan's own measures is in the world now. */
  toWorld(state: BodyState, own: Readonly<Vector3>, upper: boolean, out: Vector3): Vector3 {
    let { y, z } = own;
    if (upper && state.bend > 0) {
      const c = Math.cos(LEAN * state.bend);
      const s = Math.sin(LEAN * state.bend);
      const up = y - this.hips;
      y = this.hips - this.sink * state.bend + up * c - z * s;
      z = z * c + up * s;
    }
    const cos = Math.cos(state.yaw);
    const sin = Math.sin(state.yaw);
    const { x } = own;
    const { size } = state;
    return out.set(state.x + size * (-x * cos - z * sin), state.y + size * y, state.z + size * (x * sin - z * cos));
  }

  /** A point of the world in the Titan's own measures, as it stands or bends right now. */
  toOwn(state: BodyState, world: Readonly<Vector3>, upper: boolean, out: Vector3): Vector3 {
    const { size } = state;
    const dx = (world.x - state.x) / size;
    const dz = (world.z - state.z) / size;
    const cos = Math.cos(state.yaw);
    const sin = Math.sin(state.yaw);
    out.set(-dx * cos + dz * sin, (world.y - state.y) / size, -dx * sin - dz * cos);
    if (upper && state.bend > 0) {
      const c = Math.cos(LEAN * state.bend);
      const s = Math.sin(LEAN * state.bend);
      const up = out.y - (this.hips - this.sink * state.bend);
      const ahead = out.z;
      out.z = ahead * c - up * s;
      out.y = this.hips + up * c + ahead * s;
    }
    return out;
  }

  /** A direction in the Titan's own measures turned into the world. */
  directionToWorld(state: BodyState, own: Readonly<Vector3>, upper: boolean, out: Vector3): Vector3 {
    let { y, z } = own;
    if (upper && state.bend > 0) {
      const c = Math.cos(LEAN * state.bend);
      const s = Math.sin(LEAN * state.bend);
      [y, z] = [y * c - z * s, z * c + y * s];
    }
    const cos = Math.cos(state.yaw);
    const sin = Math.sin(state.yaw);
    const { x } = own;
    return out.set(-x * cos - z * sin, y, x * sin - z * cos);
  }

  private directionToOwn(state: BodyState, world: Readonly<Vector3>, upper: boolean, out: Vector3): Vector3 {
    const cos = Math.cos(state.yaw);
    const sin = Math.sin(state.yaw);
    out.set(-world.x * cos + world.z * sin, world.y, -world.x * sin - world.z * cos);
    if (upper && state.bend > 0) {
      const c = Math.cos(LEAN * state.bend);
      const s = Math.sin(LEAN * state.bend);
      const { y, z } = out;
      out.z = z * c - y * s;
      out.y = y * c + z * s;
    }
    return out;
  }

  /** Whether a point of the world belongs with the upper body, which bends, or with the legs. */
  isUpper(state: BodyState, world: Readonly<Vector3>): boolean {
    return !state.lying && this.toOwn(state, world, true, this.point).y > this.hips;
  }

  /**
   * Metres along a line to where it first meets the body, or Infinity if it misses.
   * @param direction length 1
   */
  meet(state: BodyState, origin: Readonly<Vector3>, direction: Readonly<Vector3>): number {
    const { lower, upper } = this;
    this.toOwn(state, origin, false, lower.origin);
    this.directionToOwn(state, direction, false, lower.direction);
    if (state.lying) return rayRod(lower.origin, lower.direction, this.lyingRod) * state.size;
    this.toOwn(state, origin, true, upper.origin);
    this.directionToOwn(state, direction, true, upper.direction);
    let nearest = Infinity;
    for (const rod of this.rods) {
      const ray = rod.upper ? upper : lower;
      nearest = Math.min(nearest, rayRod(ray.origin, ray.direction, rod));
    }
    return nearest * state.size;
  }

  /**
   * Finds where a ball overlaps the body.
   * @param push called for each rod that it overlaps, with the direction out of the rod
   *   (length 1, in the world) and how deep in it is, in metres. Out of a body that lies on
   *   the ground is always sideways, so that nobody is bounced up onto it.
   */
  overlap(state: BodyState, centre: Readonly<Vector3>, radius: number, push: (out: Vector3, depth: number) => void): void {
    const { point, nearest, normal } = this;
    for (const rod of state.lying ? [this.lyingRod] : this.rods) {
      this.toOwn(state, centre, rod.upper, point);
      closestOnRod(point, rod, nearest);
      const distance = point.distanceTo(nearest);
      const reach = rod.radius + radius / state.size;
      if (distance >= reach) continue;
      normal.subVectors(point, nearest);
      if (state.lying) normal.y = 0;
      const length = normal.length();
      if (length > 1e-6) normal.divideScalar(length);
      else normal.set(state.lying ? 1 : 0, 0, state.lying ? 0 : -1);
      push(this.directionToWorld(state, normal, rod.upper, normal), (reach - distance) * state.size);
    }
  }
}

/** The point of a rod's middle line nearest to a point. */
function closestOnRod(point: Readonly<Vector3>, rod: Rod, out: Vector3): Vector3 {
  out.subVectors(rod.to, rod.from);
  const length = out.lengthSq();
  const along = length > 1e-12 ? Math.min(1, Math.max(0, out.dot(SCRATCH.subVectors(point, rod.from)) / length)) : 0;
  return out.multiplyScalar(along).add(rod.from);
}

const SCRATCH = new Vector3();
const OFFSET = new Vector3();

/** Distance along a line (direction of length 1) to where it enters a rounded rod, or Infinity. */
function rayRod(origin: Readonly<Vector3>, direction: Readonly<Vector3>, rod: Rod): number {
  const { from, to, radius } = rod;
  let nearest = Infinity;
  // The round side, between the two ends.
  const axis = SCRATCH.subVectors(to, from);
  const offset = OFFSET.subVectors(origin, from);
  const axisLength = axis.dot(axis);
  if (axisLength > 1e-12) {
    const axisAlong = axis.dot(direction);
    const axisOffset = axis.dot(offset);
    const a = axisLength - axisAlong * axisAlong;
    const b = axisLength * direction.dot(offset) - axisOffset * axisAlong;
    const c = axisLength * offset.dot(offset) - axisOffset * axisOffset - radius * radius * axisLength;
    const room = b * b - a * c;
    if (a > 1e-12 && room >= 0) {
      const t = (-b - Math.sqrt(room)) / a;
      const along = axisOffset + t * axisAlong;
      if (t >= 0 && along > 0 && along < axisLength) nearest = t;
    }
  }
  // The two round ends.
  for (const end of [from, to]) {
    offset.subVectors(origin, end);
    const b = direction.dot(offset);
    const c = offset.dot(offset) - radius * radius;
    const room = b * b - c;
    if (room < 0) continue;
    const t = -b - Math.sqrt(room);
    if (t >= 0 && t < nearest) nearest = t;
  }
  return nearest;
}
