import { Euler, Matrix4, Quaternion, Vector3 } from 'three';
import type { ArmPose, HumanPose, Lean, LegPose } from './HumanPose';
import { SIDES, type HumanSkeleton, type SideName } from './HumanSkeleton';

/** How much of the turn between hips and chest each part of the spine takes on. */
const SPINE_SHARES = [0.1, 0.3, 0.55, 0.8, 1] as const;
/** A knee is never locked completely. */
const LONGEST_REACH = 0.9985;
/** The furthest a forearm turns about itself to face the palm somewhere. */
const FOREARM_TWIST = 100 * (Math.PI / 180);
/**
 * A forearm turns mostly near the wrist: shares of the turn taken by the upper half of the
 * forearm, the lower half and the hand.
 */
const TWIST_SHARES = [0.3, 0.7, 1] as const;
const UP = new Vector3(0, 1, 0);
const FORWARD = new Vector3(0, 0, 1);

/** A direction plus a second one that says how it is rolled, as three axes. */
function axes(direction: Vector3, hint: Vector3, out: Matrix4): Matrix4 {
  const along = direction.clone().normalize();
  const side = along.clone().cross(hint).normalize();
  return out.makeBasis(along, side.clone().cross(along), side);
}

interface Limb {
  /** Turns the resting axes of a bone into the world's axes. */
  upper: Matrix4;
  lower: Matrix4;
}

interface Finger {
  bones: number[];
  hinges: Vector3[];
  isThumb: boolean;
}

/** Calculates how every bone must turn to reach a pose, including bent knees and elbows. */
export class PoseSolver {
  private readonly legs: Limb[];
  private readonly arms: Limb[];
  private readonly fingers: Finger[][];
  /** Direction each palm faces while the body stands at rest. */
  private readonly palms: Vector3[];
  private readonly euler = new Euler();
  private readonly matrix = new Matrix4();

  constructor(private readonly skeleton: HumanSkeleton) {
    this.legs = skeleton.legs.map(({ thigh, shin }) => ({
      upper: axes(thigh, FORWARD, new Matrix4()).transpose(),
      lower: axes(shin, FORWARD, new Matrix4()).transpose(),
    }));
    this.arms = SIDES.map((side) => {
      const upper = skeleton.rest(`${side}_forearm`).clone().sub(skeleton.rest(`${side}_upperarm`));
      const fore = skeleton.rest(`${side}_hand`).clone().sub(skeleton.rest(`${side}_forearm`));
      const hinge = upper.clone().cross(fore);
      return {
        upper: axes(upper, hinge, new Matrix4()).transpose(),
        lower: axes(fore, hinge, new Matrix4()).transpose(),
      };
    });
    this.palms = SIDES.map((side) => this.measurePalm(side));
    this.fingers = SIDES.map((side, i) => this.measureFingers(side, this.palms[i]));
  }

  private measurePalm(side: SideName): Vector3 {
    const { skeleton } = this;
    const hand = skeleton.rest(`${side}_hand`);
    const index = skeleton.rest(`${side}_finger21`);
    const palm = index.clone().sub(hand).cross(skeleton.rest(`${side}_finger51`).clone().sub(hand)).normalize();
    // The palm faces down and towards the body while the arms are held away.
    if (palm.dot(new Vector3(side === 'left' ? -1 : 1, -1, 0)) < 0) palm.negate();
    return palm;
  }

  private measureFingers(side: SideName, palm: Vector3): Finger[] {
    const { skeleton } = this;
    const index = skeleton.rest(`${side}_finger21`);
    return [1, 2, 3, 4, 5].map((finger) => {
      const names = [1, 2, 3].map((joint) => `${side}_finger${finger}${joint}`);
      const joints = names.map((name) => skeleton.rest(name));
      const isThumb = finger === 1;
      const hinges = joints.map((joint, i) => {
        const direction = (joints[i + 1] ?? joint).clone().sub(i < 2 ? joint : joints[1]).normalize();
        const towards = isThumb ? index.clone().sub(joint).add(palm.clone().multiplyScalar(0.03)) : palm;
        return direction.cross(towards).normalize();
      });
      return { bones: names.map((name) => skeleton.number(name)), hinges, isThumb };
    });
  }

  private lean({ pitch, yaw, roll }: Lean, out: Quaternion): Quaternion {
    return out.setFromEuler(this.euler.set(pitch, yaw, roll, 'YXZ'));
  }

  private setTurn(name: string, turn: Quaternion): Quaternion {
    return this.skeleton.turns[this.skeleton.number(name)].copy(turn);
  }

  /** The turn that takes a resting bone to a new direction. */
  private aim(rest: Matrix4, direction: Vector3, hint: Vector3): Quaternion {
    axes(direction, hint, this.matrix).multiply(rest);
    return new Quaternion().setFromRotationMatrix(this.matrix);
  }

  solve(pose: HumanPose): void {
    const { skeleton } = this;
    const pelvis = this.lean(pose.pelvis, new Quaternion());
    const chest = this.lean(pose.chest, new Quaternion());
    const head = this.lean({ pitch: -pose.head.pitch, yaw: pose.head.yaw, roll: pose.head.roll }, new Quaternion());
    this.setTurn('pelvis', pelvis);
    SPINE_SHARES.forEach((share, i) => this.setTurn(`spine${i + 1}`, pelvis.clone().slerp(chest, share)));
    this.setTurn('neck', chest.clone().slerp(head, 0.45));
    this.setTurn('head', head);
    SIDES.forEach((side, i) => this.turnArm(side, i, pose.arms[i], chest));

    // The hips lead; every other joint hangs on the one before it.
    const root = skeleton.places[0];
    root.copy(skeleton.bones[0].at).sub(skeleton.hipCentre).applyQuaternion(pelvis).add(pose.hips);
    SIDES.forEach((side, i) => this.turnLeg(side, i, pose.legs[i], pose, pelvis));
    for (let i = 1; i < skeleton.bones.length; i += 1) {
      const { parent, at } = skeleton.bones[i];
      skeleton.places[i]
        .copy(at)
        .sub(skeleton.bones[parent].at)
        .applyQuaternion(skeleton.turns[parent])
        .add(skeleton.places[parent]);
    }
  }

