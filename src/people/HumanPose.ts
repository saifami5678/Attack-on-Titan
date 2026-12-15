import { Vector3 } from 'three';

/** Turns in radians. Pitch leans forwards, yaw turns left and roll lifts the left side. */
export interface Lean {
  pitch: number;
  yaw: number;
  roll: number;
}

export interface LegPose {
  /** Where the ankle should be. The knee follows from that. */
  ankle: Vector3;
  /** Direction of the foot, and how far its toes point up. */
  footYaw: number;
  footPitch: number;
  /** How far the toes bend up from the rest of the foot. */
  toeBend: number;
  /** Turns the knee outwards. */
  kneeOut: number;
  /** Direction the ground faces where the foot stands. */
  ground: Vector3;
}

export interface ArmPose {
  /** Directions of the upper arm and forearm, measured from the chest. Need not have length 1. */
  upper: Vector3;
  fore: Vector3;
  /** Lifts the collar bone. */
  shrug: number;
  /** Bends the hand towards its palm. */
  wrist: number;
  /** 0 is a flat hand, 1 a fist. */
  fist: number;
  /** Direction the palm should face, seen from the chest... */
  palm: Vector3;
  /** ...and how firmly the forearm turns to make it so, 0 to 1. */
  palmHold: number;
}

export type Pair<T> = readonly [left: T, right: T];

const numbers = (from: number, to: number, share: number): number => from + (to - from) * share;

/** What a body is doing at one moment, in terms a person would use rather than bone by bone. */
export class HumanPose {
  /** Midway between the hip joints. */
  readonly hips = new Vector3(0, 0.95, 0);
  readonly pelvis: Lean = { pitch: 0, yaw: 0, roll: 0 };
  readonly chest: Lean = { pitch: 0, yaw: 0, roll: 0 };
  /** Where the face points. Positive pitch looks up. */
  readonly head: Lean = { pitch: 0, yaw: 0, roll: 0 };
  readonly legs: Pair<LegPose> = [createLeg(1), createLeg(-1)];
  readonly arms: Pair<ArmPose> = [createArm(1), createArm(-1)];

  /** Moves this pose a share of the way towards another one. */
  blend(other: HumanPose, share: number): void {
    if (share <= 0) return;
    this.hips.lerp(other.hips, share);
    for (const part of ['pelvis', 'chest', 'head'] as const) {
      for (const angle of ['pitch', 'yaw', 'roll'] as const) {
        this[part][angle] = numbers(this[part][angle], other[part][angle], share);
      }
    }
    this.legs.forEach((leg, i) => {
      const target = other.legs[i];
      leg.ankle.lerp(target.ankle, share);
      leg.ground.lerp(target.ground, share).normalize();
      leg.footYaw = numbers(leg.footYaw, target.footYaw, share);
      leg.footPitch = numbers(leg.footPitch, target.footPitch, share);
      leg.toeBend = numbers(leg.toeBend, target.toeBend, share);
      leg.kneeOut = numbers(leg.kneeOut, target.kneeOut, share);
    });
    this.arms.forEach((arm, i) => {
      const target = other.arms[i];
      arm.upper.normalize().lerp(target.upper, share);
      arm.fore.normalize().lerp(target.fore, share);
      arm.shrug = numbers(arm.shrug, target.shrug, share);
      arm.wrist = numbers(arm.wrist, target.wrist, share);
      arm.fist = numbers(arm.fist, target.fist, share);
      arm.palm.lerp(target.palm, share).normalize();
      arm.palmHold = numbers(arm.palmHold, target.palmHold, share);
    });
  }
}

function createLeg(side: number): LegPose {
  return {
    ankle: new Vector3(side * 0.1, 0.09, 0),
    footYaw: 0,
    footPitch: 0,
    toeBend: 0,
    kneeOut: 0,
    ground: new Vector3(0, 1, 0),
  };
}

function createArm(side: number): ArmPose {
  return {
    upper: new Vector3(side * 0.15, -1, 0),
    fore: new Vector3(side * 0.1, -1, 0.25),
    shrug: 0,
    wrist: 0,
    fist: 0.3,
    palm: new Vector3(-side, 0, -0.3).normalize(),
    palmHold: 0,
  };
}

/**
 * Sets an arm the way gait studies describe it, in radians.
 * @param side 1 for the left arm, -1 for the right
 * @param swing how far the upper arm points forwards
 * @param spread how far it is held away from the body
 * @param elbow 0 for a straight arm
 * @param inward how much the forearm points across the body
 */
export function setArm(arm: ArmPose, side: number, swing: number, spread: number, elbow: number, inward: number): void {
  // A completely straight arm would have no clear direction in which the elbow points.
  const bend = Math.max(0.12, elbow);
  arm.upper.set(side * Math.sin(spread), -Math.cos(spread) * Math.cos(swing), Math.cos(spread) * Math.sin(swing));
  const across = Math.sin(spread) - Math.sin(bend) * inward;
  arm.fore.set(side * across, -Math.cos(swing + bend), Math.sin(swing + bend)).normalize();
}
