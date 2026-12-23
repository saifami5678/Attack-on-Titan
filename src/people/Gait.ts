/**
 * Numbers that describe how people walk and run, taken from the usual findings of gait
 * laboratories: step length and foot contact at each speed, and how the foot rolls.
 */
const DEGREES = Math.PI / 180;
/** Leg length, hip to ankle, of the people these numbers were measured on. */
const MEASURED_LEG = 0.86;

/** Values at certain moments, joined by a smooth line. */
export type Curve = readonly (readonly [moment: number, value: number])[];

export function sampleCurve(curve: Curve, moment: number): number {
  const last = curve.length - 1;
  if (moment <= curve[0][0]) return curve[0][1];
  if (moment >= curve[last][0]) return curve[last][1];
  let i = 0;
  while (curve[i + 1][0] < moment) i += 1;
  const slope = (at: number): number => {
    const before = curve[Math.max(0, at - 1)];
    const after = curve[Math.min(last, at + 1)];
    return (after[1] - before[1]) / (after[0] - before[0]);
  };
  const [t0, v0] = curve[i];
  const [t1, v1] = curve[i + 1];
  const span = t1 - t0;
  const t = (moment - t0) / span;
  const t2 = t * t;
  const t3 = t2 * t;
  return (
    v0 * (2 * t3 - 3 * t2 + 1) +
    slope(i) * span * (t3 - 2 * t2 + t) +
    v1 * (3 * t2 - 2 * t3) +
    slope(i + 1) * span * (t3 - t2)
  );
}

export function smoothstep(from: number, to: number, value: number): number {
  const t = Math.min(1, Math.max(0, (value - from) / (to - from)));
  return t * t * (3 - 2 * t);
}

export interface Gait {
  speed: number;
  /** 0 walking, 1 running. */
  run: number;
  /** Metres travelled between two steps of the same foot. */
  stride: number;
  /** Seconds between two steps of the same foot. */
  period: number;
  /** Share of that time during which the foot stands on the ground. */
  contact: number;
  /** Rise of the ground in the direction of travel, metres per metre; negative going down. */
  grade: number;
}

/**
 * People shorten their steps on slopes and stairs, more going up than going down, and keep
 * their speed by stepping more often. On a staircase a step is about as long as one stair.
 */
export function strideOnSlope(grade: number): number {
  const steep = Math.min(1.2, Math.abs(grade));
  return grade > 0 ? 1 / (1 + 1.2 * steep + 3 * steep * steep) : 1 / (1 + 0.8 * steep + 2.5 * steep * steep);
}

/** Below this speed the body stands and only shuffles its feet. */
export const STANDING_SPEED = 0.2;
/** Usual height of one stair. */
const STAIR_RISE = 0.185;
/** Most steps per second on stairs before people take two stairs at a time. */
const STAIRS_PER_SECOND = 4.2;

/**
 * Ground this steep is a staircase rather than a hillside: people climb or go down one stair
 * with each step, or two when they hurry, instead of the short steps of a steep hill, which
 * would put both feet on the same stair now and then.
 */
function stepOnStairs(step: number, speed: number, grade: number): number {
  const steep = smoothstep(0.5, 0.65, Math.abs(grade));
  if (steep === 0) return step;
  const tread = STAIR_RISE / Math.abs(grade);
  const stairs = speed > STAIRS_PER_SECOND * tread ? 2 : 1;
  return step + (tread * stairs - step) * steep;
}

export function gaitAt(speed: number, legLength: number, grade = 0): Gait {
  const size = legLength / MEASURED_LEG;
  // Short legs change from a walk into a run earlier.
  const pace = speed / Math.sqrt(size);
  const run = smoothstep(1.95, 2.45, pace);
  const walkingStep = 0.3 + 0.3 * pace;
  const runningStep = 0.25 + 0.305 * pace;
  const onSlope = (walkingStep + (runningStep - walkingStep) * run) * size * strideOnSlope(grade);
  const step = stepOnStairs(onSlope, speed, grade);
  const walkingContact = 0.665 - 0.032 * Math.min(2.2, pace);
  const runningContact = 0.44 - 0.032 * Math.min(7, pace);
  return {
    speed,
    run,
    stride: step * 2,
    period: (step * 2) / Math.max(STANDING_SPEED, speed),
    contact: walkingContact + (runningContact - walkingContact) * run,
    grade,
  };
}

