import { PerspectiveCamera, Vector3 } from 'three';

const FAR_LIMIT = 45_000;
/** Just under straight up or down, so the view can never flip over. */
export const PITCH_LIMIT = Math.PI / 2 - 0.02;

/** The eye of the viewer: a position, the direction it faces and how wide it sees. */
export class CameraRig {
  readonly camera = new PerspectiveCamera(70, 1, 0.12, FAR_LIMIT);
  readonly forward = new Vector3(0, 0, -1);
  /** Radians. 0 looks north; positive turns left. */
  yaw = 0;
  /** Radians. Positive looks up. */
  pitch = 0;

  constructor() {
    this.camera.rotation.order = 'YXZ';
  }

  /** Compass heading in degrees: 0 north, 90 east. */
  get headingDegrees(): number {
    return (((-this.yaw * 180) / Math.PI) % 360 + 360) % 360;
  }

  turn(yawChange: number, pitchChange: number): void {
    this.yaw = (this.yaw + yawChange) % (Math.PI * 2);
    this.pitch = Math.min(PITCH_LIMIT, Math.max(-PITCH_LIMIT, this.pitch + pitchChange));
  }

  setFieldOfView(degrees: number): void {
    if (Math.abs(this.camera.fov - degrees) < 0.01) return;
    this.camera.fov = degrees;
    this.camera.updateProjectionMatrix();
  }

  setAspect(aspect: number): void {
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
  }

  /**
   * Raising the closest visible distance when nothing is close greatly improves
   * depth accuracy far away, which prevents distant surfaces from flickering.
   */
  setClearance(metresToNearestSurface: number): void {
    const near = Math.min(4, Math.max(0.12, metresToNearestSurface * 0.06));
    if (Math.abs(this.camera.near - near) / near < 0.15) return;
    this.camera.near = near;
    this.camera.updateProjectionMatrix();
  }

  apply(position: Vector3, roll = 0): void {
    this.camera.position.copy(position);
    this.camera.rotation.set(this.pitch, this.yaw, roll);
    this.camera.updateMatrixWorld();
    this.camera.getWorldDirection(this.forward);
  }
}
