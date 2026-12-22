import { Euler, Matrix4, Quaternion, Vector3 } from 'three';
import {
  CLIP,
  CLIP_FRAMES,
  CLIP_SECONDS,
  FALL_BODY,
  FALL_KNEES,
  FALL_LYING,
  REACH_LOWEST,
  ROWS_PER_CLIP,
  ROWS_PER_FIGURE,
  ROWS_PER_TITAN,
  RUNNING_SPEED,
  TITAN_CLIP,
  TITAN_CLIP_SECONDS,
  TITAN_WALKING_SPEED,
  WALKING_SPEED,
  type Clip,
} from './Clips';
import type { GroundProbe } from './Footwork';
import { DEGREES, gaitAt, smoothstep } from './Gait';
import { HumanMotion, type MotionInput } from './HumanMotion';
import { setArm, type ArmPose, type HumanPose } from './HumanPose';
import { HumanSkeleton } from './HumanSkeleton';

/** The bones of a townsperson, plus one for what they carry. */
export const BONE_SLOTS = 59;
export const TOOL_SLOT = BONE_SLOTS - 1;
/** Each bone is stored as three rows of a matrix, four numbers each. */
export const FLOATS_PER_ROW = BONE_SLOTS * 12;

import type { Tool } from './Figures';
export type { Tool };

/** Townspeople and Titans have the same bones, but move in their own ways. */
export type BodyKind = 'townsperson' | 'titan';

/** What the movement of one figure depends on, in a form that can be sent to a worker. */
export interface FigureBody {
  kind: BodyKind;
  bones: { name: string; parent: number; at: number[] }[];
  eyes: number[];
  tool: Tool;
  elderly: boolean;
}

export interface BakedPoses {
  /** rowsPerFigure(kind) rows of FLOATS_PER_ROW numbers. */
  rows: Float32Array;
  /** Metres walked during one round of the walking movement. */
  stride: number;
  /** The same for the running movement, which only townspeople have; 0 for a Titan. */
  runStride: number;
}

/**
 * The movements of each kind, in the order of their numbers: walking and running at a
 * speed, the others standing in one place for a number of seconds per round.
 */
interface ClipPlan {
  clip: number;
  speed: number | null;
  seconds: number;
}
const PLANS: Readonly<Record<BodyKind, readonly ClipPlan[]>> = {
  townsperson: [
    { clip: CLIP.walk, speed: WALKING_SPEED, seconds: 1 },
    ...[CLIP.stand, CLIP.talk, CLIP.tend, CLIP.hoe].map((clip) => ({ clip, speed: null, seconds: CLIP_SECONDS[clip] })),
    { clip: CLIP.run, speed: RUNNING_SPEED, seconds: 1 },
  ],
  titan: [
    { clip: TITAN_CLIP.walk, speed: TITAN_WALKING_SPEED, seconds: 1 },
    { clip: TITAN_CLIP.stand, speed: null, seconds: TITAN_CLIP_SECONDS[TITAN_CLIP.stand] },
    { clip: TITAN_CLIP.reach, speed: null, seconds: TITAN_CLIP_SECONDS[TITAN_CLIP.reach] },
    { clip: TITAN_CLIP.fall, speed: null, seconds: TITAN_CLIP_SECONDS[TITAN_CLIP.fall] },
  ],
};

/**
 * How far a reaching Titan is bent down, 0 to 1, at a share of its reaching movement. Its
 * hips then lean forwards REACH_PELVIS and its chest REACH_CHEST more, and the hips sink
 * REACH_SINK (for a figure whose eyes are 1.63 m above the ground).
 */
export function reachBend(time: number): number {
  return smoothstep(0.04, REACH_LOWEST, time) * (1 - smoothstep(0.6, 0.97, time));
}
export const REACH_PELVIS = 22 * DEGREES;
export const REACH_CHEST = 32 * DEGREES;
export const REACH_SINK = 0.3;

export function rowsPerFigure(kind: BodyKind): number {
  return kind === 'titan' ? ROWS_PER_TITAN : ROWS_PER_FIGURE;
}

/**
 * Where a Titan's right fist is at the lowest point of reaching, in the body's own
 * directions (x left, y up, z forward), for a figure whose eyes are 1.63 m above the ground.
 */
export const REACH_HAND = { x: -0.2, y: 0.36, z: 0.6 } as const;