/** Share of the distance covered during contact for which the foot is ahead of the hips. */
export const AHEAD = 0.37;

/** Angle of the foot while it stands, from first touch (0) to push-off (1). Toes up is positive. */
const WALKING_STANCE: Curve = [[0, 19], [0.06, 9], [0.13, 0], [0.4, 0], [0.56, -4], [0.75, -16], [0.9, -37], [1, -56]];
const RUNNING_STANCE: Curve = [[0, 7], [0.12, 0], [0.4, 0], [0.6, -14], [0.8, -36], [1, -62]];
/** The same while it swings forwards, from push-off (0) to the next touch (1). */
const WALKING_SWING: Curve = [[0, -56], [0.18, -46], [0.4, -13], [0.6, 2], [0.8, 13], [1, 19]];
const RUNNING_SWING: Curve = [[0, -62], [0.2, -78], [0.42, -62], [0.65, -14], [0.85, 6], [1, 7]];

const mix = (a: number, b: number, share: number): number => a + (b - a) * share;

export function stanceAngle({ run }: Gait, progress: number): number {
  return mix(sampleCurve(WALKING_STANCE, progress), sampleCurve(RUNNING_STANCE, progress), run) * DEGREES;
}

export function swingAngle({ run }: Gait, progress: number): number {
  return mix(sampleCurve(WALKING_SWING, progress), sampleCurve(RUNNING_SWING, progress), run) * DEGREES;
}

/** Metres by which a swinging ankle rises above the straight line from step to step. */
const WALKING_LIFT: Curve = [[0, 0], [0.15, 0.03], [0.35, 0.045], [0.6, 0.02], [0.8, 0.018], [1, 0]];
const RUNNING_LIFT: Curve = [[0, 0], [0.15, 0.19], [0.36, 0.42], [0.58, 0.3], [0.8, 0.1], [1, 0]];

export function swingLift({ run, speed }: Gait, progress: number): number {
  const walk = sampleCurve(WALKING_LIFT, progress) * Math.min(1.3, 0.55 + speed * 0.35);
  const running = sampleCurve(RUNNING_LIFT, progress) * Math.min(1.15, Math.max(0.3, speed / 5.2));
  return mix(walk, running, run);
}

/**
 * How far a swinging foot has travelled between its two steps. A runner's foot leaves the
 * ground slowly and is still moving forwards when it lands, a little slower than the body:
 * it does not reach far ahead and wait there with a straight leg.
 */
export function swingTravel({ run }: Gait, progress: number): number {
  const p = progress;
  const smooth = p * p * (3 - 2 * p);
  const walking = mix(p, smooth, 0.62);
  // Starts at a tenth of the average speed and lands at half of it.
  const running = smooth + 0.1 * (p * p * p - 2 * p * p + p) + 0.5 * (p * p * p - p * p);
  return mix(walking, running, run);
}

/**
 * The least a swinging knee bends, in degrees, from push-off (0) to the next touch (1), from
 * the usual findings of gait laboratories. Runners fold the leg under the body as soon as
 * the foot leaves the ground and keep the knee bent while reaching for the next step;
 * walkers bend it to clear the ground. A leg that locks straight in the air looks wooden.
 */
const WALKING_FOLD: Curve = [[0, 20], [0.08, 42], [0.2, 56], [0.32, 58], [0.45, 45], [0.6, 25], [0.75, 8], [1, 0]];
const RUNNING_FOLD: Curve = [[0, 15], [0.07, 50], [0.18, 85], [0.3, 108], [0.45, 112], [0.6, 85], [0.73, 52], [0.86, 30], [0.95, 24], [1, 20]];

export function swingFold({ run }: Gait, progress: number): number {
  return Math.max(0, mix(sampleCurve(WALKING_FOLD, progress), sampleCurve(RUNNING_FOLD, progress), run)) * DEGREES;
}

export { DEGREES };
