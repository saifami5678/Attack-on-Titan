import { Euler, Quaternion, Vector3 } from 'three';
import { Footwork, LET_GO, footDirection, turned, type GroundProbe, type Walker } from './Footwork';
import { DEGREES, gaitAt, smoothstep, swingFold, type Gait } from './Gait';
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
  /** 1 while the grapple gear carries the body through the air, 0 otherwise. */
  harness?: number;
}

/** Further than this, a head cannot turn away from its shoulders. */
const HEAD_TURN = 78 * DEGREES;
/** A standing body turns along once the head has turned this far. */
const BODY_FOLLOWS = 52 * DEGREES;
const GRAVITY = 9.81;
/** Metres per second above which a body that a wire drags along the ground skims over it. */
const TOWED_FROM = 5;
/** Feet this close above the ground count as skimming over it. */
const SKIMMING = 0.6;
/**
 * How quickly the rhythm of the steps follows the speed, per second: quickly when speeding
 * up, slowly when slowing down, because people stop with short quick steps rather than with
 * long slow ones.
 */
const RHYTHM_UP = 12;
const RHYTHM_DOWN = 3.5;
/** How quickly the movements of a walk change into those of a run and back, per second. */
const RUN_CHANGE = 6;
/** Changes of velocity are felt over about this long, per second. */
const FEEL_CHANGE = 14;
/** More than this, in metres per second squared, is a jolt rather than a change of pace. */
const MOST_CHANGE = 60;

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
  private readonly riding = new HumanPose();
  private readonly previousVelocity = new Vector3();
  private readonly pelvisTurn = new Quaternion();
  private readonly pelvisAngles = new Euler();
  private readonly hipJoint = new Vector3();
  private readonly fromHip = new Vector3();
  /** Smoothed acceleration, in the body's own directions. */
  private readonly push = new Vector3();
  /** Smoothed acceleration over the ground, in world directions. */
  private readonly acceleration = new Vector3();
  /** Steps per second of each foot, and how far the legs move as in a run, both eased. */
  private cadence = 0;
  private running = 0;
  /** How far the speed alone makes this a run: the hips sink to a runner's height at once. */
  private runningNow = 0;
  /** How a standing body moves its feet. */
  private readonly still: Gait;
  private medium: Medium = 'ground';
  private inAir = 0;
  private inWater = 0;
  private airSeconds = 0;
  /** How far the body has taken the pose of riding the gear's wires, 0 to 1. */
  private inHarness = 0;
  /**
   * How the body lies while riding the wires, eased so that it never jumps: forward lean,
   * how far behind the body the legs trail (both in radians) and banking into turns.
   */
  private readonly flight = { lean: 0, trail: 0, bank: 0 };
  /** How far the body takes the pose of being towed along the ground by a wire, 0 to 1. */
  private towed = 0;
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
  /** How steeply the way ahead rises, metres per metre, judged from the body's own travel. */
  private grade = 0;
  private readonly lastPosition = new Vector3();
  private hasLastPosition = false;
  /**
   * How far the ground under the feet lies above the body's position. A body glides up a
   * ramp through the inner corners of a staircase while its feet stand on the steps.
   */
  private footing = 0;
  /** Changes the pose just before the joints are bent, for movements such as talking or working. */
  adjust: ((pose: HumanPose) => void) | null = null;

  constructor(
    readonly skeleton: HumanSkeleton,
    onStep?: (spot: Vector3, side: number) => void,
  ) {
    this.solver = new PoseSolver(skeleton);
    this.footwork = new Footwork(skeleton, onStep);
    this.hipHeight = this.standingHips;
    this.still = gaitAt(0, skeleton.legLength);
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
    this.inHarness = input.medium === 'air' ? (input.harness ?? 0) : 0;
    this.flight.lean = 0;
    this.flight.trail = 0;
    this.flight.bank = 0;
    this.towed = 0;
    this.previousVelocity.copy(input.velocity);
    this.push.set(0, 0, 0);
    this.acceleration.set(0, 0, 0);
    const gait = gaitAt(input.medium === 'water' ? 0 : Math.hypot(input.velocity.x, input.velocity.z), this.skeleton.legLength);
    this.cadence = 1 / gait.period;
    this.running = gait.run;
    this.crouch = 0;
    this.crouchSpeed = 0;
    this.hipHeight = this.standingHips;
    this.grade = 0;
    this.hasLastPosition = false;
    this.footing = this.footingBelow(input, probe);
    this.footwork.reset(this.walker(input), probe);
  }

  private footingBelow({ position }: MotionInput, probe: GroundProbe): number {
    const ground = probe(position.x, position.z, position.y);
    return ground ? Math.max(-0.1, Math.min(0.3, ground.height - position.y)) : 0;
  }

  /** People feel a slope as they go: how much higher each metre of travel takes them. */
  private senseSlope(seconds: number, { position, medium }: MotionInput, speed: number): void {
    if (this.hasLastPosition && medium === 'ground' && speed > 0.25) {
      const across = Math.hypot(position.x - this.lastPosition.x, position.z - this.lastPosition.z);
      if (across > 1e-4) {
        const grade = Math.max(-1.2, Math.min(1.2, (position.y - this.lastPosition.y) / across));
        this.grade += (grade - this.grade) * ease(5, seconds);
      }
    } else if (medium !== 'ground') {
      this.grade *= Math.exp(-4 * seconds);
    }
    this.lastPosition.copy(position);
    this.hasLastPosition = true;
  }

  private walker({ position, velocity }: MotionInput): Walker {
    return { position, velocity: new Vector3(velocity.x, 0, velocity.z), acceleration: this.acceleration, yaw: this.yaw };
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
    // Dragged along the ground by a wire, faster than anybody runs: the feet skim over it, as
    // when towed on skis, instead of taking running steps.
    // Judged by the height above the ground too, because such a body keeps touching down and
    // lifting off, which would make the pose waver.
    let towed = (input.harness ?? 0) > 0.5 && speed > TOWED_FROM;
    if (towed && input.medium !== 'ground') {
      const below = probe(input.position.x, input.position.z, input.position.y);
      towed = below !== null && input.position.y - below.height < SKIMMING;
    }
    this.towed += (Number(towed) - this.towed) * ease(towed ? 8 : 3, seconds);
    if (towed) input = { ...input, medium: 'air' };
    this.turnBody(seconds, input, speed);
    this.feelPush(seconds, input);
    this.senseSlope(seconds, input, speed);
    if (input.medium === 'ground') {
      this.footing += (this.footingBelow(input, probe) - this.footing) * ease(9, seconds);
    }

    const gait = this.keepRhythm(seconds, input, speed);
    this.changeMedium(input, probe);
    if (input.medium === 'ground') this.footwork.update(seconds, this.walker(input), gait, probe);
    this.advance(seconds, input, speed, gait);

    this.setGroundPose(seconds, input, gait);
    this.followFlight(seconds, input);
    if (this.inAir > 0.002) {
      this.setAirPose(input);
      this.pose.blend(this.airborne, this.inAir);
    }
    if (this.inWater > 0.002) {
      const look = this.lookFrom(input);
      setSwimmingPose(this.swimming, this.skeleton, speed, this.stroke, look.yaw, look.pitch);
      this.pose.blend(this.swimming, smoothstep(0, 1, this.inWater));
    }
    this.adjust?.(this.pose);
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

  /**
   * How the body walks or runs now. Steps and stance follow the speed, but the rhythm slows
   * only gradually, because people stop with short quick steps rather than long slow ones,
   * and the legs change from the movements of a walk to those of a run over a moment, so
   * that a foot in the air never jumps to another height.
   */
  private keepRhythm(seconds: number, { medium }: MotionInput, speed: number): Gait {
    // In the air the steps keep the rhythm of the speed over the ground; in water there are none.
    const gait = gaitAt(medium === 'water' ? 0 : speed, this.skeleton.legLength, this.grade);
    const cadence = 1 / gait.period;
    this.cadence += (cadence - this.cadence) * ease(cadence > this.cadence ? RHYTHM_UP : RHYTHM_DOWN, seconds);
    this.running += (gait.run - this.running) * ease(RUN_CHANGE, seconds);
    this.runningNow = gait.run;
    gait.period = 1 / this.cadence;
    gait.run = this.running;
    return gait;
  }

  /** People lean into a change of speed, or they would fall over. */
  private feelPush(seconds: number, { velocity }: MotionInput): void {
    const change = velocity.clone().sub(this.previousVelocity).divideScalar(Math.max(seconds, 1 / 240));
    this.previousVelocity.copy(velocity);
    const felt = ease(FEEL_CHANGE, seconds);
    const limit = (value: number): number => Math.max(-MOST_CHANGE, Math.min(MOST_CHANGE, value));
    this.acceleration.x += (limit(change.x) - this.acceleration.x) * felt;
    this.acceleration.z += (limit(change.z) - this.acceleration.z) * felt;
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

  private advance(seconds: number, { medium, harness }: MotionInput, speed: number, gait: Gait): void {
    const approach = (value: number, wanted: boolean, rise: number, fall: number): number =>
      value + (Number(wanted) - value) * ease(wanted ? rise : fall, seconds);
    this.inAir = approach(this.inAir, medium === 'air', 9, 16);
    this.inWater = approach(this.inWater, medium === 'water', 4.5, 5);
    this.inHarness = approach(this.inHarness, (harness ?? 0) > 0.5, 6, 4);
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
    // Uphill people bend forwards from the hips; downhill they stay upright and lean back a little.
    const slope = Math.atan(this.grade) * pace;
    const uphill = Math.max(0, slope);
    const downhill = Math.min(0, slope);

    // ---- Hips ----------------------------------------------------------------
    const sway = Math.sin(step - 0.38) * (0.02 - 0.009 * run) * pace;
    const lean = Math.atan(this.push.z / GRAVITY) * 0.55;
    const bank = Math.max(-0.2, Math.min(0.2, Math.atan(this.push.x / GRAVITY) * 0.7));
    pose.pelvis.yaw = -Math.cos(step) * (4.5 + 3.5 * run) * DEGREES * pace;
    pose.pelvis.roll = Math.sin(step - 0.38) * (3.6 + 1.2 * run) * DEGREES * pace + shift * 1.6 * DEGREES * still + bank * 0.5;
    pose.pelvis.pitch =
      (2 + 6 * run) * DEGREES * pace + lean * 0.6 + this.crouch * 0.5 + uphill * 0.45 + downhill * 0.12;

    const wading = smoothstep(0.35, 1, input.waterDepth);
    this.placeFeet(input, run);
    this.placeHips(seconds, input, { ...gait, run: this.runningNow }, step, pace, sway + shift * 0.022 * still);
    this.foldSwingingLegs(gait, pace);

    // ---- Chest and head --------------------------------------------------------
    pose.chest.yaw = Math.cos(step) * (4.5 + 6.5 * run) * DEGREES * pace + look.yaw * (0.28 * still + 0.1);
    pose.chest.roll = Math.sin(step - 0.38) * -(1.4 + 1.4 * run) * DEGREES * pace - shift * 1.3 * DEGREES * still + bank;
    // Runners lean forwards as a whole and keep the chest open, rather than hunching over.
    pose.chest.pitch =
      (1.5 + breathing * 0.45 * effort + run * 4.5 + wading * 4) * DEGREES +
      lean * 1.2 +
      this.crouch * 1.15 +
      uphill * 0.3 -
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
      // A runner's hand travels from beside the hip to the height of the chest.
      const runSwing = -6 + swing * Math.min(34, 18 + speed * 3.4);
      const walkElbow = 15 + (8 + late * 8) * pace;
      const runElbow = 88 + late * 18;
      const mix = (walk: number, running: number): number => (walk + (running - walk) * run) * DEGREES;
      setArm(
        arm,
        side,
        mix(walkSwing, runSwing) + wading * 14 * DEGREES + lean * 0.4,
        mix(8 + breathing * 0.5, 15) + (wading * 34 + this.crouch * 55) * DEGREES,
        mix(walkElbow, runElbow) + (wading * 38 + this.crouch * 60) * DEGREES,
        // The forearm points slightly inwards on the forward swing, but never across the chest.
        0.06 + run * (0.08 + 0.08 * Math.max(0, swing)),
      );
      arm.shrug = (breathing * 0.9 * effort + run * 1 + wading * 5) * DEGREES;
      arm.wrist = (6 + 4 * run) * DEGREES;
      // Relaxed hands curl their fingers a little; a runner's hands are loose fists.
      arm.fist = 0.4 + 0.2 * run;
      // Palms face the thighs while walking, and inwards with the thumbs up while running.
      arm.palm.set(-side, -0.15 * run, -0.35 * (1 - run)).normalize();
      arm.palmHold = 1 - wading * 0.5;
    });
  }

  private placeFeet({ position }: MotionInput, run: number): void {
    this.footwork.feet.forEach((foot, i) => {
      const leg = this.pose.legs[i];
      this.toBody(foot.ankle, position, leg.ankle);
      leg.footYaw = turned(footDirection(foot) - this.yaw);
      leg.footPitch = foot.pitch;
      leg.toeBend = foot.toeBend;
      // A runner's knees point straight ahead and never swing in front of the other leg.
      leg.kneeOut = 0.05 + 0.06 * run;
      // The slope of the ground, seen from the body, while the foot stands on it.
      const up = foot.planted ? foot.normal : new Vector3(0, 1, 0);
      const target = this.toBody(up.clone().add(position), position, new Vector3());
      leg.ground.lerp(target, 0.35).normalize();
    });
  }

  /** The hips stand as high as the legs allow, which makes them rise and sink with every step. */
  private placeHips(
    seconds: number,
    { position }: MotionInput,
    { run, contact }: Gait,
    step: number,
    pace: number,
    sway: number,
  ): void {
    const { pose, skeleton } = this;
    const bounce = Math.cos(step * 2 - contact * Math.PI * 2);
    // Going downhill the knees stay softer.
    const soft = 0.05 * Math.min(1, Math.max(0, -this.grade)) * pace;
    const walking = this.footing + this.standingHips - 0.012 * pace - soft;
    const running = this.footing + this.standingHips - 0.058 - 0.036 * bounce - soft;
    let height = walking + (running - walking) * run;
    const wanted = height;
    // In mid-stance a walker stands almost straight on the supporting leg, so the hips rise
    // as high as that leg allows and sink between the steps: about 4 cm up and down in all.
    // Whether a step should come sooner is still judged from the usual height.
    height += 0.008 * pace * (1 - run);
    const longest = skeleton.legLength * 0.996;
    const { footwork } = this;
    // While striding, a foot that would need the hips much lower is about to push off.
    const striding = footwork.moving && !footwork.settling;
    let strain = 0;
    pose.legs.forEach(({ ankle }, i) => {
      const foot = footwork.feet[i];
      if (!foot.planted) return;
      const hip = skeleton.legs[i].hip.x;
      const aside = Math.min(longest * 0.95, Math.hypot(ankle.x - hip - sway, ankle.z));
      const reach = ankle.y + Math.sqrt(longest * longest - aside * aside);
      // A foot on a lower stair or further down a slope sinks the hips too, but a quicker
      // step would not help with that; only a foot left too far away needs one.
      const lower = Math.max(0, this.footing - (foot.spot.y - position.y));
      foot.overreach = wanted - lower - reach;
      strain = Math.max(strain, foot.overreach);
      height = Math.min(height, striding ? Math.max(reach, wanted - lower - LET_GO) : reach);
    });
    this.footwork.strain = strain;
    height = Math.max(this.standingHips * 0.45, height - this.crouch);
    this.hipHeight += (height - this.hipHeight) * ease(height < this.hipHeight ? 32 : 18, seconds);
    pose.hips.set(sway, this.hipHeight, -0.012 + 0.03 * run);
  }

  /**
   * A swinging leg bends at least as far as `swingFold` says. Where the path of the foot
   * would ask for a straighter leg, the ankle is drawn in towards the hip, which folds the
   * leg under the body after push-off and keeps the knee bent while reaching forwards.
   */
  private foldSwingingLegs(gait: Gait, pace: number): void {
    const { pose, skeleton, footwork } = this;
    if (footwork.feet.every((foot) => foot.planted)) return;
    this.pelvisTurn.setFromEuler(this.pelvisAngles.set(pose.pelvis.pitch, pose.pelvis.yaw, pose.pelvis.roll, 'YXZ'));
    pose.legs.forEach((leg, i) => {
      const foot = footwork.feet[i];
      if (foot.planted) return;
      // A standing body that takes a long step to correct its stance bends the knee as in a walk.
      const least = footwork.moving
        ? swingFold(gait, foot.progress) * pace
        : swingFold(this.still, foot.progress) * footwork.stepShare(foot);
      if (least <= 0) return;
      const { hip, thighLength: a, shinLength: b } = skeleton.legs[i];
      // The hip joint, as the pose will place it.
      const from = this.hipJoint.copy(hip).sub(skeleton.hipCentre).applyQuaternion(this.pelvisTurn).add(pose.hips);
      const way = this.fromHip.copy(leg.ankle).sub(from);
      const longest = Math.sqrt(a * a + b * b + 2 * a * b * Math.cos(least));
      const length = way.length();
      if (length <= longest) return;
      // The knee bends forwards, so the foot comes up behind or under the body and keeps its
      // place to the side; a foot far out to the side would otherwise be drawn up sideways.
      const sideways = Math.min(Math.abs(way.x), longest * 0.7);
      const rest = Math.hypot(way.y, way.z);
      const wanted = Math.sqrt(longest * longest - sideways * sideways);
      way.x = Math.sign(way.x) * sideways;
      if (rest > 1e-6) {
        way.y *= wanted / rest;
        way.z *= wanted / rest;
      }
      leg.ankle.copy(from).add(way);
    });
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
    // A leap: the leading knee forwards, the other leg trailing almost straight behind. Both
    // legs come under the body again to land.
    const leap = forwards * (1 - 0.6 * reach);
    pose.legs.forEach((target, i) => {
      const side = i === 0 ? 1 : -1;
      const ahead = i === leading ? 1 : -1;
      const bent = (i === leading ? 0.7 - 0.08 * leap : 0.82 + 0.06 * leap) + 0.12 * reach;
      const stretch = i === leading ? 0.1 + 0.22 * leap : 0.1 + 0.36 * leap;
      const along = ahead * stretch * (1 - 0.5 * reach) + flail * ahead;
      target.ankle.set(side * (0.09 + 0.05 * reach), this.standingHips - leg * bent, along - 0.02);
      target.footPitch = (ahead > 0 ? -12 : -38 - 14 * leap) * DEGREES * (1 - 0.5 * reach);
      target.footYaw = side * 5 * DEGREES;
      target.kneeOut = 0.1;
      target.ground.set(0, 1, 0);
    });
    // The arms swing against the legs, as in a running stride, and spread out for balance.
    pose.arms.forEach((arm, i) => {
      const side = i === 0 ? 1 : -1;
      const ahead = i === leading ? -1 : 1;
      const swing = (8 + ahead * (10 + 26 * leap)) * DEGREES;
      const elbow = ahead > 0 ? 40 + 40 * leap : 30 + 10 * leap;
      setArm(arm, side, swing, (14 + 8 * reach + 34 * falling) * DEGREES, elbow * DEGREES, 0.05);
      arm.shrug = 5 * DEGREES;
      arm.wrist = 0;
      arm.fist = 0.3 + 0.25 * leap;
      arm.palm.set(-side, -0.4, 0).normalize();
      arm.palmHold = 0.6;
    });
    if (this.inHarness > 0.002) {
      this.setRidingPose(input);
      pose.blend(this.riding, this.inHarness);
    }
  }

  /**
   * How the body wants to lie on the wires, from how it moves: fast level flight lays it
   * forwards with the legs trailing in the wind, as a ski jumper; a steep pull upwards or
   * hanging still keeps it upright with the legs below; dropping into a swing brings the legs
   * forwards to swing through; and it banks into turns.
   */
  private followFlight(seconds: number, { velocity }: MotionInput): void {
    const sin = Math.sin(this.yaw);
    const cos = Math.cos(this.yaw);
    const ahead = -sin * velocity.x - cos * velocity.z;
    const level = Math.hypot(velocity.x, velocity.z);
    const fast = smoothstep(3, 18, ahead);
    const upright = smoothstep(0.4, 1.2, Math.atan2(velocity.y, Math.max(level, 0.1)));
    const dropping = smoothstep(2, 10, -velocity.y) * (1 - 0.5 * fast);
    const flying = (8 + 40 * fast * (1 - upright)) * DEGREES;
    // Towed along the ground: leaning back against the pull with the feet out in front.
    const lean = flying + (-12 * DEGREES - flying) * this.towed;
    const trail = (1 - this.towed) * (flying + (10 * fast - 24 * dropping) * DEGREES) - 22 * DEGREES * this.towed;
    // Leaning into a turn, as on a bicycle: the sideways push is in metres per second squared.
    const bank = Math.max(-22, Math.min(22, -this.push.x * 2.2)) * DEGREES;
    const share = ease(3.5, seconds);
    this.flight.lean += (lean - this.flight.lean) * share;
    this.flight.trail += (trail - this.flight.trail) * share;
    this.flight.bank += (bank - this.flight.bank) * share;
  }

  /**
   * Riding the gear's wires: the body lies as `followFlight` decided, the legs nearly straight
   * and a little uneven, the feet pointed, and both hands on the grips of the reels at the hips.
   */
  private setRidingPose(input: MotionInput): void {
    const { riding: pose, skeleton, flight } = this;
    const leg = skeleton.legLength;
    const look = this.lookFrom(input);
    pose.hips.set(0, this.standingHips, 0);
    pose.pelvis.pitch = flight.lean;
    pose.pelvis.yaw = 0;
    pose.pelvis.roll = flight.bank;
    pose.chest.pitch = flight.lean + 6 * DEGREES;
    pose.chest.yaw = look.yaw * 0.3;
    pose.chest.roll = flight.bank * 0.6;
    // The head keeps looking where the player looks, whatever the body does.
    pose.head.yaw = look.yaw * 0.7;
    pose.head.pitch = look.pitch;
    pose.head.roll = 0;
    // A slow, small difference between the legs keeps them from looking stiff.
    const drift = Math.sin(this.airSeconds * 1.3) * 0.025;
    pose.legs.forEach((target, i) => {
      const side = i === 0 ? 1 : -1;
      // Towed, the knees give a little more, as on skis.
      const reach = leg * ((i === 0 ? 0.93 + drift : 0.975 - drift) - 0.07 * this.towed);
      const trail = flight.trail + (i === 0 ? 4 : -3) * DEGREES;
      target.ankle.set(
        side * (0.1 + 0.03 * i),
        this.standingHips - Math.cos(trail) * reach,
        -Math.sin(trail) * reach,
      );
      // Toes pointed, about along the shin.
      target.footPitch = -(trail + 38 * DEGREES);
      target.footYaw = side * 6 * DEGREES;
      target.toeBend = 0;
      target.kneeOut = 0.04;
      target.ground.set(0, 1, 0);
    });
    pose.arms.forEach((arm, i) => {
      const side = i === 0 ? 1 : -1;
      // Fists on the grips beside the hips, elbows a little out.
      setArm(arm, side, 8 * DEGREES, 20 * DEGREES, 48 * DEGREES, 0);
      arm.shrug = 3 * DEGREES;
      arm.wrist = 8 * DEGREES;
      arm.fist = 0.95;
      arm.palm.set(-side, 0, 0);
      arm.palmHold = 0.6;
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