  private turnArm(side: SideName, index: number, arm: ArmPose, chest: Quaternion): void {
    const outward = index === 0 ? 1 : -1;
    const collar = chest.clone().multiply(this.lean({ pitch: 0, yaw: 0, roll: arm.shrug * outward }, new Quaternion()));
    this.setTurn(`${side}_clavicle`, collar);
    const hinge = arm.upper.clone().cross(arm.fore);
    const { upper, lower } = this.arms[index];
    const upperTurn = chest.clone().multiply(this.aim(upper, arm.upper, hinge));
    const foreTurn = chest.clone().multiply(this.aim(lower, arm.fore, hinge));
    // The shoulder blade follows a third of the way, which keeps the cloth smooth.
    this.setTurn(`${side}_shoulder`, collar.clone().slerp(upperTurn, 0.33));
    this.setTurn(`${side}_upperarm`, upperTurn);
    const twist = this.palmTwist(index, arm, chest, foreTurn);
    const twisted = TWIST_SHARES.map((share) =>
      new Quaternion().setFromAxisAngle(twist.axis, twist.angle * share).multiply(foreTurn),
    );
    this.setTurn(`${side}_forearm`, twisted[0]);
    this.setTurn(`${side}_wrist`, twisted[1]);
    const fingers = this.fingers[index];
    const bend = new Quaternion().setFromAxisAngle(fingers[2].hinges[0], arm.wrist);
    const hand = this.setTurn(`${side}_hand`, twisted[2].clone().multiply(bend));
    for (const { bones, hinges, isThumb } of fingers) {
      let turn = hand;
      bones.forEach((bone, joint) => {
        // A relaxed thumb lies beside the fingers; it only folds over them in a real fist.
        const full = isThumb ? [0.25, 0.4, 0.7][joint] * arm.fist : [1.35, 1.65, 1.1][joint];
        bend.setFromAxisAngle(hinges[joint], full * arm.fist);
        turn = this.skeleton.turns[bone].copy(turn).multiply(bend);
      });
    }
  }

  /**
   * How far the forearm must turn about itself so that the palm faces where the pose asks.
   * Without it, the palm would face wherever the bend of the elbow happens to leave it.
   */
  private palmTwist(index: number, arm: ArmPose, chest: Quaternion, foreTurn: Quaternion): { axis: Vector3; angle: number } {
    const axis = arm.fore.clone().normalize().applyQuaternion(chest);
    if (arm.palmHold <= 0.001) return { axis, angle: 0 };
    const now = this.palms[index].clone().applyQuaternion(foreTurn);
    const wanted = arm.palm.clone().applyQuaternion(chest);
    now.addScaledVector(axis, -now.dot(axis));
    wanted.addScaledVector(axis, -wanted.dot(axis));
    if (now.lengthSq() < 1e-6 || wanted.lengthSq() < 1e-6) return { axis, angle: 0 };
    const angle = Math.atan2(axis.dot(now.clone().cross(wanted)), now.dot(wanted));
    return { axis, angle: Math.max(-FOREARM_TWIST, Math.min(FOREARM_TWIST, angle)) * arm.palmHold };
  }

  private turnLeg(side: SideName, index: number, leg: LegPose, pose: HumanPose, pelvis: Quaternion): void {
    const { hip, thighLength, shinLength } = this.skeleton.legs[index];
    const from = hip.clone().sub(this.skeleton.hipCentre).applyQuaternion(pelvis).add(pose.hips);
    const way = leg.ankle.clone().sub(from);
    const longest = (thighLength + shinLength) * LONGEST_REACH;
    const distance = Math.min(longest, Math.max(0.25, way.length()));
    way.normalize();

    // The knee points where the foot and the hips point, turned outwards if asked.
    const outward = index === 0 ? 1 : -1;
    const direction = (leg.footYaw + pose.pelvis.yaw) / 2 + leg.kneeOut * outward;
    const knee = new Vector3(Math.sin(direction), 0, Math.cos(direction));
    // Lying down, "in front of the body" is no longer "ahead" but below.
    knee.applyAxisAngle(new Vector3(1, 0, 0), pose.pelvis.pitch);
    knee.addScaledVector(way, -knee.dot(way)).normalize();

    // Two sides of a triangle and the distance between hip and ankle give the bend.
    const along = (distance * distance + thighLength * thighLength - shinLength * shinLength) / (2 * distance);
    const aside = Math.sqrt(Math.max(0, thighLength * thighLength - along * along));
    const thigh = way.clone().multiplyScalar(along).addScaledVector(knee, aside);
    const shin = way.clone().multiplyScalar(distance).sub(thigh);
    const { upper, lower } = this.legs[index];
    this.setTurn(`${side}_thigh`, this.aim(upper, thigh, knee));
    this.setTurn(`${side}_shin`, this.aim(lower, shin, knee));

    const slope = new Quaternion().setFromUnitVectors(UP, leg.ground);
    const foot = slope.multiply(this.lean({ pitch: -leg.footPitch, yaw: leg.footYaw, roll: 0 }, new Quaternion()));
    this.setTurn(`${side}_foot`, foot);
    this.setTurn(`${side}_toes`, foot.multiply(this.lean({ pitch: -leg.toeBend, yaw: 0, roll: 0 }, new Quaternion())));
  }
}
