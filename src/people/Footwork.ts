import { Vector3 } from 'three';
import { AHEAD, DEGREES, STANDING_SPEED, stanceAngle, swingAngle, swingLift, swingTravel, type Gait } from './Gait';
import type { HumanSkeleton } from './HumanSkeleton';

export interface GroundSpot {
  height: number;
  /** Direction the ground faces. */
  normal: Vector3;
}

/** Finds the ground at x, z close to a given height, or null where there is none. */
export type GroundProbe = (x: number, z: number, near: number) => GroundSpot | null;

/** One foot, in world coordinates. */
export interface Foot {
  planted: boolean;
  /** Where the foot stands, or will stand next: the point on the ground below the ankle. */
  readonly spot: Vector3;
  readonly normal: Vector3;
  yaw: number;
  /** Where the ankle is now. */
  readonly ankle: Vector3;
  /** Angle of the sole; toes up is positive. */
  pitch: number;
  toeBend: number;
  /** How much of the current swing is done, 0 to 1. */
  progress: number;
  readonly liftedFrom: Vector3;
  liftedPitch: number;
  liftedYaw: number;
}

export interface Walker {
  /** Where the body stands, in world coordinates. */
  position: Vector3;
  velocity: Vector3;
  /** Direction the body faces: 0 is north, positive turns left. */
  yaw: number;
}

const HEEL_DISTANCE = 0.065;
/** Seconds for a small step that only corrects the stance. */
const SHUFFLE_SECONDS = 0.34;
/** A standing body corrects its feet once they are this far from where they belong. */
const SHUFFLE_DISTANCE = 0.12;
const SHUFFLE_ANGLE = 28 * DEGREES;
const TOES_OUT = 6 * DEGREES;
/** Distance of each ankle from the middle while standing. */
const STANDING_WIDTH = 0.105;
/** A planted foot turns on its ball rather than let the leg twist further than this. */
const LEG_TWIST = 38 * DEGREES;

const turned = (angle: number): number => Math.atan2(Math.sin(angle), Math.cos(angle));

/**
 * Decides where each foot steps. A planted foot stays exactly where it is while the body
 * moves over it, and a swinging foot aims for the spot where the body will be next.
 * That is why feet never slide, whichever way somebody walks, turns or stops.
 */
export class Footwork {
  readonly feet: readonly [Foot, Foot];
  /** Position within a stride, 0 to 1. The left foot touches down at 0, the right one at 0.5. */
  phase = 0;
  moving = false;
  private readonly ankleHeight: number;
  private readonly ballDistance: number;
  private sinceShuffle = 0;

  /** @param onStep called whenever a foot touches down */
  constructor(
    skeleton: HumanSkeleton,
    private readonly onStep: (spot: Vector3, side: number) => void = () => {},
  ) {
    this.ankleHeight = skeleton.legs[0].ankleHeight;
    this.ballDistance = skeleton.legs[0].ballDistance;
    const create = (): Foot => ({
      planted: true,
      spot: new Vector3(),
      normal: new Vector3(0, 1, 0),
      yaw: 0,
      ankle: new Vector3(),
      pitch: 0,
      toeBend: 0,
      progress: 0,
      liftedFrom: new Vector3(),
      liftedPitch: 0,
      liftedYaw: 0,
    });
    this.feet = [create(), create()];
  }

  /** Puts both feet under the body at once, for instance after being moved somewhere else. */
  reset(walker: Walker, probe: GroundProbe): void {
    this.moving = false;
    this.phase = 0;
    this.feet.forEach((foot, side) => {
      this.chooseSpot(foot, side, walker, null, 0, probe);
      foot.planted = true;
      foot.pitch = 0;
      foot.toeBend = 0;
      this.standOn(foot);
    });
  }

  /** Continues on foot after a jump: the feet land where they are. */
  land(walker: Walker, ankles: readonly Vector3[], probe: GroundProbe): void {
    this.moving = false;
    this.feet.forEach((foot, side) => {
      const ankle = ankles[side];
      const ground = probe(ankle.x, ankle.z, walker.position.y);
      foot.spot.set(ankle.x, ground?.height ?? walker.position.y, ankle.z);
      foot.normal.copy(ground?.normal ?? new Vector3(0, 1, 0));
      foot.yaw = walker.yaw;
      foot.planted = true;
      foot.pitch = 0;
      foot.toeBend = 0;
      this.standOn(foot);
    });
  }

