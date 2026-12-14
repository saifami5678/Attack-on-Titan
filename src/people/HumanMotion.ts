import { Vector3 } from 'three';
import { Footwork, footDirection, turned, type GroundProbe, type Walker } from './Footwork';
import { DEGREES, gaitAt, smoothstep, type Gait } from './Gait';
import { HumanPose, setArm } from './HumanPose';
import type { HumanSkeleton } from './HumanSkeleton';
import { PoseSolver } from './PoseSolver';
import { setSwimmingPose, strokeRate } from './Swimming';

export type Medium = 'ground' | 'air' | 'water';

/** What a person is doing, as decided by the player's controls or later by an NPC's mind. */
export interface MotionInput {
  /** Position of the feet in the world. */
  position: Vector3;
  velocity: Vector3;
  medium: Medium;
  /** Direction the body wants to face. */
  facing: number;
  /** Where the eyes look. */
  lookYaw: number;
  lookPitch: number;
  /** Metres of water around the legs. */
  waterDepth: number;
}

/** Further than this, a head cannot turn away from its shoulders. */
const HEAD_TURN = 78 * DEGREES;
/** A standing body turns along once the head has turned this far. */
const BODY_FOLLOWS = 52 * DEGREES;
const GRAVITY = 9.81;

const ease = (rate: number, seconds: number): number => 1 - Math.exp(-rate * seconds);

/**
 * Moves one human body. It follows measurements of real walking and running: hips that
 * rise, sway and turn with each step, a chest and arms that turn against them, and feet
 * that roll from heel to toe and stay where they are planted.
 */
export class HumanMotion {
  /** Direction the body faces: 0 is north, positive turns left. */
  yaw = 0;
  readonly footwork: Footwork;
  private readonly solver: PoseSolver;
  private readonly pose = new HumanPose();
  private readonly airborne = new HumanPose();
  private readonly swimming = new HumanPose();
  private readonly previousVelocity = new Vector3();
  /** Smoothed acceleration, in the body's own directions. */
  private readonly push = new Vector3();
  private medium: Medium = 'ground';
  private inAir = 0;
  private inWater = 0;
  private airSeconds = 0;
  private fallSpeed = 0;
  /** How far the knees give way after landing, and how fast that changes. */
  private crouch = 0;
  private crouchSpeed = 0;
  private breath = 0;
  private breathRate = 0.24;
  private idle = 0;
  private stroke = 0;
  private hipHeight: number;
  private turningBody = false;

  constructor(
    readonly skeleton: HumanSkeleton,
    onStep?: (spot: Vector3, side: number) => void,
  ) {
    this.solver = new PoseSolver(skeleton);
    this.footwork = new Footwork(skeleton, onStep);
    this.hipHeight = this.standingHips;
  }

  private get standingHips(): number {
    return this.skeleton.legs[0].ankleHeight + this.skeleton.legLength * 0.992;
  }

  /** Forgets all movement, for instance after being moved somewhere else. */
  reset(input: MotionInput, probe: GroundProbe): void {
    this.yaw = input.facing;
    this.medium = input.medium;
    this.inAir = input.medium === 'air' ? 1 : 0;
    this.inWater = input.medium === 'water' ? 1 : 0;
    this.previousVelocity.copy(input.velocity);
    this.push.set(0, 0, 0);
    this.crouch = 0;
    this.crouchSpeed = 0;
    this.hipHeight = this.standingHips;
    this.footwork.reset(this.walker(input), probe);
  }

  private walker({ position, velocity }: MotionInput): Walker {
    return { position, velocity: new Vector3(velocity.x, 0, velocity.z), yaw: this.yaw };
  }

  /** World position of a point given in the body's own directions. */
  toWorld(point: Vector3, position: Vector3, out: Vector3): Vector3 {
    const sin = Math.sin(this.yaw);
    const cos = Math.cos(this.yaw);
    return out.set(
      position.x - cos * point.x - sin * point.z,
      position.y + point.y,
      position.z + sin * point.x - cos * point.z,
    );
  }

  private toBody(point: Vector3, position: Vector3, out: Vector3): Vector3 {
    const sin = Math.sin(this.yaw);
    const cos = Math.cos(this.yaw);
    const x = point.x - position.x;
    const z = point.z - position.z;
    return out.set(-cos * x + sin * z, point.y - position.y, -sin * x - cos * z);
  }

