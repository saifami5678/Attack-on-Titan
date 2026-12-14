import { Vector3 } from 'three';
import { sampleHeight } from './TerrainGenerator';
import type { LandscapePlan } from './landscape/Landscape';

export interface StartingPlace {
  /** On the ground. */
  position: Vector3;
  yaw: number;
}

/** Metres beyond the far end of the bridge. */
const BEYOND_BRIDGE = 46;

/**
 * On the valley road just outside the town, with the bridge ahead and the gate in the
 * great wall behind it, so the first view shows what this world is about.
 */
export function chooseStartingPlace(heights: Float32Array, plan: LandscapePlan): StartingPlace {
  const { bridge } = plan;
  const along = bridge.halfLength + BEYOND_BRIDGE;
  const target = { x: bridge.x + bridge.directionX * along, z: bridge.z + bridge.directionZ * along };
  // The road bends soon after the bridge, so stand on whichever part is nearest.
  const road = plan.roads.flatMap(({ points }) => points);
  const spot = road.reduce((best, point) =>
    Math.hypot(point.x - target.x, point.z - target.z) < Math.hypot(best.x - target.x, best.z - target.z)
      ? point
      : best,
  );
  const toward = { x: bridge.x - spot.x, z: bridge.z - spot.z };
  return {
    position: new Vector3(spot.x, sampleHeight(heights, spot.x, spot.z) ?? spot.height, spot.z),
    // The camera looks along -Z when the yaw is zero.
    yaw: Math.atan2(-toward.x, -toward.z),
  };
}