  update(seconds: number, walker: Walker, gait: Gait, probe: GroundProbe): void {
    const moving = gait.speed > STANDING_SPEED;
    if (moving && !this.moving) this.startWalking(walker, gait);
    this.moving = moving;
    this.sinceShuffle += seconds;
    if (moving) this.phase = (this.phase + seconds / gait.period) % 1;

    this.feet.forEach((foot, side) => {
      if (moving) this.stride(foot, side, walker, gait, probe);
      else this.stand(foot, side, seconds, walker, gait, probe);
    });
  }

  /** The foot that trails behind takes the first step. */
  private startWalking({ velocity }: Walker, { contact }: Gait): void {
    const [left, right] = this.feet;
    const behind = (foot: Foot): number => -(foot.spot.x * velocity.x + foot.spot.z * velocity.z);
    const first = !left.planted ? 0 : !right.planted ? 1 : behind(left) >= behind(right) ? 0 : 1;
    const progress = this.feet[first].planted ? 0 : this.feet[first].progress;
    this.phase = (contact + (1 - contact) * progress + (first === 0 ? 0 : 0.5) + 1) % 1;
  }

  private stride(foot: Foot, side: number, walker: Walker, gait: Gait, probe: GroundProbe): void {
    const own = (this.phase + side * 0.5) % 1;
    const { velocity, yaw } = walker;
    const ahead = (-velocity.x * Math.sin(yaw) - velocity.z * Math.cos(yaw)) / gait.speed;
    // Walking backwards, people touch down with the toes and roll less.
    const rolling = ahead > 0 ? 1 : 1 + ahead * 0.65;
    if (own < gait.contact) {
      if (!foot.planted) this.touchDown(foot, side);
      const angle = stanceAngle(gait, own / gait.contact);
      foot.pitch = angle > 0 ? angle * Math.max(0, ahead) : angle * rolling;
      foot.toeBend = Math.min(52 * DEGREES, Math.max(0, -foot.pitch) * 0.9);
      const twist = turned(yaw - foot.yaw);
      if (Math.abs(twist) > LEG_TWIST) foot.yaw += twist - Math.sign(twist) * LEG_TWIST;
      this.standOn(foot);
      return;
    }
    if (foot.planted) this.lift(foot);
    foot.progress = (own - gait.contact) / (1 - gait.contact);
    const remaining = (1 - foot.progress) * (1 - gait.contact) * gait.period;
    this.chooseSpot(foot, side, walker, gait, remaining, probe);
    const landing = stanceAngle(gait, 0) * Math.max(0, ahead);
    this.swing(foot, gait, landing, rolling);
  }

  private stand(foot: Foot, side: number, seconds: number, walker: Walker, gait: Gait, probe: GroundProbe): void {
    if (foot.planted) {
      foot.pitch *= Math.exp(-12 * seconds);
      foot.toeBend *= Math.exp(-12 * seconds);
      this.standOn(foot);
      // One foot at a time, and only when it is really out of place.
      if (!this.feet[1 - side].planted || this.sinceShuffle < 0.12) return;
      const [own, other] = side === 0 ? [this.misplaced(0, walker), this.misplaced(1, walker)] : [this.misplaced(1, walker), this.misplaced(0, walker)];
      if (own > 1 && own >= other) this.lift(foot);
      return;
    }
    foot.progress += seconds / SHUFFLE_SECONDS;
    this.chooseSpot(foot, side, walker, null, 0, probe);
    if (foot.progress >= 1) {
      this.touchDown(foot, side);
      foot.pitch = 0;
      this.standOn(foot);
      this.sinceShuffle = 0;
      return;
    }
    this.swing(foot, gait, 0, 0.35);
  }

  /** How badly a standing foot is out of place. Above 1 it deserves a step. */
  private misplaced(side: number, { position, yaw }: Walker): number {
    const { spot, yaw: direction } = this.feet[side];
    const outward = side === 0 ? 1 : -1;
    const x = position.x - Math.cos(yaw) * outward * STANDING_WIDTH;
    const z = position.z + Math.sin(yaw) * outward * STANDING_WIDTH;
    const away = Math.hypot(spot.x - x, spot.z - z) / SHUFFLE_DISTANCE;
    return Math.max(away, Math.abs(turned(yaw + outward * TOES_OUT * 1.6 - direction)) / SHUFFLE_ANGLE);
  }

