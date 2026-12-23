import { Vector3 } from 'three';
import { AHEAD, DEGREES, STANDING_SPEED, gaitAt, smoothstep, stanceAngle, swingAngle, swingLift, swingTravel, type Gait } from './Gait';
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
  liftedToeBend: number;
  /** Metres by which the next spot was moved forwards (or back) to rest wholly on one step. */
  nudge: number;
  /** Metres from where a swinging foot left the ground to where it will stand. */
  span: number;
  /** True where the next spot lies on a step or an edge rather than on even ground. */
  uneven: boolean;
  /** Metres by which a swinging foot is raised to clear the ground below and ahead of it. */
  clearing: number;
  /** The point on the ground that a swinging foot aims for, eased so that it never jumps. */
  readonly aim: Vector3;
  /**
   * Metres by which the hips would have to sink below their usual height for the leg to
   * reach this planted foot. Whoever places the hips reports it here.
   */
  overreach: number;
}

export interface Walker {
  /** Where the body stands, in world coordinates. */
  position: Vector3;
  velocity: Vector3;
  /**
   * How fast the velocity changes, in metres per second squared, where that is known. A body
   * that slows down will not get as far as its speed suggests, so its feet land nearer.
   */
  acceleration?: Vector3;
  /** Direction the body faces: 0 is north, positive turns left. */
  yaw: number;
}

const HEEL_DISTANCE = 0.065;
/** Length of the toes, from the ball of the foot to their tips. */
const TOE_LENGTH = 0.05;
/** The toes bend up at most this far while the heel rises, so that they lie on the ground. */
const TOE_BEND = 62 * DEGREES;
/** Metres by which a swinging sole keeps clear of the ground, steps and kerbs below it. */
const CLEARANCE = 0.02;
/**
 * How quickly people settle into a new speed or direction, per second. A change of speed is
 * expected to go on like this, quickly at first and then more gently.
 */
const SETTLING = 8;
/** A step to correct the stance this long or longer is lifted and bent like a step in a walk. */
const FULL_SHUFFLE = 0.4;
/** Going down stairs, the toes touch down first, the foot tilted this far. */
const TOES_FIRST = 16 * DEGREES;
/** Share of a swing up onto a step during which the foot only rises, before it moves forwards. */
const RISE_FIRST = 0.12;
/** How quickly the point a swinging foot aims for follows a change of pace, per second. */
const AIM_FOLLOWS = 16;
/** Fastest that a swinging foot is raised to clear an edge, in metres per second. */
const CLEARING_SPEED = 2.5;
/** Most by which a swinging foot is raised to clear the ground ahead. */
const MOST_CLEARING = 0.25;
/** A swing up onto higher ground rises early by a share of the rise, but at most of this much. */
const CLIMB_MOST = 0.4;
/** Stepping up, the toes of a swinging foot point down no further than this, to clear the steps. */
const TOES_DOWN_CLIMBING = -15 * DEGREES;
/** How quickly the steps hurry, or stop hurrying, per second. */
const HURRY_FOLLOWS = 15;
/**
 * The part of a sole that must rest on one level, from the point below the ankle backwards
 * and forwards. Steps are often shorter than a foot. Going up, people let the heel hang over
 * the edge of the step but keep their toes off the next one; going down, the toes hang over.
 */
const SOLE_ON_LEVEL = { back: 0.08, front: 0.19 } as const;
/** Going up, the toes and a finger's width in front of them must be on the step. */
const TOES_GOING_UP = TOE_LENGTH + 0.015;
const SOLE_GOING_DOWN = { back: 0.08, front: 0.12 } as const;
/** Ground that rises or falls more steeply than this counts as going up or down. */
const CLIMBING = 0.15;
/**
 * A sole hangs over an edge when the ground under its back half and under its front half
 * slope differently by more than this (rise per metre). A smooth hillside slopes the same
 * under both halves; a step or kerb does not.
 */
const KINK = 0.35;
/**
 * Ways to move a foot that would stand on an edge, nearest first, forwards preferred. Fine
 * enough to find the few centimetres that suit a foot on a step shorter than itself.
 */
