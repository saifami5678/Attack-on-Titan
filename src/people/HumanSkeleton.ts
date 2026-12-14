import { Quaternion, Vector3 } from 'three';

/**
 * Directions in this folder are those of the body itself: X to its left, Y up and
 * Z forwards. Distances are metres and the soles of the feet rest at height 0.
 */
export interface RestBone {
  name: string;
  /** Number of the bone this one hangs on, or -1. Parents always come first. */
  parent: number;
  /** Where the bone's joint is while the body stands with its arms held away. */
  at: Vector3;
}

export const SIDES = ['left', 'right'] as const;
export type SideName = (typeof SIDES)[number];

export interface LegMeasures {
  hip: Vector3;
  thigh: Vector3;
  shin: Vector3;
  thighLength: number;
  shinLength: number;
  /** Height of the ankle above the sole, and how far the ball of the foot lies in front of it. */
  ankleHeight: number;
  ballDistance: number;
}

/** The bones of one person: how they rest, and how they are turned right now. */
export class HumanSkeleton {
  /** Turn of each bone away from its resting direction, as seen from the whole body. */
  readonly turns: Quaternion[];
  /** Where each joint is right now. */
  readonly places: Vector3[];
  readonly legs: readonly [LegMeasures, LegMeasures];
  /** Midway between the two hip joints, at rest. */
  readonly hipCentre: Vector3;
  private readonly numbers = new Map<string, number>();

  /** @param eyes midway between the eyes, at rest */
  constructor(
    readonly bones: readonly RestBone[],
    readonly eyes: Vector3,
  ) {
    bones.forEach(({ name, parent }, i) => {
      if (parent >= i) throw new Error(`Bone ${name} comes before the bone it hangs on`);
      this.numbers.set(name, i);
    });
    this.turns = bones.map(() => new Quaternion());
    this.places = bones.map(({ at }) => at.clone());
    this.legs = [this.measureLeg('left'), this.measureLeg('right')];
    this.hipCentre = this.legs[0].hip.clone().add(this.legs[1].hip).multiplyScalar(0.5);
  }

  number(name: string): number {
    const number = this.numbers.get(name);
    if (number === undefined) throw new Error(`This body has no bone called "${name}"`);
    return number;
  }

  rest(name: string): Readonly<Vector3> {
    return this.bones[this.number(name)].at;
  }

  /** Straight-line length of a whole leg from hip to ankle. */
  get legLength(): number {
    return this.legs[0].thighLength + this.legs[0].shinLength;
  }

  private measureLeg(side: SideName): LegMeasures {
    const hip = this.rest(`${side}_thigh`);
    const knee = this.rest(`${side}_shin`);
    const ankle = this.rest(`${side}_foot`);
    const ball = this.rest(`${side}_toes`);
    return {
      hip: hip.clone(),
      thigh: knee.clone().sub(hip).normalize(),
      shin: ankle.clone().sub(knee).normalize(),
      thighLength: knee.distanceTo(hip),
      shinLength: ankle.distanceTo(knee),
      ankleHeight: ankle.y,
      ballDistance: ball.z - ankle.z,
    };
  }
}
