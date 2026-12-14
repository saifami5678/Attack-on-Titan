import { Vector3 } from 'three';

/** Size of the ball that stands for the camera, so that it never touches a wall. */
const CAMERA_RADIUS = 0.18;
/** Distance behind the head right after the view was in the head itself. */
const CLOSEST = 0.45;
const ABOVE_WATER = 0.22;

/** Distance that a ball can travel from a point before it touches something solid. */
export type FreeDistance = (from: Vector3, direction: Vector3, reach: number, radius: number) => number;

/**
 * A camera that follows over the right shoulder. It moves closer at once when something
 * comes between it and the body, and drifts back once the way is clear.
 */
export class FollowCamera {
  private distance = CLOSEST;
  private readonly right = new Vector3();
  private readonly back = new Vector3();
  private readonly centre = new Vector3();

  /** Starts again from close behind the head, for a smooth change from looking out of the eyes. */
  reset(): void {
    this.distance = CLOSEST;
  }

  /**
   * @param feet where the body stands
   * @param height how far above the feet the camera circles around
   * @param wanted distance behind the body when nothing is in the way
   */
  place(
    seconds: number,
    feet: Vector3,
    height: number,
    yaw: number,
    pitch: number,
    wanted: number,
    free: FreeDistance,
    waterLevel: (x: number, z: number) => number | null,
    out: Vector3,
  ): Vector3 {
    const { right, back, centre } = this;
    right.set(Math.cos(yaw), 0, -Math.sin(yaw));
    centre.set(feet.x, feet.y + height, feet.z);
    // First sideways, then backwards: each part must be clear for the camera to fit.
    const aside = Math.min(0.42, 0.14 * wanted);
    centre.addScaledVector(right, free(centre, right, aside, CAMERA_RADIUS));
    back.set(Math.sin(yaw) * Math.cos(pitch), -Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch));
    const clear = Math.max(CLOSEST * 0.6, free(centre, back, wanted, CAMERA_RADIUS));
    const rate = clear < this.distance ? 30 : 4;
    this.distance += (clear - this.distance) * (1 - Math.exp(-rate * seconds));
    // Never further than the obstacle itself, not even for a moment.
    this.distance = Math.min(this.distance, clear + 0.1);
    out.copy(centre).addScaledVector(back, this.distance);
    const level = waterLevel(out.x, out.z);
    if (level !== null) out.y = Math.max(out.y, level + ABOVE_WATER);
    return out;
  }
}
