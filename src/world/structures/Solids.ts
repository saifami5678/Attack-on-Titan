import { Matrix4, Vector3 } from 'three';

/** Names shown when you inspect something that people built. */
export type BuiltThing =
  | 'house'
  | 'town hall'
  | 'great wall'
  | 'wall tower'
  | 'town gate'
  | 'wall staircase'
  | 'stone bridge'
  | 'street lamp'
  | 'well'
  | 'market stall'
  | 'street furniture'
  | 'furniture';

/**
 * A solid shape for the physics engine: the smallest bulging shape around some corners,
 * in world coordinates. Walkers, rays and later Titans all collide with these.
 */
export interface Solid {
  thing: BuiltThing;
  /** x, y, z per corner. */
  corners: Float32Array;
  /**
   * Only feet stand on it; bodies, cameras and rays pass through. Used for steps that are
   * drawn on top of a smooth ramp, so that a body glides up while each foot finds a step.
   */
  onlyForFeet?: boolean;
  /**
   * Number of the house whose ground floor this block fills, counting the town's houses and
   * then the country houses. Near the player it gives way to rooms (see HouseRooms).
   */
  house?: number;
}

export type Corner = readonly [number, number, number];

export function solidFrom(thing: BuiltThing, matrix: Matrix4, corners: readonly Corner[]): Solid {
  const out = new Float32Array(corners.length * 3);
  const point = new Vector3();
  corners.forEach(([x, y, z], i) => point.set(x, y, z).applyMatrix4(matrix).toArray(out, i * 3));
  return { thing, corners: out };
}

/** A block between two opposite corners. */
export function boxSolid(thing: BuiltThing, matrix: Matrix4, from: Corner, to: Corner): Solid {
  const corners: Corner[] = [];
  for (const x of [from[0], to[0]]) {
    for (const y of [from[1], to[1]]) for (const z of [from[2], to[2]]) corners.push([x, y, z]);
  }
  return solidFrom(thing, matrix, corners);
}

/** An upright round shape between two heights, which may taper. */
export function roundSolid(
  thing: BuiltThing,
  matrix: Matrix4,
  x: number,
  z: number,
  low: { y: number; radius: number },
  high: { y: number; radius: number },
  sides: number,
): Solid {
  const corners: Corner[] = [];
  for (const { y, radius } of [low, high]) {
    for (let side = 0; side < sides; side += 1) {
      const angle = (side / sides) * Math.PI * 2;
      corners.push([x + Math.sin(angle) * radius, y, z + Math.cos(angle) * radius]);
    }
  }
  return solidFrom(thing, matrix, corners);
}
