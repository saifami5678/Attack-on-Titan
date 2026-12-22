/**
 * Choosing what to draw is skipped while the camera has moved less than `MOVE_LIMIT` metres
 * and turned less than `TURN_LIMIT` allows (a dot product of two rotations, about 2.3°). So
 * that nothing is missing at the edge of the picture meanwhile, whatever is tested against
 * the picture gets `viewRoom(distance)` metres of room.
 */
export const MOVE_LIMIT = 0.8;
export const TURN_LIMIT = 0.9998;
const TURN_SINE = Math.sin(2 * Math.acos(TURN_LIMIT));

/** Metres to add to the size of a thing this far away before testing it against the picture. */
export function viewRoom(distance: number): number {
  return MOVE_LIMIT + distance * TURN_SINE;
}