const NUDGES: readonly number[] = Array.from({ length: 32 }, (_, i) => (i % 2 === 0 ? 1 : -1) * 0.0125 * (Math.floor(i / 2) + 1));
/** Seconds for a small step that only corrects the stance. */
const SHUFFLE_SECONDS = 0.34;
/** A standing body corrects its feet once they are this far from where they belong. */
const SHUFFLE_DISTANCE = 0.12;
const SHUFFLE_ANGLE = 28 * DEGREES;
const TOES_OUT = 6 * DEGREES;
/** Distance of each ankle from the middle while standing. */
const STANDING_WIDTH = 0.105;
/**
 * Least distance sideways between the two feet. Going sideways, the trailing foot comes up
 * beside the leading one instead of crossing over in front of it.
 */
const FEET_APART = 0.08;
/** A planted foot turns on its ball rather than let the leg twist further than this. */
const LEG_TWIST = 38 * DEGREES;
/** Metres by which the hips sink between steps in an even stride, before the steps hurry. */
const HIPS_SINK = 0.03;
/**
 * A planted foot that the body leaves so far behind that the hips would sink more than this
 * leaves the ground at once, as a runner's foot pushes off, instead of crouching after it.
 * This happens when the body turns round or starts off faster than any rhythm can follow.
 */
