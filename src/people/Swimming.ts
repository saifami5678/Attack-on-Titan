import { Quaternion, Vector3 } from 'three';
import { DEGREES, smoothstep } from './Gait';
import type { HumanPose } from './HumanPose';
import type { HumanSkeleton } from './HumanSkeleton';

/** Height of the water surface above the "feet" of a swimmer, for a body 1.8 m tall. */
export const SWIMMING_DEPTH = 1.5;

type Direction = readonly [outward: number, up: number, forward: number];

/** Directions of upper arm and forearm through one breaststroke, measured from the chest. */
const STROKE: readonly { at: number; upper: Direction; fore: Direction; fist: number }[] = [
  { at: 0, upper: [0.12, 0.97, 0.2], fore: [-0.05, 0.99, 0.1], fist: 0.05 },
  { at: 0.22, upper: [0.14, 0.97, 0.16], fore: [0.02, 0.99, 0.06], fist: 0.05 },
  { at: 0.42, upper: [0.78, 0.6, 0.2], fore: [0.5, 0.62, 0.6], fist: 0.1 },
  { at: 0.58, upper: [0.86, -0.1, 0.42], fore: [0.05, 0.1, 0.99], fist: 0.12 },
  { at: 0.72, upper: [0.4, -0.55, 0.72], fore: [-0.42, 0.45, 0.78], fist: 0.2 },
  { at: 0.88, upper: [0.2, 0.5, 0.84], fore: [-0.12, 0.93, 0.34], fist: 0.1 },
  { at: 1, upper: [0.12, 0.97, 0.2], fore: [-0.05, 0.99, 0.1], fist: 0.05 },
];

/**
 * Ankles through the kick that goes with it, seen from the hips as shares of the leg:
 * outwards, down along the body and towards the back.
 */
const KICK: readonly { at: number; ankle: Direction; foot: number; knee: number }[] = [
  { at: 0, ankle: [0.08, 0.99, 0.02], foot: -62, knee: 0 },
  { at: 0.45, ankle: [0.08, 0.99, 0.02], foot: -62, knee: 0 },
  { at: 0.74, ankle: [0.14, 0.46, 0.3], foot: 5, knee: 0.75 },
  { at: 0.84, ankle: [0.46, 0.62, 0.16], foot: 25, knee: 0.6 },
  { at: 0.94, ankle: [0.3, 0.93, 0.04], foot: -30, knee: 0.2 },
  { at: 1, ankle: [0.08, 0.99, 0.02], foot: -62, knee: 0 },
];

/** The two keyframes around a moment and how far it lies between them, easing in and out. */
function between<T extends { at: number }>(frames: readonly T[], moment: number): [T, T, number] {
  let i = 0;
  while (i < frames.length - 2 && frames[i + 1].at < moment) i += 1;
  return [frames[i], frames[i + 1], smoothstep(frames[i].at, frames[i + 1].at, moment)];
}

const mixed = (a: Direction, b: Direction, share: number, side: number): Vector3 =>
  new Vector3((a[0] + (b[0] - a[0]) * share) * side, a[1] + (b[1] - a[1]) * share, a[2] + (b[2] - a[2]) * share);

/** Progress per second of the stroke at a swimming speed. */
export function strokeRate(speed: number): number {
  return 0.42 + 0.24 * Math.min(2, speed);
}

/**
 * Swimming at the surface: breaststroke while moving, treading water while staying put.
 * @param speed metres per second
 * @param phase position within the stroke, 0 to 1
 */
export function setSwimmingPose(
  pose: HumanPose,
  skeleton: HumanSkeleton,
  speed: number,
  phase: number,
  lookYaw: number,
  lookPitch: number,
): void {
  const size = skeleton.legLength / 0.86;
  const going = smoothstep(0.15, 0.7, speed);
  // The body rises a little to breathe whenever the arms pull.
  const breath = Math.sin(Math.PI * Math.min(1, Math.max(0, (phase - 0.3) / 0.5)));
  const tilt = (16 + (70 - breath * 17) * going) * DEGREES;
  pose.pelvis.pitch = tilt;
  pose.pelvis.yaw = 0;
  pose.pelvis.roll = 0;
  pose.chest.pitch = tilt - (4 + 16 * going * breath) * DEGREES;
  pose.chest.yaw = lookYaw * 0.15;
  pose.chest.roll = 0;
  pose.head.pitch = Math.max(-0.4, Math.min(0.5, lookPitch));
  pose.head.yaw = lookYaw;
  pose.head.roll = 0;

  // The neck stays at the surface and the body hangs from it.
  const trunk = skeleton.rest('neck').clone().sub(skeleton.hipCentre);
  trunk.applyAxisAngle(new Vector3(1, 0, 0), (pose.pelvis.pitch + pose.chest.pitch) / 2);
  const neck = new Vector3(0, (1.41 + breath * 0.05 * going) * size, 0.05 + 0.1 * going);
  pose.hips.copy(neck).sub(trunk);

  const [armA, armB, armShare] = between(STROKE, phase);
  const [legA, legB, legShare] = between(KICK, phase);
  const turn = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), tilt);
  const around = phase * Math.PI * 2;
  pose.arms.forEach((arm, i) => {
    const side = i === 0 ? 1 : -1;
    const upper = mixed(armA.upper, armB.upper, armShare, side);
    const fore = mixed(armA.fore, armB.fore, armShare, side);
    // Treading water, the forearms sweep out and in just below the surface.
    const sweep = Math.sin(around * 2);
    const restUpper = new Vector3(side * 0.62, -0.5, 0.48);
    const restFore = new Vector3(side * (0.15 + 0.55 * sweep), -0.02, 0.8);
    arm.upper.copy(restUpper.normalize()).lerp(upper.normalize(), going);
    arm.fore.copy(restFore.normalize()).lerp(fore.normalize(), going);
    arm.shrug = 0.25 * going * (1 - breath);
    arm.wrist = 0;
    arm.fist = 0.12 + (armA.fist + (armB.fist - armA.fist) * armShare) * going;
  });
  pose.legs.forEach((leg, i) => {
    const side = i === 0 ? 1 : -1;
    const length = skeleton.legLength;
    const kick = mixed(legA.ankle, legB.ankle, legShare, side).multiplyScalar(length);
    // The eggbeater kick of water polo players: both legs circle in turn.
    const circle = around * 2 + i * Math.PI;
    const tread = new Vector3(side * (0.2 + 0.1 * Math.cos(circle)), 0.72 + 0.1 * Math.sin(circle), 0.06 + 0.12 * Math.sin(circle)).multiplyScalar(length);
    const way = tread.lerp(kick, going);
    leg.ankle.set(way.x, -way.y, -way.z).applyQuaternion(turn).add(pose.hips);
    leg.ground.set(0, 1, 0);
    leg.footYaw = side * 0.12 * (1 + going);
    const pointed = legA.foot + (legB.foot - legA.foot) * legShare;
    leg.footPitch = -tilt + (-28 + (pointed + 28) * going) * DEGREES;
    leg.toeBend = 0;
    const apart = legA.knee + (legB.knee - legA.knee) * legShare;
    leg.kneeOut = 0.3 + (apart - 0.3) * going;
  });
}