const UP = new Vector3(0, 1, 0);
const LEFT = new Vector3(1, 0, 0);
const FLAT: GroundProbe = () => ({ height: 0, normal: UP });
/** Seconds of movement before recording, so that it has settled into its rhythm. */
const WARM_UP = 2;
/** Steps calculated per picture while walking; the rhythm of the feet needs them. */
const WALKING_STEPS = 2;
/** Standing movements change slowly, so steps of about this many seconds are enough. */
const STILL_STEP = 1 / 20;

interface Grips {
  /** Bone number and resting place of the middle of each fist. */
  bones: [number, number];
  rest: [Vector3, Vector3];
}

/** Calculates every movement of one figure. */
export function bakePoses(figure: FigureBody): BakedPoses {
  const bones = figure.bones.map(({ name, parent, at }) => ({ name, parent, at: new Vector3().fromArray(at) }));
  if (bones.length !== TOOL_SLOT) throw new Error(`A townsperson needs ${TOOL_SLOT} bones, not ${bones.length}`);
  const skeleton = new HumanSkeleton(bones, new Vector3().fromArray(figure.eyes));
  const grip = (side: string): Vector3 =>
    skeleton.rest(`${side}_hand`).clone().lerp(skeleton.rest(`${side}_finger31`), 0.6);
  const grips: Grips = {
    bones: [skeleton.number('left_hand'), skeleton.number('right_hand')],
    rest: [grip('left'), grip('right')],
  };
  const baker = new Baker(skeleton, figure, grips);
  const plan = PLANS[figure.kind];
  const rows = new Float32Array(rowsPerFigure(figure.kind) * FLOATS_PER_ROW);
  let stride = 0;
  let runStride = 0;
  plan.forEach(({ clip, speed, seconds }, index) => {
    if (clip !== index) throw new Error('Movements must be planned in the order of their numbers');
    const samples = speed === null ? baker.still(clip, seconds) : baker.walk(clip, speed);
    if (speed !== null && clip === CLIP.walk) stride = baker.stride;
    else if (speed !== null) runStride = baker.stride;
    closeLoop(samples, rows, clip * ROWS_PER_CLIP);
  });
  return { rows, stride, runStride };
}

/**
 * Recorded two rounds of a movement; the first is blended into the second, so that the last
 * picture leads smoothly back to the first one.
 */
function closeLoop(samples: Float32Array[], rows: Float32Array, firstRow: number): void {
  for (let k = 0; k <= CLIP_FRAMES; k += 1) {
    const share = k / CLIP_FRAMES;
    const early = samples[k];
    const late = samples[CLIP_FRAMES + k];
    const at = (firstRow + k) * FLOATS_PER_ROW;
    for (let i = 0; i < FLOATS_PER_ROW; i += 1) rows[at + i] = late[i] + (early[i] - late[i]) * share;
  }
}

class Baker {
  private readonly motion: HumanMotion;
  private readonly input: MotionInput = {
    position: new Vector3(),
    velocity: new Vector3(),
    medium: 'ground',
    facing: 0,
    lookYaw: 0,
    lookPitch: 0,
    waterDepth: 0,
  };
  private clip: number = CLIP.walk;
  /** How far the movement has played, 0 to 1. */
  private time = 0;
  stride = 0;
  private readonly rotation = new Matrix4();
  private readonly point = new Vector3();
  private readonly hands = [new Vector3(), new Vector3()];

  constructor(
    private readonly skeleton: HumanSkeleton,
    private readonly figure: FigureBody,
    private readonly grips: Grips,
  ) {
    this.motion = new HumanMotion(skeleton);
    const reach = new Reach(skeleton);
    this.motion.adjust = (pose) =>
      figure.kind === 'titan'
        ? shapeTitan(pose, this.clip, this.time, figure, reach)
        : shapePose(pose, this.clip as Clip, this.time, figure, reach);
  }

  /** Two rounds of walking or running at a speed, starting as the left foot touches down. */
  walk(clip: number, speed: number): Float32Array[] {
    const { motion, input } = this;
    this.clip = clip;
    input.position.set(0, 0, 0);
    input.velocity.set(0, 0, -speed);
    motion.reset(input, FLAT);
    // Steps that fit a whole number of times into a round, so the pictures fall on them.
    const seconds = gaitAt(speed, this.skeleton.legLength).period / (CLIP_FRAMES * WALKING_STEPS);
    let rounds = 0;
    let elapsed = 0;
    let last = motion.footwork.phase;
    const step = (): void => {
      input.position.z -= speed * seconds;
      motion.update(seconds, input, FLAT);
      elapsed += seconds;
      const phase = motion.footwork.phase;
      rounds += (phase - last + 1) % 1;
      last = phase;
      this.time = rounds % 1;
    };
    while (elapsed < WARM_UP) step();
    const start = Math.ceil(rounds);
    while (rounds < start) step();
    const began = elapsed;
    const samples: Float32Array[] = [];
    for (let k = 0; k <= CLIP_FRAMES * 2; k += 1) {
      while (rounds < start + k / CLIP_FRAMES - 1e-6) step();
      samples.push(this.capture());
    }
    this.stride = (speed * (elapsed - began)) / 2;
    return samples;
  }