  update(seconds: number, input: MotionInput, probe: GroundProbe): void {
    if (seconds <= 0) return;
    const speed = Math.hypot(input.velocity.x, input.velocity.z);
    this.turnBody(seconds, input, speed);
    this.feelPush(seconds, input);

    const gait = gaitAt(input.medium === 'ground' ? speed : 0, this.skeleton.legLength);
    this.changeMedium(input, probe);
    if (input.medium === 'ground') this.footwork.update(seconds, this.walker(input), gait, probe);
    this.advance(seconds, input, speed, gait);

    this.setGroundPose(seconds, input, gait);
    if (this.inAir > 0.002) {
      this.setAirPose(input);
      this.pose.blend(this.airborne, this.inAir);
    }
    if (this.inWater > 0.002) {
      const look = this.lookFrom(input);
      setSwimmingPose(this.swimming, this.skeleton, speed, this.stroke, look.yaw, look.pitch);
      this.pose.blend(this.swimming, smoothstep(0, 1, this.inWater));
    }
    this.solver.solve(this.pose);
  }

  private turnBody(seconds: number, input: MotionInput, speed: number): void {
    const difference = turned(input.facing - this.yaw);
    // A standing person first turns only the head, and the body once that gets uncomfortable.
    if (speed > 0.3 || input.medium !== 'ground') this.turningBody = true;
    else if (Math.abs(difference) > BODY_FOLLOWS) this.turningBody = true;
    else if (Math.abs(difference) < 4 * DEGREES) this.turningBody = false;
    if (!this.turningBody) return;
    const rate = speed > 0.3 ? 9 : 4.5;
    this.yaw = turned(this.yaw + difference * ease(rate, seconds));
  }

  /** People lean into a change of speed, or they would fall over. */
  private feelPush(seconds: number, { velocity }: MotionInput): void {
    const change = velocity.clone().sub(this.previousVelocity).divideScalar(Math.max(seconds, 1 / 240));
    this.previousVelocity.copy(velocity);
    const sin = Math.sin(this.yaw);
    const cos = Math.cos(this.yaw);
    const ahead = Math.max(-5, Math.min(5, -sin * change.x - cos * change.z));
    const aside = Math.max(-5, Math.min(5, -cos * change.x + sin * change.z));
    const share = ease(5, seconds);
    this.push.x += (aside - this.push.x) * share;
    this.push.z += (ahead - this.push.z) * share;
  }

  private changeMedium(input: MotionInput, probe: GroundProbe): void {
    if (input.medium !== this.medium) {
      if (input.medium === 'ground') {
        const ankles = this.skeleton.legs.map((_, i) => {
          const name = i === 0 ? 'left_foot' : 'right_foot';
          return this.toWorld(this.skeleton.places[this.skeleton.number(name)], input.position, new Vector3());
        });
        this.footwork.land(this.walker(input), ankles, probe);
        if (this.medium === 'air') this.crouchSpeed = Math.min(3.2, this.fallSpeed * 0.34);
      }
      if (input.medium === 'air') this.airSeconds = 0;
      this.medium = input.medium;
    }
    this.fallSpeed = Math.max(0, -input.velocity.y);
  }

  private advance(seconds: number, { medium }: MotionInput, speed: number, gait: Gait): void {
    const approach = (value: number, wanted: boolean, rise: number, fall: number): number =>
      value + (Number(wanted) - value) * ease(wanted ? rise : fall, seconds);
    this.inAir = approach(this.inAir, medium === 'air', 9, 16);
    this.inWater = approach(this.inWater, medium === 'water', 4.5, 5);
    if (medium === 'air') this.airSeconds += seconds;
    if (medium === 'water') this.stroke = (this.stroke + seconds * strokeRate(speed)) % 1;

    // The knees act like a damped spring when the body lands.
    this.crouchSpeed += (-95 * this.crouch - 15 * this.crouchSpeed) * seconds;
    this.crouch = Math.min(0.42, this.crouch + this.crouchSpeed * seconds);

    // Breathing speeds up while running and calms down slowly afterwards.
    const wanted = 0.24 + 0.36 * gait.run + (medium === 'water' ? 0.15 : 0);
    this.breathRate += (wanted - this.breathRate) * ease(wanted > this.breathRate ? 0.2 : 0.06, seconds);
    this.breath = (this.breath + seconds * this.breathRate) % 1;
    this.idle += seconds;
  }

