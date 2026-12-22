import { Vector3 } from 'three';
import { smoothstep } from '../people/Gait';
import type { ArmPose, HumanPose } from '../people/HumanPose';

/*
 * Two knives, one in each hand, that slash in turn. A slash lifts the knife out to the side,
 * sweeps it forwards and across the body, and lets the arm come back. Halfway through, the
 * blade passes through the space in front of the wearer: that is when it cuts.
 */

/** Seconds of one slash, from lifting the knife to the arm being back. */
export const SLASH_SECONDS = 0.42;
/** Share of a slash at which the blade passes in front of the wearer and cuts. */
export const STRIKE_AT = 0.45;
/** A new slash may start once the one before has come this far; one asked for earlier waits. */
const NEXT_FROM = 0.62;
/** Metres in front of the shoulders that the blade reaches at the moment it cuts. */
export const BLADE_REACH = 0.95;

export type Hand = 0 | 1;

/** Directions of the slashing arm, from the chest (X left, Y up, Z forwards), for the left arm. */
const LIFTED = { upper: new Vector3(0.75, 0.55, -0.15), fore: new Vector3(0.1, 0.8, 0.55) };
const STRIKING = { upper: new Vector3(0.15, 0.1, 1), fore: new Vector3(-0.25, -0.05, 1) };
const THROUGH = { upper: new Vector3(-0.3, -0.45, 0.8), fore: new Vector3(-0.75, -0.4, 0.4) };
/** The other arm keeps its knife low and in front. */
const GUARD = { upper: new Vector3(0.3, -0.9, 0.15), fore: new Vector3(0.1, -0.25, 1) };

const mirrored = (direction: Vector3, side: number, out: Vector3): Vector3 => out.set(direction.x * side, direction.y, direction.z);

export class Knives {
  /** The hand that slashes now, or that slashed last. */
  hand: Hand = 0;
  /** A slash starts. */
  onSwing: ((hand: Hand) => void) | null = null;
  /** The blade passes in front of the wearer: whatever is there is cut. */
  onStrike: ((hand: Hand) => void) | null = null;
  /** Seconds since the slash began; Infinity when none has. */
  private since = Infinity;
  private waiting = false;
  private readonly upper = new Vector3();
  private readonly fore = new Vector3();
  private readonly guardUpper = new Vector3();
  private readonly guardFore = new Vector3();

  /** Share of the slash done, 0 to 1, or null while the knives are still. */
  get phase(): number | null {
    return this.since < SLASH_SECONDS ? this.since / SLASH_SECONDS : null;
  }

  /** Slashes with the other hand now, or as soon as the slash under way allows. */
  slash(): void {
    if ((this.phase ?? 1) >= NEXT_FROM) this.begin();
    else this.waiting = true;
  }

  /** Puts the knives still at once, as when the wearer is moved somewhere else. */
  stop(): void {
    this.since = Infinity;
    this.waiting = false;
  }

  private begin(): void {
    this.hand = this.hand === 0 ? 1 : 0;
    this.since = 0;
    this.waiting = false;
    this.onSwing?.(this.hand);
  }

  /** Moves the slash on. Call once per fixed step. */
  step(seconds: number): void {
    const before = this.since;
    this.since += seconds;
    if (before < STRIKE_AT * SLASH_SECONDS && this.since >= STRIKE_AT * SLASH_SECONDS) this.onStrike?.(this.hand);
    if (this.waiting && this.since >= NEXT_FROM * SLASH_SECONDS) this.begin();
  }

  /** Changes the arms of a pose to hold the knives, and to slash. */
  shape(pose: HumanPose): void {
    for (const arm of pose.arms) {
      // Fingers closed round the handles.
      arm.fist = Math.max(arm.fist, 0.88);
    }
    const t = this.phase;
    if (t === null) return;
    const side = this.hand === 0 ? 1 : -1;
    const weight = smoothstep(0, 0.16, t) * (1 - smoothstep(0.68, 1, t));
    const { upper, fore, guardUpper, guardFore } = this;
    if (t < 0.28) {
      mirrored(LIFTED.upper, side, upper);
      mirrored(LIFTED.fore, side, fore);
    } else if (t < STRIKE_AT) {
      const share = smoothstep(0.28, STRIKE_AT, t);
      upper.lerpVectors(LIFTED.upper, STRIKING.upper, share);
      fore.lerpVectors(LIFTED.fore, STRIKING.fore, share);
      mirrored(upper, side, upper);
      mirrored(fore, side, fore);
    } else {
      const share = smoothstep(STRIKE_AT, 0.66, t);
      upper.lerpVectors(STRIKING.upper, THROUGH.upper, share);
      fore.lerpVectors(STRIKING.fore, THROUGH.fore, share);
      mirrored(upper, side, upper);
      mirrored(fore, side, fore);
    }
    const slashing = pose.arms[this.hand];
    bendTowards(slashing, upper, fore, weight);
    const guarding = pose.arms[this.hand === 0 ? 1 : 0];
    bendTowards(guarding, mirrored(GUARD.upper, -side, guardUpper), mirrored(GUARD.fore, -side, guardFore), 0.6 * weight);
    // The body turns into the slash: towards the knife as it is lifted, then after it.
    const twist = t < 0.3 ? smoothstep(0, 0.3, t) * 0.22 : 0.22 - 0.6 * smoothstep(0.3, 0.66, t);
    pose.chest.yaw += side * twist * weight;
    pose.chest.pitch += 0.12 * weight * smoothstep(0.3, 0.6, t);
  }
}

function bendTowards(arm: ArmPose, upper: Vector3, fore: Vector3, share: number): void {
  if (share <= 0) return;
  arm.upper.normalize().lerp(upper.normalize(), share);
  arm.fore.normalize().lerp(fore.normalize(), share);
  arm.palmHold *= 1 - share;
}