  /** Two rounds of a movement made while standing in one place, `period` seconds each. */
  still(clip: number, period: number): Float32Array[] {
    const { motion, input } = this;
    this.clip = clip;
    input.position.set(0, 0, 0);
    input.velocity.set(0, 0, 0);
    motion.reset(input, FLAT);
    const perFrame = Math.ceil(period / STILL_STEP / CLIP_FRAMES);
    const seconds = period / CLIP_FRAMES / perFrame;
    let steps = 0;
    const step = (): void => {
      steps += 1;
      this.time = (steps / (CLIP_FRAMES * perFrame)) % 1;
      motion.update(seconds, input, FLAT);
    };
    const warmUp = Math.ceil(WARM_UP / period) * CLIP_FRAMES * perFrame;
    while (steps < warmUp) step();
    const samples: Float32Array[] = [this.capture()];
    for (let k = 1; k <= CLIP_FRAMES * 2; k += 1) {
      for (let i = 0; i < perFrame; i += 1) step();
      samples.push(this.capture());
    }
    return samples;
  }

  /** The matrix of every bone, which carries a resting point to where it is now. */
  private capture(): Float32Array {
    const { skeleton, rotation } = this;
    const row = new Float32Array(FLOATS_PER_ROW);
    skeleton.bones.forEach(({ at }, i) => {
      rotation.makeRotationFromQuaternion(skeleton.turns[i]);
      const place = skeleton.places[i];
      this.point.copy(at).applyMatrix4(rotation);
      writeBone(row, i, rotation, place.x - this.point.x, place.y - this.point.y, place.z - this.point.z);
    });
    this.placeTool(row);
    return row;
  }

  /** Where the middle of a fist is now. */
  private hand(side: number): Vector3 {
    const { skeleton, grips } = this;
    const bone = grips.bones[side];
    return this.hands[side]
      .copy(grips.rest[side])
      .sub(skeleton.bones[bone].at)
      .applyQuaternion(skeleton.turns[bone])
      .add(skeleton.places[bone]);
  }

  /**
   * A tool stands along its own Y with the middle of its grip at 0, and its blade points
   * along its Z. Its bone holds it in the right hand, or in both hands while hoeing.
   */
  private placeTool(row: Float32Array): void {
    const { tool } = this.figure;
    const right = this.hand(1);
    const along = new Vector3();
    const blade = new Vector3();
    let held: number;
    if (tool === 'spear') {
      along.set(0, 1, 0.05).normalize();
      blade.set(0, 0, 1);
      held = -0.22;
    } else if (tool === 'hoe' && this.clip === CLIP.hoe) {
      along.copy(this.hand(0)).sub(right).normalize();
      blade.crossVectors(LEFT, along);
      held = -0.62;
    } else if (tool === 'hoe') {
      // Carried on the right shoulder, the blade hanging down behind the back.
      along.copy(shoulderTop(this.skeleton)).sub(right).normalize();
      blade.crossVectors(along, LEFT);
      held = -0.5;
    } else {
      writeBone(row, TOOL_SLOT, this.rotation.identity(), 0, 0, 0);
      return;
    }
    blade.sub(along.clone().multiplyScalar(blade.dot(along))).normalize();
    const across = new Vector3().crossVectors(along, blade);
    this.rotation.makeBasis(across, along, blade);
    const origin = right.clone().addScaledVector(along, -held);
    writeBone(row, TOOL_SLOT, this.rotation, origin.x, origin.y, origin.z);
  }
}

function writeBone(row: Float32Array, bone: number, rotation: Matrix4, x: number, y: number, z: number): void {
  const e = rotation.elements;
  const at = bone * 12;
  // Three.js keeps matrices column by column; each stored row is one row of the matrix.
  row.set([e[0], e[4], e[8], x, e[1], e[5], e[9], y, e[2], e[6], e[10], z], at);
}