export const LET_GO = 0.1;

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
  /**
   * How far the standing legs hold the hips below their usual height, in metres. Whoever
   * places the hips reports it here. A stretched leg makes the next step come sooner.
   */
  strain = 0;
  /** True while coming to a stop: a foot that is still in the air finishes its step. */
  settling = false;
  private readonly ankleHeight: number;
  private readonly ballDistance: number;
  /** Height of the joint at the ball of the foot above the sole. */
  private readonly ballHeight: number;
  private readonly soleGoingUp: { back: number; front: number };
  /** How a standing body moves a foot that is out of place. */
  private readonly still: Gait;
  private sinceShuffle = 0;
  /** Each foot's place in the stride a moment ago, to notice when it comes round to a new step. */
  private readonly lastOwn = [0, 0];
  /** How much of each standing foot's time on the ground is over, 0 to 1. */
  private readonly stance = [0, 0];
  private readonly landing = new Vector3();
  private readonly lead = new Vector3();
  /** Whether the last spot that `wholeStep` judged lay on a step or an edge. */
  private uneven = false;

  /** @param onStep called whenever a foot touches down */
  constructor(
    skeleton: HumanSkeleton,
    private readonly onStep: (spot: Vector3, side: number) => void = () => {},
  ) {
    this.ankleHeight = skeleton.legs[0].ankleHeight;
    this.ballDistance = skeleton.legs[0].ballDistance;
    this.ballHeight = Math.max(0, Math.min(this.ankleHeight, skeleton.rest('left_toes').y));
    this.soleGoingUp = { back: 0.015, front: this.ballDistance + TOES_GOING_UP };
    this.still = gaitAt(0, skeleton.legLength);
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
      liftedToeBend: 0,
      nudge: 0,
      span: 0,
      overreach: 0,
      clearing: 0,
      uneven: false,
      aim: new Vector3(),
    });
    this.feet = [create(), create()];
  }

  /** Puts both feet under the body at once, for instance after being moved somewhere else. */
  reset(walker: Walker, probe: GroundProbe): void {
    this.moving = false;
    this.settling = false;
    this.phase = 0;
    this.feet.forEach((foot, side) => {
      this.chooseSpot(foot, side, walker, null, 0, 0, probe);
      foot.planted = true;
      foot.pitch = 0;
      foot.toeBend = 0;
      this.standOn(foot);
    });
  }

  /** Continues on foot after a jump: the feet land where they are, both at once. */
  land(walker: Walker, ankles: readonly Vector3[], probe: GroundProbe): void {
    this.moving = false;
    this.settling = false;
    this.feet.forEach((foot, side) => {
      const ankle = ankles[side];
      const ground = probe(ankle.x, ankle.z, walker.position.y);
      foot.spot.set(ankle.x, ground?.height ?? walker.position.y, ankle.z);
      foot.normal.copy(ground?.normal ?? new Vector3(0, 1, 0));
      foot.yaw = walker.yaw;
      foot.pitch = 0;
      foot.toeBend = 0;
      this.touchDown(foot, side);
      this.standOn(foot);
    });
  }

  /**
   * @param gait how the body walks or runs; its speed may lag behind the body's own while
   *   slowing down, because people keep up their rhythm and take shorter steps to stop
   */
  update(seconds: number, walker: Walker, gait: Gait, probe: GroundProbe): void {
    const going = Math.hypot(walker.velocity.x, walker.velocity.z) > STANDING_SPEED;
    // Coming to a stop, a foot that is still in the air finishes its step first.
    this.settling = !going && this.moving && this.feet.some((foot) => !foot.planted);
    const moving = going || this.settling;
    if (moving && !this.moving) this.startWalking(walker, gait);
    this.moving = moving;
    this.sinceShuffle += seconds;
    const hurry = 1 + Math.min(2.5, Math.max(0, (this.strain - HIPS_SINK) / HIPS_SINK));
    this.hurrying += (hurry - this.hurrying) * (1 - Math.exp(-HURRY_FOLLOWS * seconds));
    if (moving) this.phase = (this.phase + (seconds / gait.period) * this.hurrying) % 1;

    this.feet.forEach((foot, side) => {
      if (moving) this.stride(foot, side, seconds, walker, gait, probe);
      else this.stand(foot, side, seconds, walker, probe);
    });
  }

  /** How far a swinging foot moves like a full step in a walk: its knee bends and it lifts. */
  stepShare(foot: Foot): number {
    return this.moving ? 1 : Math.min(1, foot.span / FULL_SHUFFLE);
  }

  /**
   * How much quicker than usual the steps come. An even stride sinks the hips a little with
   * every step; when slowing down or turning, a foot left further behind would sink them
   * much more, and people take a quick step instead.
   */
  private hurrying = 1;

  /** The foot that trails behind takes the first step. */
  private startWalking({ velocity }: Walker, { contact }: Gait): void {
    const [left, right] = this.feet;
    const behind = (foot: Foot): number => -(foot.spot.x * velocity.x + foot.spot.z * velocity.z);
    const first = !left.planted ? 0 : !right.planted ? 1 : behind(left) >= behind(right) ? 0 : 1;
    const progress = this.feet[first].planted ? 0 : this.feet[first].progress;
    this.phase = (contact + (1 - contact) * progress + (first === 0 ? 0 : 0.5) + 1) % 1;
    this.feet.forEach((_, side) => {
      const own = (this.phase + side * 0.5) % 1;
      this.lastOwn[side] = own;
      this.stance[side] = Math.min(1, own / contact);
    });
  }

  private stride(foot: Foot, side: number, seconds: number, walker: Walker, gait: Gait, probe: GroundProbe): void {
    const own = (this.phase + side * 0.5) % 1;
    const cameRound = own < this.lastOwn[side];
    this.lastOwn[side] = own;
    const { velocity, yaw } = walker;
    const speed = Math.hypot(velocity.x, velocity.z);
    const ahead = speed > 1e-3 ? (-velocity.x * Math.sin(yaw) - velocity.z * Math.cos(yaw)) / speed : 1;
    // Walking backwards, people touch down with the toes and roll less.
    const rolling = ahead > 0 ? 1 : 1 + ahead * 0.65;
    const hurry = this.hurrying;
    if (foot.planted) {
      // Stopping: the foot on the ground stays there and settles flat.
      if (this.settling) {
        this.settle(foot, seconds);
        return;
      }
      if (own < gait.contact && foot.overreach < LET_GO) {
        this.standOnStride(foot, side, seconds, own, gait, ahead, rolling, yaw, hurry);
        return;
      }
      this.lift(foot);
    } else if (cameRound) {
      // A swinging foot lands once its turn comes round, whatever happened to the rhythm meanwhile.
      this.touchDown(foot, side);
      this.stance[side] = Math.min(1, own / gait.contact);
      this.standOnStride(foot, side, seconds, own, gait, ahead, rolling, yaw, hurry);
      return;
    }
    // Seconds until this foot touches down. The swing moves on smoothly towards that moment,
    // even when the rhythm changes, as when people start to run or slow down.
    const remaining = ((1 - own) * gait.period) / hurry;
    foot.progress += (1 - foot.progress) * Math.min(1, seconds / Math.max(remaining, 1e-3));
    // A foot that ends a run or a walk comes down beside the other, as people stand.
    this.chooseSpot(foot, side, walker, this.settling ? null : gait, remaining, seconds, probe);
    const landing = this.settling ? 0 : this.firstTouch(gait, 0, stanceAngle(gait, 0) * Math.max(0, ahead));
    this.swing(foot, gait, landing, rolling, seconds, probe);
  }

  /**
   * Going down stairs or a steep slope, people touch down with the ball of the foot and then
   * lower the heel, instead of landing on the heel, which would catch on the step's edge.
   */
  private firstTouch({ grade }: Gait, done: number, angle: number): number {
    const down = smoothstep(0.3, 0.55, -grade);
    if (down === 0 || done > 0.25) return angle;
    const toes = -TOES_FIRST * (1 - smoothstep(0, 0.25, done));
    return angle + (Math.min(angle, toes) - angle) * down;
  }

  /** A foot on the ground during a stride rolls from the heel over the ball. */
  private standOnStride(
    foot: Foot,
    side: number,
    seconds: number,
    own: number,
    gait: Gait,
    ahead: number,
    rolling: number,
    yaw: number,
    hurry: number,
  ): void {
    const remaining = ((gait.contact - own) * gait.period) / hurry;
    const done = this.stance[side] + (1 - this.stance[side]) * Math.min(1, seconds / Math.max(remaining, 1e-3));
    this.stance[side] = done;
    const usual = stanceAngle(gait, done);
    foot.pitch = this.firstTouch(gait, done, usual > 0 ? usual * Math.max(0, ahead) : usual * rolling);
    foot.toeBend = Math.min(TOE_BEND, Math.max(0, -foot.pitch));
    const twist = turned(yaw - foot.yaw);
    if (Math.abs(twist) > LEG_TWIST) foot.yaw += twist - Math.sign(twist) * LEG_TWIST;
    this.standOn(foot);
  }

  private settle(foot: Foot, seconds: number): void {
    foot.pitch *= Math.exp(-12 * seconds);
    foot.toeBend = Math.min(foot.toeBend, Math.max(0, -foot.pitch));
    this.standOn(foot);
  }

  private stand(foot: Foot, side: number, seconds: number, walker: Walker, probe: GroundProbe): void {
    if (foot.planted) {
      this.settle(foot, seconds);
      // One foot at a time, and only when it is really out of place.
      if (!this.feet[1 - side].planted || this.sinceShuffle < 0.12) return;
      const [own, other] = side === 0 ? [this.misplaced(0, walker), this.misplaced(1, walker)] : [this.misplaced(1, walker), this.misplaced(0, walker)];
      if (own > 1 && own >= other) this.lift(foot);
      return;
    }
    foot.progress += seconds / SHUFFLE_SECONDS;
    this.chooseSpot(foot, side, walker, null, 0, seconds, probe);
    if (foot.progress >= 1) {
      this.touchDown(foot, side);
      foot.pitch = 0;
      foot.toeBend = 0;
      this.standOn(foot);
      this.sinceShuffle = 0;
      return;
    }
    // A small correction barely leaves the ground; a long step lifts and rolls the foot.
    const share = this.stepShare(foot);
    this.swing(foot, this.still, 0, 0.35 + 0.65 * share, seconds, probe, 1 + share);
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
    foot.liftedToeBend = foot.toeBend;
    foot.clearing = 0;
    foot.overreach = 0;
    // A new swing chooses its aim afresh.
    foot.aim.set(Number.NaN, 0, 0);
  }

  private touchDown(foot: Foot, side: number): void {
    foot.planted = true;
    foot.progress = 0;
    foot.overreach = 0;
    this.onStep(foot.spot, side);
  }

  /**
   * Works out where the foot should stand next.
   * @param seconds since the last choice; the aim of a swinging foot eases towards a new one
   */
  private chooseSpot(
    foot: Foot,
    side: number,
    walker: Walker,
    gait: Gait | null,
    remaining: number,
    seconds: number,
    probe: GroundProbe,
  ): void {
    const { position, yaw } = walker;
    // Late in a swing towards a stair, the foot keeps the spot it chose: a change in the rhythm
    // could otherwise move that spot onto the edge of the step.
    if (!foot.planted && foot.uneven && foot.progress >= 0.55) return;
    const outward = side === 0 ? 1 : -1;
    // The faster people go, the closer their steps are to a single line, but the feet of a
    // runner still land a hand's width apart and the legs never cross.
    const width = gait ? 0.058 - 0.014 * gait.run : STANDING_WIDTH;
    const reach = gait ? (gait.stride * gait.contact * AHEAD) / gait.speed : 0;
    const lead = this.travel(walker, remaining + reach, this.lead);
    lead.x += position.x - Math.cos(yaw) * outward * width;
    lead.z += position.z + Math.sin(yaw) * outward * width;
    // A sudden change of pace, such as breaking into a run, moves the aim of a foot that is
    // already in the air over a moment rather than at once.
    if (foot.planted || seconds === 0 || Number.isNaN(foot.aim.x)) foot.aim.copy(lead);
    else foot.aim.lerp(lead, 1 - Math.exp(-AIM_FOLLOWS * seconds));
    let { x, z } = foot.aim;
    // A walker's legs never cross: a foot lands on its own side of the other one, or of where
    // that one is now if it is in the air too. Running sideways, people do cross their feet,
    // one behind the other, rather than gallop.
    const other = this.feet[1 - side];
    const near = other.planted ? other.spot : other.ankle;
    const leftX = -Math.cos(yaw);
    const leftZ = Math.sin(yaw);
    const short = (FEET_APART - ((x - near.x) * leftX + (z - near.z) * leftZ) * outward) * (1 - (gait?.run ?? 0));
    if (short > 0) {
      x += leftX * outward * short;
      z += leftZ * outward * short;
    }
    // Once a swinging foot is well on its way, it no longer changes which step it aims for.
    if (foot.planted || foot.progress < 0.55) {
      foot.nudge = this.wholeStep(x, z, yaw, position.y, gait?.grade ?? 0, foot.nudge, probe);
      foot.uneven = this.uneven;
    }
    x -= Math.sin(yaw) * foot.nudge;
    z -= Math.cos(yaw) * foot.nudge;
    const ground = probe(x, z, position.y);
    // Past the edge of a wall there is nothing to step on, so aim level with the body.
    const reachable = ground !== null && Math.abs(ground.height - position.y) < 0.75;
    foot.spot.set(x, reachable ? ground.height : position.y, z);
    foot.normal.copy(reachable ? ground.normal : new Vector3(0, 1, 0));
    foot.yaw = yaw + outward * (gait ? TOES_OUT * (1 - gait.run * 0.6) : TOES_OUT * 1.6);
    if (!foot.planted) foot.span = Math.hypot(x - foot.liftedFrom.x, z - foot.liftedFrom.z);
  }

  /**
   * How far the body will have moved over the ground after some seconds. A body that slows
   * down comes to rest smoothly instead of going on at its speed, and one that turns or
   * speeds up is expected to go on doing so the way people settle into a new pace.
   */
  private travel({ velocity, acceleration }: Walker, seconds: number, out: Vector3): Vector3 {
    out.set(velocity.x * seconds, 0, velocity.z * seconds);
    if (!acceleration || seconds <= 0) return out;
    // Distance gained from the change of velocity, which fades as people reach the pace they want.
    const settle = (seconds - (1 - Math.exp(-SETTLING * seconds)) / SETTLING) / SETTLING;
    const squared = velocity.x * velocity.x + velocity.z * velocity.z;
    if (squared < 1e-4) return out.set(acceleration.x * settle, 0, acceleration.z * settle);
    // Speeding up (positive) or slowing down along the way, as a share of the speed per second.
    const along = (acceleration.x * velocity.x + acceleration.z * velocity.z) / squared;
    const sideX = acceleration.x - along * velocity.x;
    const sideZ = acceleration.z - along * velocity.z;
    // Slowing down, the body gets as far as a speed that dwindles steadily takes it, never back.
    const forwards = along < 0 ? (1 - Math.exp(along * seconds)) / -along : seconds + along * settle;
    return out.set(velocity.x * forwards + sideX * settle, 0, velocity.z * forwards + sideZ * settle);
  }

  /**
   * On stairs and kerbs, how far to move a foot along the way it points so that the part of
   * the sole that carries the weight rests on one level instead of on an edge. Zero on
   * ordinary ground.
   */
  private wholeStep(x: number, z: number, yaw: number, near: number, grade: number, last: number, probe: GroundProbe): number {
    const forwardX = -Math.sin(yaw);
    const forwardZ = -Math.cos(yaw);
    const heightAt = (along: number): number | null =>
      probe(x + forwardX * along, z + forwardZ * along, near)?.height ?? null;
    const fits = (sole: { back: number; front: number }, shift: number): boolean => {
      const back = heightAt(shift - sole.back);
      const middle = heightAt(shift);
      const front = heightAt(shift + sole.front);
      if (back === null || middle === null || front === null) return false;
      return Math.abs((front - middle) / sole.front - (middle - back) / sole.back) < KINK;
    };
    this.uneven = !fits(SOLE_ON_LEVEL, 0);
    if (!this.uneven) return 0;
    // At the foot or top of a flight, the body has not felt the slope yet: try both ways.
    const up = this.soleGoingUp;
    const soles = grade > CLIMBING ? [up] : grade < -CLIMBING ? [SOLE_GOING_DOWN] : [up, SOLE_GOING_DOWN];
    for (const sole of soles) {
      if (fits(sole, 0)) return 0;
      // The way that fitted a moment ago most likely still fits, which saves looking again.
      if (last !== 0 && fits(sole, last)) return last;
      const shift = NUDGES.find((nudge) => fits(sole, nudge));
      if (shift !== undefined) return shift;
    }
    return 0;
  }

  /** Places the ankle of a standing foot, which rolls over its heel and then over its ball. */
  private standOn(foot: Foot): void {
    this.ankleAt(foot, foot.pitch, foot.ankle);
  }

  private ankleAt(foot: Foot, pitch: number, out: Vector3): Vector3 {
    const { ankleHeight, ballDistance, ballHeight } = this;
    const sin = Math.sin(pitch);
    const cos = Math.cos(pitch);
    // Toes up, the foot rocks on its heel. Heel up, it rolls over the ball of the foot, whose
    // joint stays as high above the ground as it is when standing, so that the toes, bent
    // up, lie on the ground instead of in it.
    const [pivot, height] = pitch >= 0 ? [-HEEL_DISTANCE, 0] : [ballDistance, ballHeight];
    const ahead = pivot - pivot * cos - (ankleHeight - height) * sin;
    const up = height + (ankleHeight - height) * cos - pivot * sin;
    return out.set(
      foot.spot.x - Math.sin(foot.yaw) * ahead + foot.normal.x * up,
      foot.spot.y + foot.normal.y * up,
      foot.spot.z - Math.cos(foot.yaw) * ahead + foot.normal.z * up,
    );
  }

  /** @param lift share of the usual height to which the foot rises */
  private swing(
    foot: Foot,
    gait: Gait,
    landingPitch: number,
    rolling: number,
    seconds: number,
    probe: GroundProbe,
    lift = 1,
  ): void {
    const { progress, liftedFrom, ankle } = foot;
    const target = this.ankleAt(foot, landingPitch, this.landing);
    const rise = target.y - liftedFrom.y;
    const up = smoothstep(0.04, 0.12, rise);
    // Up onto a step, the foot first rises and only then moves forwards; down from one, it
    // moves out over the edge first and then down.
    const along = swingTravel(gait, Math.max(0, progress - RISE_FIRST * up) / (1 - RISE_FIRST * up));
    const travel = swingTravel(gait, progress);
    ankle.x = liftedFrom.x + (target.x - liftedFrom.x) * along;
    ankle.z = liftedFrom.z + (target.z - liftedFrom.z) * along;
    // Rising ground is climbed early in the swing, so that toes do not catch on it. A foot that
    // rises a long way, two stairs at a time, needs less of the usual lift on top of that.
    const climb = Math.min(CLIMB_MOST, Math.max(0, rise)) * (Math.sin(Math.PI * Math.min(1, progress * 1.2)) * 0.45);
    const usualLift = swingLift(gait, progress) * lift * (1 - 0.6 * smoothstep(0.15, 0.5, rise));
    ankle.y = liftedFrom.y + rise * this.heightShare(travel, rise) + usualLift + climb;
    // The usual roll of the foot, adjusted to how this step really began and will end.
    const usual = swingAngle(gait, progress) * rolling;
    const begin = foot.liftedPitch - swingAngle(gait, 0) * rolling;
    const end = landingPitch - swingAngle(gait, 1) * rolling;
    foot.pitch = usual + begin * Math.max(0, 1 - progress * 2.5) + end * Math.max(0, progress * 2.5 - 1.5);
    // Up stairs, people raise their toes soon after push-off so that they clear the steps.
    const raise = up * smoothstep(0.05, 0.3, progress) * (1 - smoothstep(0.8, 1, progress));
    foot.pitch += (Math.max(foot.pitch, TOES_DOWN_CLIMBING) - foot.pitch) * raise;
    // The toes leave the ground last, still bent, and straighten on the way.
    foot.toeBend = foot.liftedToeBend * (1 - smoothstep(0.04, 0.4, progress));
    this.keepClear(foot, target, along, travel, rise, seconds, probe);
  }

  /** How much of the rise (or drop) to the next spot a swing has made after some of its travel. */
  private heightShare(travel: number, rise: number): number {
    const up = smoothstep(0.04, 0.12, rise);
    const down = smoothstep(0.04, 0.12, -rise);
    const early = 1 - (1 - travel) * (1 - travel);
    return travel + (early - travel) * up + (travel * travel - travel) * down;
  }

  /**
   * Raises a swinging foot where its toes or heel would come too close to the ground below
   * them, or the toes to the ground a little further on: the edge of a stair, a kerb or a
   * door step that the foot passes over. Fades out as the foot leaves and reaches the ground.
   */
  private keepClear(
    foot: Foot,
    target: Vector3,
    along: number,
    travel: number,
    rise: number,
    seconds: number,
    probe: GroundProbe,
  ): void {
    const { ankle, liftedFrom, progress, pitch, toeBend } = foot;
    const { ankleHeight, ballDistance, ballHeight } = this;
    const yaw = footDirection(foot);
    const forwardX = -Math.sin(yaw);
    const forwardZ = -Math.cos(yaw);
    // The tips of the toes and the back of the heel, along the foot and up from the ankle.
    const sin = Math.sin(pitch);
    const cos = Math.cos(pitch);
    const bent = pitch + toeBend;
    const tipAlong = ballDistance * cos - (ballHeight - ankleHeight) * sin + TOE_LENGTH * Math.cos(bent) + ballHeight * Math.sin(bent);
    const tipUp = ballDistance * sin + (ballHeight - ankleHeight) * cos + TOE_LENGTH * Math.sin(bent) - ballHeight * Math.cos(bent);
    const heelAlong = -HEEL_DISTANCE * cos + ankleHeight * sin;
    const heelUp = -HEEL_DISTANCE * sin - ankleHeight * cos;
    const above = (x: number, z: number, height: number): number => {
      const ground = probe(x, z, ankle.y);
      return ground ? ground.height + CLEARANCE - height : 0;
    };
    let need = Math.max(
      above(ankle.x + forwardX * tipAlong, ankle.z + forwardZ * tipAlong, ankle.y + tipUp),
      above(ankle.x + forwardX * heelAlong, ankle.z + forwardZ * heelAlong, ankle.y + heelUp),
    );
    // Where the toes will soon be: a step ahead that the path would not clear by then lifts
    // the foot before it gets there.
    const later = Math.min(1, along + 0.18);
    const laterX = liftedFrom.x + (target.x - liftedFrom.x) * later + forwardX * tipAlong;
    const laterZ = liftedFrom.z + (target.z - liftedFrom.z) * later + forwardZ * tipAlong;
    const path = (share: number): number => liftedFrom.y + rise * this.heightShare(share, rise);
    const laterY = ankle.y + path(Math.min(1, travel + 0.18)) - path(travel);
    need = Math.max(need, above(laterX, laterZ, laterY + tipUp) * 0.7);
    const wanted = Math.min(MOST_CLEARING, Math.max(0, need)) * smoothstep(0, 0.1, progress) * (1 - smoothstep(0.84, 1, progress));
    const rate = wanted > foot.clearing ? 25 : 10;
    const change = (wanted - foot.clearing) * (1 - Math.exp(-rate * seconds));
    foot.clearing += Math.min(change, CLEARING_SPEED * seconds);
    ankle.y += foot.clearing;
  }
}

/** Direction of a swinging or standing foot right now. */
export function footDirection(foot: Foot): number {
  if (foot.planted) return foot.yaw;
  return foot.liftedYaw + turned(foot.yaw - foot.liftedYaw) * foot.progress;
}

export { turned };