  /** Direction of the eyes as seen from the body. Looking behind, people face forwards instead. */
  private lookFrom({ lookYaw, lookPitch }: MotionInput): { yaw: number; pitch: number } {
    const yaw = turned(lookYaw - this.yaw);
    const behind = smoothstep(125 * DEGREES, 165 * DEGREES, Math.abs(yaw));
    return {
      yaw: Math.max(-HEAD_TURN, Math.min(HEAD_TURN, yaw)) * (1 - behind),
      pitch: Math.max(-55 * DEGREES, Math.min(50 * DEGREES, lookPitch)) * (1 - behind),
    };
  }

  private setGroundPose(seconds: number, input: MotionInput, gait: Gait): void {
    const { pose, footwork } = this;
    const { run, speed } = gait;
    const step = footwork.phase * Math.PI * 2;
    // All swinging movements fade in with the first step and out with the last.
    const pace = smoothstep(0.15, 1.1, speed);
    const look = this.lookFrom(input);
    const breathing = Math.sin(this.breath * Math.PI * 2);
    const effort = 1 + run * 0.8;
    const shift = Math.sin(this.idle * 0.42) * Math.sin(this.idle * 0.171 + 1);
    const still = 1 - pace;

    // ---- Hips ----------------------------------------------------------------
    const sway = Math.sin(step - 0.38) * (0.02 - 0.009 * run) * pace;
    const lean = Math.atan(this.push.z / GRAVITY) * 0.55;
    const bank = Math.max(-0.2, Math.min(0.2, Math.atan(this.push.x / GRAVITY) * 0.7));
    pose.pelvis.yaw = -Math.cos(step) * (4.5 + 3.5 * run) * DEGREES * pace;
    pose.pelvis.roll = Math.sin(step - 0.38) * (3.6 + 1.2 * run) * DEGREES * pace + shift * 1.6 * DEGREES * still + bank * 0.5;
    pose.pelvis.pitch = (2 + 5.5 * run) * DEGREES * pace + lean * 0.6 + this.crouch * 0.5;

    const wading = smoothstep(0.35, 1, input.waterDepth);
    this.placeFeet(input);
    this.placeHips(seconds, gait, step, pace, sway + shift * 0.022 * still);

    // ---- Chest and head --------------------------------------------------------
    pose.chest.yaw = Math.cos(step) * (4.5 + 6.5 * run) * DEGREES * pace + look.yaw * (0.28 * still + 0.1);
    pose.chest.roll = Math.sin(step - 0.38) * -(1.4 + 1.4 * run) * DEGREES * pace - shift * 1.3 * DEGREES * still + bank;
    pose.chest.pitch =
      (1.5 + breathing * 0.45 * effort + run * 7.5 + wading * 4) * DEGREES +
      lean * 1.2 +
      this.crouch * 1.15 -
      look.pitch * 0.14 * still;
    pose.head.yaw = look.yaw;
    pose.head.pitch = look.pitch;
    pose.head.roll = pose.chest.roll * 0.25;

    // ---- Arms ------------------------------------------------------------------
    pose.arms.forEach((arm, i) => {
      const side = i === 0 ? 1 : -1;
      // Each arm swings forwards together with the opposite leg.
      const swing = -Math.cos(step + i * Math.PI);
      const late = -Math.cos(step + i * Math.PI - 0.5);
      const walkSwing = (-3 + swing * Math.min(24, 6 + speed * 10.5)) * pace + 1.5;
      const runSwing = -14 + swing * Math.min(44, 22 + speed * 4);
      const walkElbow = 13 + (8 + late * 8) * pace;
      const runElbow = 92 + late * 16;
      const mix = (walk: number, running: number): number => (walk + (running - walk) * run) * DEGREES;
      setArm(
        arm,
        side,
        mix(walkSwing, runSwing) + wading * 14 * DEGREES + lean * 0.4,
        mix(8 + breathing * 0.5, 13) + (wading * 34 + this.crouch * 55) * DEGREES,
        mix(walkElbow, runElbow) + (wading * 38 + this.crouch * 60) * DEGREES,
        0.1 + 0.28 * run,
      );
      arm.shrug = (breathing * 0.9 * effort + run * 3 + wading * 5) * DEGREES;
      arm.wrist = (6 + 8 * run) * DEGREES;
      arm.fist = 0.22 + 0.36 * run;
    });
  }