const wave = (time: number, rounds: number, shift = 0): number => Math.sin((time * rounds + shift) * Math.PI * 2);

/** Where a hoe handle rests on the right shoulder. */
function shoulderTop(skeleton: HumanSkeleton): Vector3 {
  return skeleton.places[skeleton.number('right_upperarm')].clone().add(new Vector3(-0.02, 0.085, 0));
}

/** Bends arms so that the hands reach given points. */
class Reach {
  private readonly shoulders: number[];
  private readonly lengths: [number, number][];
  private readonly chest = new Quaternion();
  private readonly euler = new Euler();

  constructor(readonly skeleton: HumanSkeleton) {
    this.shoulders = ['left', 'right'].map((side) => skeleton.number(`${side}_upperarm`));
    this.lengths = ['left', 'right'].map((side) => {
      const shoulder = skeleton.rest(`${side}_upperarm`);
      const elbow = skeleton.rest(`${side}_forearm`);
      const wrist = skeleton.rest(`${side}_hand`);
      const fist = wrist.clone().lerp(skeleton.rest(`${side}_finger31`), 0.6);
      return [shoulder.distanceTo(elbow), elbow.distanceTo(wrist) + wrist.distanceTo(fist)];
    }) as [number, number][];
  }

  /**
   * Brings the middle of a fist to a point given in the body's own directions. Arms are
   * set as seen from the chest, and the shoulder is where the last pose left it, which a
   * sixtieth of a second later is close enough.
   * @param pole where the elbow should point
   */
  to(pose: HumanPose, index: number, target: Vector3, pole: Vector3): void {
    const { pitch, yaw, roll } = pose.chest;
    this.chest.setFromEuler(this.euler.set(pitch, yaw, roll, 'YXZ')).invert();
    const way = target.clone().sub(this.skeleton.places[this.shoulders[index]]).applyQuaternion(this.chest);
    const bend = pole.clone().applyQuaternion(this.chest);
    const [upper, fore] = this.lengths[index];
    const distance = Math.min(Math.max(way.length(), Math.abs(upper - fore) + 0.02), (upper + fore) * 0.985);
    way.normalize();
    bend.addScaledVector(way, -bend.dot(way)).normalize();
    const along = (distance * distance + upper * upper - fore * fore) / (2 * distance);
    const aside = Math.sqrt(Math.max(0, upper * upper - along * along));
    const elbow = way.clone().multiplyScalar(along).addScaledVector(bend, aside);
    const arm = pose.arms[index];
    arm.upper.copy(elbow).normalize();
    arm.fore.copy(way).multiplyScalar(distance).sub(elbow).normalize();
  }
}

/** Holds a spear upright beside the body. */
function holdSpear(arm: ArmPose): void {
  setArm(arm, -1, 14 * DEGREES, 13 * DEGREES, 74 * DEGREES, 0);
  arm.palm.set(1, 0, 0);
  arm.palmHold = 0.8;
  arm.fist = 0.95;
  arm.wrist = 0;
}

/** Holds a hoe on the shoulder, the hand in front of it. */
function carryHoe(pose: HumanPose, reach: Reach): void {
  const arm = pose.arms[1];
  const top = shoulderTop(reach.skeleton);
  reach.to(pose, 1, top.add(new Vector3(-0.02, -0.17, 0.27)), new Vector3(-0.35, -1, -0.1));
  arm.palm.set(0.5, 0, -0.85).normalize();
  arm.palmHold = 0.6;
  arm.fist = 0.95;
  arm.wrist = 0;
}

/** Lift, strike, and pull the soil back towards the feet, both hands on the handle. */
function hoe(pose: HumanPose, time: number, figure: FigureBody, reach: Reach): void {
  const raise = smoothstep(0, 0.42, time) * (1 - smoothstep(0.45, 0.58, time));
  const pull = smoothstep(0.6, 0.85, time) * (1 - smoothstep(0.85, 1, time));
  pose.chest.pitch += (24 - 14 * raise + 6 * pull) * DEGREES;
  pose.pelvis.pitch += (10 - 4 * raise) * DEGREES;
  pose.head.pitch += (-30 + 12 * raise) * DEGREES;
  pose.hips.y -= 0.03;
  if (figure.tool !== 'hoe') return;
  const size = figure.eyes[1] / 1.63;
  const angle = (-40 + 95 * raise - 6 * pull) * DEGREES;
  const handle = new Vector3(0, Math.sin(angle), Math.cos(angle));
  const upper = new Vector3(-0.05, 0.98, 0.3)
    .lerp(new Vector3(-0.06, 1.18, 0.2), raise)
    .add(new Vector3(0, -0.06, -0.1).multiplyScalar(pull))
    .multiplyScalar(size);
  reach.to(pose, 1, upper, new Vector3(-0.7, -0.5, -0.4));
  reach.to(pose, 0, upper.clone().addScaledVector(handle, 0.38), new Vector3(0.7, -0.5, -0.4));
  for (const arm of pose.arms) {
    arm.fist = 0.95;
    arm.palmHold = 0;
    arm.wrist = 0;
  }
}