  private lift(foot: Foot): void {
    foot.planted = false;
    foot.progress = 0;
    foot.liftedFrom.copy(foot.ankle);
    foot.liftedPitch = foot.pitch;
    foot.liftedYaw = foot.yaw;
  }

  private touchDown(foot: Foot, side: number): void {
    foot.planted = true;
    foot.progress = 0;
    this.onStep(foot.spot, side);
  }

  /** Works out where the foot should stand next. */
  private chooseSpot(
    foot: Foot,
    side: number,
    { position, velocity, yaw }: Walker,
    gait: Gait | null,
    remaining: number,
    probe: GroundProbe,
  ): void {
    const outward = side === 0 ? 1 : -1;
    // The faster people go, the closer their steps are to a single line.
    const width = gait ? 0.052 - 0.02 * gait.run : STANDING_WIDTH;
    const reach = gait ? (gait.stride * gait.contact * AHEAD) / gait.speed : 0;
    const x = position.x - Math.cos(yaw) * outward * width + velocity.x * (remaining + reach);
    const z = position.z + Math.sin(yaw) * outward * width + velocity.z * (remaining + reach);
    const ground = probe(x, z, position.y);
    // Past the edge of a wall there is nothing to step on, so aim level with the body.
    const reachable = ground !== null && Math.abs(ground.height - position.y) < 0.75;
    foot.spot.set(x, reachable ? ground.height : position.y, z);
    foot.normal.copy(reachable ? ground.normal : new Vector3(0, 1, 0));
    foot.yaw = yaw + outward * (gait ? TOES_OUT * (1 - gait.run * 0.6) : TOES_OUT * 1.6);
  }

  /** Places the ankle of a standing foot, which rolls over its heel and then over its ball. */
  private standOn(foot: Foot): void {
    this.ankleAt(foot, foot.pitch, foot.ankle);
  }

  private ankleAt(foot: Foot, pitch: number, out: Vector3): Vector3 {
    const { ankleHeight, ballDistance } = this;
    const sin = Math.sin(pitch);
    const cos = Math.cos(pitch);
    const pivot = pitch >= 0 ? -HEEL_DISTANCE : ballDistance;
    const ahead = pivot - pivot * cos - ankleHeight * sin;
    const up = ankleHeight * cos - pivot * sin;
    return out.set(
      foot.spot.x - Math.sin(foot.yaw) * ahead + foot.normal.x * up,
      foot.spot.y + foot.normal.y * up,
      foot.spot.z - Math.cos(foot.yaw) * ahead + foot.normal.z * up,
    );
  }

  private swing(foot: Foot, gait: Gait, landingPitch: number, rolling: number): void {
    const { progress } = foot;
    const travel = swingTravel(gait, progress);
    const target = this.ankleAt(foot, landingPitch, new Vector3());
    foot.ankle.lerpVectors(foot.liftedFrom, target, travel);
    // Rising ground is climbed early in the swing, so that toes do not catch on it.
    const climb = Math.max(0, target.y - foot.liftedFrom.y) * (Math.sin(Math.PI * Math.min(1, progress * 1.2)) * 0.45);
    foot.ankle.y += swingLift(gait, progress) + climb;
    // The usual roll of the foot, adjusted to how this step really began and will end.
    const usual = swingAngle(gait, progress) * rolling;
    const begin = foot.liftedPitch - swingAngle(gait, 0) * rolling;
    const end = landingPitch - swingAngle(gait, 1) * rolling;
    foot.pitch = usual + begin * Math.max(0, 1 - progress * 2.5) + end * Math.max(0, progress * 2.5 - 1.5);
    foot.toeBend *= 0.8;
  }
}

/** Direction of a swinging or standing foot right now. */
export function footDirection(foot: Foot): number {
  if (foot.planted) return foot.yaw;
  return foot.liftedYaw + turned(foot.yaw - foot.liftedYaw) * foot.progress;
}

export { turned };