  private placeFeet({ position }: MotionInput): void {
    this.footwork.feet.forEach((foot, i) => {
      const leg = this.pose.legs[i];
      this.toBody(foot.ankle, position, leg.ankle);
      leg.footYaw = turned(footDirection(foot) - this.yaw);
      leg.footPitch = foot.pitch;
      leg.toeBend = foot.toeBend;
      leg.kneeOut = 0.05;
      // The slope of the ground, seen from the body, while the foot stands on it.
      const up = foot.planted ? foot.normal : new Vector3(0, 1, 0);
      const target = this.toBody(up.clone().add(position), position, new Vector3());
      leg.ground.lerp(target, 0.35).normalize();
    });
  }

  /** The hips stand as high as the legs allow, which makes them rise and sink with every step. */
  private placeHips(seconds: number, { run, contact }: Gait, step: number, pace: number, sway: number): void {
    const { pose, skeleton } = this;
    const bounce = Math.cos(step * 2 - contact * Math.PI * 2);
    const walking = this.standingHips - 0.012 * pace;
    const running = this.standingHips - 0.058 - 0.036 * bounce;
    let height = walking + (running - walking) * run;
    const longest = skeleton.legLength * 0.996;
    pose.legs.forEach(({ ankle }, i) => {
      const foot = this.footwork.feet[i];
      if (!foot.planted) return;
      const hip = skeleton.legs[i].hip.x;
      const aside = Math.min(longest * 0.95, Math.hypot(ankle.x - hip - sway, ankle.z));
      height = Math.min(height, ankle.y + Math.sqrt(longest * longest - aside * aside));
    });
    height = Math.max(this.standingHips * 0.45, height - this.crouch);
    this.hipHeight += (height - this.hipHeight) * ease(height < this.hipHeight ? 32 : 18, seconds);
    pose.hips.set(sway, this.hipHeight, -0.012 + 0.03 * run);
  }

  /** In the air: knees drawn up at first, then legs that reach for the ground. */
  private setAirPose(input: MotionInput): void {
    const { airborne: pose, skeleton } = this;
    const reach = smoothstep(0.15, 0.8, this.airSeconds);
    const falling = smoothstep(4, 12, this.fallSpeed);
    const forwards = Math.min(1, Math.hypot(input.velocity.x, input.velocity.z) / 5);
    const leg = skeleton.legLength;
    const look = this.lookFrom(input);
    pose.hips.set(0, this.standingHips, 0);
    pose.pelvis.pitch = (5 + 5 * forwards) * DEGREES;
    pose.chest.pitch = (9 + 4 * forwards - 4 * reach) * DEGREES;
    pose.chest.yaw = look.yaw * 0.2;
    pose.head.yaw = look.yaw;
    pose.head.pitch = look.pitch;
    // The leg that pushed off trails behind.
    const leading = this.footwork.phase < 0.5 ? 1 : 0;
    const flail = Math.sin(this.airSeconds * 7) * 0.08 * falling;
    pose.legs.forEach((target, i) => {
      const side = i === 0 ? 1 : -1;
      const ahead = i === leading ? 1 : -1;
      const bent = (i === leading ? 0.7 : 0.82) + 0.12 * reach;
      const along = ahead * (0.1 + 0.2 * forwards) * (1 - 0.5 * reach) + flail * ahead;
      target.ankle.set(side * (0.09 + 0.05 * reach), this.standingHips - leg * bent, along - 0.02);
      target.footPitch = (ahead > 0 ? -12 : -38) * DEGREES * (1 - 0.5 * reach);
      target.footYaw = side * 5 * DEGREES;
      target.kneeOut = 0.1;
      target.ground.set(0, 1, 0);
    });
    pose.arms.forEach((arm, i) => {
      const side = i === 0 ? 1 : -1;
      const ahead = i === leading ? -1 : 1;
      const swing = (12 + ahead * 24 * forwards) * DEGREES;
      setArm(arm, side, swing, (26 + 34 * falling) * DEGREES, (42 + 12 * forwards) * DEGREES, 0.05);
      arm.shrug = 5 * DEGREES;
      arm.wrist = 0;
      arm.fist = 0.2;
    });
  }

  /** Where the eyes are right now, in the body's own directions. */
  eyes(out: Vector3): Vector3 {
    const head = this.skeleton.number('head');
    return out
      .copy(this.skeleton.eyes)
      .sub(this.skeleton.bones[head].at)
      .applyQuaternion(this.skeleton.turns[head])
      .add(this.skeleton.places[head]);
  }
}