/**
 * A Titan's bearing: unhurried and heavy, the head a little forward. Standing, it breathes,
 * sways and tilts its head as if listening; reaching, it bends at the hips and knees and
 * stretches out its right hand to the ground in front of it.
 */
function shapeTitan(pose: HumanPose, clip: number, time: number, figure: FigureBody, reach: Reach): void {
  const size = figure.eyes[1] / 1.63;
  if (figure.elderly) {
    pose.chest.pitch += 8 * DEGREES;
    pose.head.pitch += 5 * DEGREES;
  }
  pose.chest.pitch += 4 * DEGREES;
  pose.head.pitch -= 3 * DEGREES;
  if (clip === TITAN_CLIP.stand) {
    pose.chest.pitch += 1.5 * DEGREES * wave(time, 2);
    pose.chest.roll += 2 * DEGREES * wave(time, 1, 0.2);
    pose.chest.yaw += 4 * DEGREES * wave(time, 1, 0.55);
    pose.head.roll += 8 * DEGREES * wave(time, 1, 0.6);
    pose.head.yaw += 12 * DEGREES * wave(time, 1, 0.35);
  } else if (clip === TITAN_CLIP.reach) {
    const down = reachBend(time);
    pose.pelvis.pitch += REACH_PELVIS * down;
    pose.chest.pitch += REACH_CHEST * down;
    pose.head.pitch += -16 * DEGREES * down;
    pose.hips.y -= REACH_SINK * size * down;
    const hanging = new Vector3(-0.2, 0.78, 0.12);
    const lowest = new Vector3(REACH_HAND.x, REACH_HAND.y, REACH_HAND.z);
    const target = hanging.lerp(lowest, down).multiplyScalar(size);
    reach.to(pose, 1, target, new Vector3(-0.8, 0.2, -0.6));
    const arm = pose.arms[1];
    arm.fist = 0.15 + 0.15 * down;
    arm.palmHold = 0;
    arm.wrist = 0;
  } else if (clip === TITAN_CLIP.fall) {
    shapeFall(pose, time, size);
  }
}

/**
 * A defeated Titan: the knees give way and it sinks onto them, slumped, then it tips forwards
 * and comes to lie on its front, the face turned aside. No more than a body going limp.
 * The pelvis, chest and head each turn from upright, not from the bone they hang on.
 */
function shapeFall(pose: HumanPose, time: number, size: number): void {
  const t = Math.min(time, FALL_LYING);
  const knees = smoothstep(0, FALL_KNEES, t);
  const over = smoothstep(FALL_KNEES + 0.06, FALL_BODY, t);
  const blend = (now: number, kneeling: number, lying: number): number => now + (kneeling - now) * knees + (lying - kneeling) * over;
  // Kneeling, the thighs stand upright on the knees; then the hips go forwards over the knees,
  // which stay where they are, and the legs come to lie stretched out behind.
  pose.hips.y = blend(pose.hips.y, 0.5 * size, 0.15 * size);
  pose.hips.z = blend(pose.hips.z, 0, 0.42 * size);
  pose.legs.forEach((leg, i) => {
    const side = i === 0 ? 1 : -1;
    // The tops of the feet come to lie on the ground behind; while they turn, the ankles lift
    // a little so that the toes stay above it.
    const kneel = new Vector3(side * 0.13 * size, 0.08 * size, -0.4 * size);
    const stretched = new Vector3(side * 0.17 * size, 0.07 * size, -0.47 * size);
    leg.ankle.lerp(kneel, knees).lerp(stretched, over);
    leg.ankle.y += 0.09 * size * Math.sin(Math.PI * knees);
    leg.footPitch = -150 * DEGREES * knees;
    leg.toeBend = 0;
    leg.kneeOut = 0.15 * knees;
  });
  // Slumped on the knees, then flat on the front, the chest a little lower than the hips.
  pose.pelvis.pitch = blend(pose.pelvis.pitch, 10 * DEGREES, 82 * DEGREES);
  pose.chest.pitch = blend(pose.chest.pitch, 34 * DEGREES, 96 * DEGREES);
  pose.chest.roll = blend(pose.chest.roll, 0, 7 * DEGREES);
  pose.pelvis.roll = blend(pose.pelvis.roll, 0, 3 * DEGREES);
  // The head hangs forwards, then rests on one cheek: turned about the neck, then tipped over.
  const tipped = blend(-pose.head.pitch, 52 * DEGREES, 92 * DEGREES);
  const turned = 70 * DEGREES * over;
  const head = new Euler().setFromQuaternion(
    new Quaternion()
      .setFromAxisAngle(new Vector3(1, 0, 0), tipped)
      .multiply(new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), turned)),
    'YXZ',
  );
  pose.head.pitch = -head.x;
  pose.head.yaw = head.y;
  pose.head.roll = head.z;
  pose.arms.forEach((arm, i) => {
    const side = i === 0 ? 1 : -1;
    // Hanging limp while kneeling; lying, along the body and a little out from it.
    setArm(arm, side, (4 - 10 * over) * DEGREES, (6 + 24 * over) * DEGREES, (12 + 14 * over) * DEGREES, 0);
    arm.fist = 0.2;
    arm.palmHold = 0;
    arm.wrist = 0;
  });
}

