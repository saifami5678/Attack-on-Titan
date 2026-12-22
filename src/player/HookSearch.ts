import { Vector3 } from 'three';
import type RAPIER from '@dimforge/rapier3d-compat';
import type { PhysicsManager, RayHit } from '../physics/PhysicsManager';
import type { Carrier, HookSearch, HookTarget } from './GrappleGear';

/**
 * A hook that bites a wall's face looks down for the top of that wall from these heights above
 * the bite, the higher one when the lower is still inside the wall or meets no level top...
 */
const LEDGE_PROBES = [2.5, 4.5];
/**
 * ...this far behind the face: past the parapets along the great wall's edges, and then a
 * little further. The physics engine now and then reports a slope where a long wall's top
 * is level, so one look is not trusted on its own.
 */
const LEDGE_INSIDE = [0.8, 1.3];
/** What juts out is looked for from this far in front of the bite... */
const FRONT_FROM = 4;
/** ...from this far below the bite up to the top, at these steps, and counted up to this far. */
const FRONT_BELOW = 2;
const FRONT_STEP = 0.6;
const FRONT_MOST = 3;
const DOWN = new Vector3(0, -1, 0);

/** Finds something along a line that is not part of the physics world. */
type RayTest = (origin: Vector3, direction: Vector3, reach: number) => { distance: number } | null;
/** Finds something that moves along a line, such as a Titan. */
type CarrierTest = (origin: Vector3, direction: Vector3, reach: number) => { distance: number; carrier: Carrier } | null;

export interface HookSurroundings {
  physics: PhysicsManager;
  /** The wearer's own body, which the hooks leave from. */
  body?: RAPIER.Collider;
  /** Trees far from the player are not solid, so they are looked up separately. */
  treeOnRay?: RayTest;
  /** Titans, which a hook bites and which take it along as they move. */
  carrierOnRay?: CarrierTest;
}

/**
 * What the hooks of the grapple gear meet. They pass people by, and hold on solid things,
 * trees and Titans.
 * @param surroundings what is there now, or null before the world exists
 */
export function createHookSearch(surroundings: () => HookSurroundings | null): HookSearch {
  return (origin, direction, reach): HookTarget | null => {
    const here = surroundings();
    if (!here) return null;
    const { physics, body } = here;
    const hit = physics.castRay(origin, direction, reach, body, (thing) => thing !== 'person');
    const solid = hit?.distance ?? reach;
    const tree = here.treeOnRay?.(origin, direction, solid) ?? null;
    const moving = here.carrierOnRay?.(origin, direction, tree?.distance ?? solid) ?? null;
    if (moving) return { distance: moving.distance, grips: true, ledge: null, front: 0, inwards: null, carrier: moving.carrier };
    if (tree) return { distance: tree.distance, grips: true, ledge: null, front: 0, inwards: null };
    if (!hit) return null;
    const ledge = ledgeBy(hit, physics, body);
    const inwards = intoTheFace(hit);
    const front = ledge === null ? 0 : frontBy(hit, ledge, inwards ?? direction, physics, body);
    return { distance: hit.distance, grips: true, ledge, front, inwards };
  };
}

/** The level direction straight into a face that a hook bit; null on a top or an overhang. */
function intoTheFace(hit: RayHit): Vector3 | null {
  const across = Math.hypot(hit.normal.x, hit.normal.z);
  if (hit.normal.y > 0.6 || hit.normal.y < -0.3 || across < 1e-3) return null;
  return new Vector3(-hit.normal.x / across, 0, -hit.normal.z / across);
}

const notPeople = (thing: string): boolean => thing !== 'person';

/**
 * The top that a hook's wearer can climb onto: the surface itself if it faces up, or the top
 * of a wall a little above where the hook bit into its face.
 */
function ledgeBy(hit: RayHit, physics: PhysicsManager, body?: RAPIER.Collider): number | null {
  if (hit.normal.y > 0.6) return hit.point.y;
  const across = Math.hypot(hit.normal.x, hit.normal.z);
  if (hit.normal.y < -0.3 || across < 1e-3) return null;
  const probe = new Vector3();
  for (const inside of LEDGE_INSIDE) {
    for (const height of LEDGE_PROBES) {
      probe.set(
        hit.point.x - (hit.normal.x / across) * inside,
        hit.point.y + height,
        hit.point.z - (hit.normal.z / across) * inside,
      );
      const top = physics.castRay(probe, DOWN, height + 0.3, body, notPeople);
      // Nothing behind the face here: a thin wall, so look further in.
      if (!top) break;
      if (top.normal.y > 0.6 && top.distance > 0.01) return top.point.y;
      // A ray that starts inside the wall finds it at once, and a slope is no top to stand
      // on: both are looked at once more from higher up.
    }
  }
  return null;
}

/**
 * How far the thing that a hook bit juts out towards the wearer, measured straight out from
 * the bite (along `direction`, level), anywhere from a little below the bite up to the top:
 * 0 on a plain wall, about half a metre under a parapet on brackets, and the distance to the
 * edge for a hook on a roof or the walkway itself.
 */
function frontBy(hit: RayHit, ledge: number, direction: Vector3, physics: PhysicsManager, body?: RAPIER.Collider): number {
  const level = Math.hypot(direction.x, direction.z);
  if (level < 0.05) return 0;
  const along = new Vector3(direction.x / level, 0, direction.z / level);
  const origin = new Vector3();
  let front = 0;
  const lowest = Math.min(hit.point.y, ledge) - FRONT_BELOW;
  for (let y = ledge - 0.1; y >= lowest; y -= FRONT_STEP) {
    origin.set(hit.point.x - along.x * FRONT_FROM, y, hit.point.z - along.z * FRONT_FROM);
    const met = physics.castRay(origin, along, FRONT_FROM + 0.5, body, notPeople);
    // Only faces turned towards the wearer count, not the ground or something already inside.
    if (!met || met.distance <= 0.01 || met.normal.dot(along) > -0.3) continue;
    front = Math.max(front, FRONT_FROM - met.distance);
  }
  return Math.min(front, FRONT_MOST);
}
