import { Vector3 } from 'three';
import { SETTING_RANGES, clamp } from '../core/Configuration';
import { REGION_SIZE } from '../world/WorldCoordinates';

/** The observer stays below the clouds and near the generated land. */
const CEILING = 2300;
const REACH = REGION_SIZE / 2 + 1400;
const GROUND_CLEARANCE = 1.2;
const SPRINT = 4;
const ZOOMED_FIELD_OF_VIEW = 14;

export interface FlyIntent {
  strafe: number;
  advance: number;
  rise: number;
  sprint: boolean;
}

/**
 * A weightless camera for inspecting the world. It runs on real time rather than
 * simulated time, so it keeps moving while the simulation is paused.
 */
export class ObserverController {
  readonly position = new Vector3();
  private readonly velocity = new Vector3();
  private readonly target = new Vector3();
  private zoom = 0;

  get speed(): number {
    return this.velocity.length();
  }

  teleport(position: Vector3): void {
    this.position.copy(position);
    this.velocity.set(0, 0, 0);
  }

  /** Each wheel step changes speed by a fixed proportion, so it suits both slow and fast flight. */
  static adjustSpeed(current: number, wheelSteps: number): number {
    const { min, max } = SETTING_RANGES.observerSpeed;
    return clamp(current * Math.pow(1.18, wheelSteps), min, max);
  }

  update(
    seconds: number,
    intent: FlyIntent,
    yaw: number,
    pitch: number,
    cruiseSpeed: number,
    groundHeight: (x: number, z: number) => number | null,
  ): void {
    const forwardX = -Math.sin(yaw) * Math.cos(pitch);
    const forwardY = Math.sin(pitch);
    const forwardZ = -Math.cos(yaw) * Math.cos(pitch);
    this.target.set(
      forwardX * intent.advance + Math.cos(yaw) * intent.strafe,
      forwardY * intent.advance + intent.rise,
      forwardZ * intent.advance - Math.sin(yaw) * intent.strafe,
    );
    if (this.target.lengthSq() > 1) this.target.normalize();
    this.target.multiplyScalar(cruiseSpeed * (intent.sprint ? SPRINT : 1));

    this.velocity.lerp(this.target, 1 - Math.exp(-6 * seconds));
    if (this.target.lengthSq() === 0 && this.velocity.lengthSq() < 1e-4) this.velocity.set(0, 0, 0);
    this.position.addScaledVector(this.velocity, seconds);

    this.position.x = clamp(this.position.x, -REACH, REACH);
    this.position.z = clamp(this.position.z, -REACH, REACH);
    const ground = groundHeight(this.position.x, this.position.z);
    const floor = ground === null ? -Infinity : ground + GROUND_CLEARANCE;
    this.position.y = Math.max(floor, Math.min(CEILING, this.position.y));
  }

  /** Field of view after zooming, easing in and out. */
  zoomedFieldOfView(seconds: number, zooming: boolean, normal: number): number {
    this.zoom += (Number(zooming) - this.zoom) * (1 - Math.exp(-9 * seconds));
    if (this.zoom < 0.001) this.zoom = 0;
    return normal + (ZOOMED_FIELD_OF_VIEW - normal) * this.zoom;
  }
}