/** Changes the walking or standing pose that HumanMotion calculated into talking, working and so on. */
function shapePose(pose: HumanPose, clip: Clip, time: number, figure: FigureBody, reach: Reach): void {
  const { tool } = figure;
  if (figure.elderly) {
    // A rounded back and a head held up to look ahead.
    pose.chest.pitch += 9 * DEGREES;
    pose.pelvis.pitch += 3 * DEGREES;
    pose.head.pitch += 6 * DEGREES;
    pose.hips.y -= 0.015;
  }
  if (clip === CLIP.talk) {
    // The free hand moves with the words; the other one now and then joins in.
    const speaking = tool ? 0 : 1;
    const other = 1 - speaking;
    const side = speaking === 0 ? 1 : -1;
    const lift = Math.max(0, wave(time, 1, 0.15)) ** 2;
    const arm = pose.arms[speaking];
    setArm(
      arm,
      side,
      (22 + 10 * wave(time, 2) + 6 * wave(time, 5, 0.3)) * DEGREES,
      (14 + 4 * wave(time, 3)) * DEGREES,
      (70 + 18 * wave(time, 4, 0.2)) * DEGREES,
      0.25,
    );
    arm.palm.set(-side * 0.4, 0.75, 0.2).normalize();
    arm.palmHold = 0.7;
    arm.fist = 0.25;
    if (!tool) {
      const free = pose.arms[other];
      setArm(free, -side, (4 + 26 * lift) * DEGREES, 10 * DEGREES, (18 + 55 * lift) * DEGREES, 0.2);
      free.palm.set(side * 0.4, 0.4 * lift, 0.2).normalize();
      free.palmHold = 0.5 * lift;
    }
    pose.head.pitch += 4 * DEGREES * wave(time, 3);
    pose.head.yaw += 7 * DEGREES * wave(time, 1, 0.4);
    pose.chest.yaw += 4 * DEGREES * wave(time, 1, 0.1);
  } else if (clip === CLIP.tend) {
    // Working with both hands at a counter or a barrel, eyes on the work.
    pose.arms.forEach((arm, i) => {
      const side = i === 0 ? 1 : -1;
      setArm(
        arm,
        side,
        (38 + 8 * wave(time, 2, i * 0.5)) * DEGREES,
        8 * DEGREES,
        (62 + 14 * wave(time, 3, i * 0.37)) * DEGREES,
        0.5,
      );
      arm.palm.set(-side * 0.3, -1, 0.1).normalize();
      arm.palmHold = 0.6;
      arm.fist = 0.45;
    });
    pose.chest.pitch += 14 * DEGREES;
    pose.pelvis.pitch += 4 * DEGREES;
    pose.head.pitch += (-28 + 3 * wave(time, 1)) * DEGREES;
    pose.head.yaw += 6 * DEGREES * wave(time, 1, 0.2);
  } else if (clip === CLIP.hoe) {
    hoe(pose, time, figure, reach);
  }
  if (tool === 'spear') holdSpear(pose.arms[1]);
  else if (tool === 'hoe' && clip !== CLIP.hoe && clip !== CLIP.tend) carryHoe(pose, reach);
}
