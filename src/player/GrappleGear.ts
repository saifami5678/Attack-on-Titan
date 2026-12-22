import { Vector3 } from 'three';
import { GRAVITY } from '../physics/PhysicsManager';

/*
 * The grapple gear: an original design for crossing the land and the town quickly. A belt
 * carries a reel on each hip and a small bottle of compressed gas at the back. Each reel
 * fires a hook on a wire. A hook that bites into something holds there, and the spring of
 * the reel winds the wire in, pulling the wearer towards it; the wire never gets longer
 * again, so the wearer swings around the hook. Gas winds faster and gives a push in the air.
 */

/** Something that moves and takes a hook that bit it along, such as a Titan. */
export interface Carrier {
  /** False once a hook can hold on it no longer; the hook then lets go. */
  readonly holds: boolean;
  /** Remembers a point of it, as it is now. */
  hold(point: Readonly<Vector3>): CarriedPoint;
}

/** A point of something that moves. */
export interface CarriedPoint {
  /** Where the point is now. */
  where(out: Vector3): Vector3;
}

/** What a hook meets along a line. */
export interface HookTarget {
  /** Metres from where the line starts. */
  distance: number;
  /** False where a hook cannot hold. */
  grips: boolean;
  /** What moves and takes the hook along, or null (also if left out) for what stays put. */
  carrier?: Carrier | null;
  /**
   * Height of a top that the wearer can climb onto from this hook: the surface itself when it
   * faces up, such as a roof or the walkway of the wall, or the top just above a wall's face.
   * Null where there is none, as on a tree trunk.
   */
  ledge: number | null;
  /**
   * Metres that the thing juts out towards the wearer, back along the line from where the hook
   * bit, between there and the top: 0 on a plain wall, about 0.5 under a parapet on brackets.
   * A climber keeps out beyond it until above the top.
   */
  front: number;
  /**
   * Level direction straight into the face that the hook bit, along which `front` is measured
   * and a climber goes over the top. Null on a top itself or a tree: the hook's flight is used.
   */
  inwards: Vector3 | null;
}

/** Finds the first thing along a line, up to `reach` metres. `direction` has length 1. */
export type HookSearch = (origin: Vector3, direction: Vector3, reach: number) => HookTarget | null;

export interface GearControls {
  left: boolean;
  right: boolean;
  /** Reels the wires in hard. Uses gas. */
  reel: boolean;
  /** A push of gas towards where the view looks, while in the air. Uses gas. */
  boost: boolean;
}

/** Hands off the gear. */
export const LET_GO: Readonly<GearControls> = { left: false, right: false, reel: false, boost: false };

/** The body that wears the gear, as the gear sees it. */
export interface Wearer {
  /** Where the feet are. */
  readonly position: Readonly<Vector3>;
  readonly grounded: boolean;
}

export type HookState = 'stowed' | 'flying' | 'holding' | 'returning';

/** Longest wire on a reel, in metres. */
export const WIRE_LENGTH = 75;
/** Height of the reels above the feet. */
export const REEL_HEIGHT = 0.95;
/** Metres per second of a hook flying out, and of one being wound back in. */
const HOOK_SPEED = 190;
const RETURN_SPEED = 240;
/**
 * A reel winds its wire in at most this fast, in metres per second, and faster with gas. It
 * pulls hard, in metres per second squared, until the wearer comes that fast; the wearer may
 * still move faster by swinging and falling.
 */
const WIND_SPEED = 15;
const GAS_WIND_SPEED = 27;
const PULL = 30;
/** Two wires pull together, but not twice as hard. */
const BOTH_SHARE = 0.68;
/** Push of the gas in the air, in metres per second squared, towards where the view looks. */
const BOOST = 16;
/**
 * The most of any push that goes upwards: less than gravity, so gas slows a fall and carries
 * the wearer far, but lifts nobody. Only the hooks keep the wearer up.
 */
const BOOST_UP = 7;
/** Each push starts with a burst: this much more for BURST_SECONDS, about 6 m/s more speed. */
const BURST = 22;
const BURST_SECONDS = 0.3;
/** Seconds of reeling in or boosting that a full bottle lasts. Boosting uses gas a little faster, a burst much faster. */
const GAS_SECONDS = 14;
const BOOST_GAS = 1.4;
const BURST_GAS = 3;
/** Seconds to fill the bottle while standing on the ground inside the walls, and outside them. */
const REFILL_INSIDE = 4;
const REFILL_OUTSIDE = 60;
/** The reel slows down within NEAR metres of the hook, and stops winding at ARRIVED. */
const ARRIVED = 0.8;
const NEAR = 4;
/** From this close to a hook that has a top beside it, the wearer climbs over the edge... */
const OVER_THE_EDGE = 2.6;
/** ...going up at this speed and inwards at this speed, until clear of the edge and anything on it. */
const CLIMB_SPEED = 4;
const CLIMB_INWARDS = 2.5;
/** Highest that a climb lifts the feet above the top, for parapets and other things in the way. */
const CLIMB_ABOVE = 2.5;
/** A climber comes up over the edge no faster than it takes to rise this far above the top. */
const CLIMB_OVERSHOOT = 1.1;
/** How quickly, per second, sliding sideways along a wall dies away while climbing. */
const CLIMB_STEADYING = 4;
/** A climb starts with the feet this far below the top, or this far below the hook if lower. */
const CLIMB_BELOW_TOP = 3.5;
const CLIMB_BELOW_HOOK = 2.5;
/**
 * Below the top, a climber keeps the middle of the body this far out from the front of the
 * wall: the body's thickness and a little room, so that the head passes under nothing.
 */
const CLIMB_CLEARANCE = 0.5;
/** A climb ends this far past the hook, clear of a parapet as thick as the great wall's. */
const PAST_THE_EDGE = 1;

const smoothstep = (from: number, to: number, value: number): number => {
  const t = Math.min(1, Math.max(0, (value - from) / (to - from)));
  return t * t * (3 - 2 * t);
};

/** One of the two hooks and its wire. */
export class Hook {
  state: HookState = 'stowed';
  /** Where the hook head is now. */
  readonly head = new Vector3();
  /** Where it flies to, or where it holds. */
  readonly target = new Vector3();
  /** The hook holds when it gets to the target; otherwise it slips off or finds nothing, and comes back. */
  grips = false;
  /** Height of the top that the wearer can climb onto from this hook, or null. */
  ledge: number | null = null;
  /** How far the thing that it holds juts out towards the wearer, below the top (`HookTarget.front`). */
  front = 0;
  /** The wearer is climbing over the edge that this hook holds; meanwhile the wire pays out. */
  climbing = false;
  /** The wearer climbed with this hook since it bit, so it lets go once they stand on top. */
  climbed = false;
  /** Level direction into the wall it bit: straight into its face, or else the way the hook flew. Climbing goes that way. */
  readonly inwards = new Vector3();
  /** Longest the wire may be while it holds. */
  length = 0;
  /** The button was pressed while the hook was still coming back. */
  wanted = false;
  /** What the hook bit, if it moves, and where on it. */
  carrier: Carrier | null = null;
  private carried: CarriedPoint | null = null;
  private readonly direction = new Vector3();
  private distance = 0;
  private out = 0;

  constructor(readonly side: 'left' | 'right') {}

  /** Sends the hook from the reel towards what it would meet there. */
  fire(reels: Vector3, aim: Aim): void {
    this.state = 'flying';
    this.head.copy(reels);
    this.target.copy(aim.point);
    this.grips = aim.reaches && aim.grips;
    this.ledge = aim.ledge;
    this.front = aim.front;
    this.climbing = false;
    this.climbed = false;
    this.carrier = this.grips ? aim.carrier : null;
    this.carried = this.carrier?.hold(aim.point) ?? null;
    this.direction.subVectors(aim.point, reels);
    this.distance = this.direction.length();
    this.direction.divideScalar(Math.max(1e-6, this.distance));
    this.out = 0;
    const level = Math.hypot(this.direction.x, this.direction.z);
    if (aim.inwards) this.inwards.copy(aim.inwards);
    else if (level > 0.05) this.inwards.set(this.direction.x / level, 0, this.direction.z / level);
    else this.inwards.set(0, 0, 0);
  }

  /** Lets go: the reel winds the hook back in. */
  release(): void {
    if (this.state === 'flying' || this.state === 'holding') this.state = 'returning';
    this.carrier = null;
    this.carried = null;
  }

  /** Puts the hook straight back on its reel, as when the wearer is moved somewhere else. */
  stow(): void {
    this.state = 'stowed';
    this.wanted = false;
    this.carrier = null;
    this.carried = null;
  }

  /**
   * Moves the hook head for one step.
   * @returns true at the moment the hook reaches its target
   */
  advance(seconds: number, reels: Vector3): boolean {
    if (this.carrier && (this.state === 'flying' || this.state === 'holding')) {
      // What it bit moves, and takes the hook along; once it can hold no more, the hook comes free.
      if (this.carrier.holds) this.carried?.where(this.target);
      else {
        this.state = 'returning';
        this.carrier = null;
        this.carried = null;
      }
    }
    if (this.state === 'flying') {
      this.out = Math.min(this.distance, this.out + HOOK_SPEED * seconds);
      this.head.copy(this.target).addScaledVector(this.direction, this.out - this.distance);
      if (this.out < this.distance) return false;
      if (this.grips) {
        this.state = 'holding';
        this.length = reels.distanceTo(this.target);
      } else {
        this.state = 'returning';
      }
      return true;
    }
    if (this.state === 'returning') {
      const left = this.head.distanceTo(reels);
      const travel = RETURN_SPEED * seconds;
      if (left <= travel + 0.3) this.state = 'stowed';
      else this.head.lerp(reels, travel / left);
    }
    if (this.state === 'stowed' || this.state === 'holding') {
      this.head.copy(this.state === 'stowed' ? reels : this.target);
    }
    return false;
  }
}

export interface Aim {
  /** Where a hook fired now would go. */
  point: Vector3;
  /** Metres of wire that it would take. */
  distance: number;
  /** Whether it would find something there. */
  reaches: boolean;
  /** Whether it would hold there. */
  grips: boolean;
  /** Height of a top that the wearer could climb onto from there, or null. */
  ledge: number | null;
  /** How far the thing there juts out towards the wearer below that top (`HookTarget.front`). */
  front: number;
  /** Level direction straight into the face there, or null (`HookTarget.inwards`). */
  inwards: Vector3 | null;
  /** What moves and would take the hook along, or null. */
  carrier: Carrier | null;
}

/** The hooks, the wires and the gas of the grapple gear, worn by the player. */
export class GrappleGear {
  readonly hooks: readonly [Hook, Hook] = [new Hook('left'), new Hook('right')];
  /** Gas in the bottle, 0 to 1. */
  gas = 1;
  /** How strongly gas streams out right now, 0 to about 2, for the sound. */
  hiss = 0;
  /** A hook leaves its reel. */
  onShot: ((hook: Hook) => void) | null = null;
  /** A hook reaches its target, where it holds or slips off. */
  onBite: ((hook: Hook) => void) | null = null;
  private controls: GearControls = { ...LET_GO };
  /** The gear has lifted the body off the ground, and it has not landed since. */
  private aloft = false;
  private grounded = true;
  /** Seconds left of the burst that starts a push of gas, and whether the next push starts with one. */
  private burst = 0;
  private burstReady = true;
  private readonly pressed = [false, false];
  private readonly look = new Vector3(0, 0, -1);
  private readonly reels = new Vector3();
  private readonly toward = new Vector3();
  private readonly aimPoint = new Vector3();
  private readonly aimDirection = new Vector3();

  constructor(
    private readonly search: HookSearch,
    /** True where the bottle can be filled quickly, inside the walls. */
    private readonly refillsFast: (x: number, z: number) => boolean,
  ) {}

  /** True while at least one wire holds. */
  get holding(): boolean {
    return this.hooks[0].state === 'holding' || this.hooks[1].state === 'holding';
  }

  /** True while the gear moves the body: a wire holds, or gas pushes it through the air. */
  get carrying(): boolean {
    return this.holding || this.boosting;
  }

  /** Gas pushes only a body that the gear has already lifted, so an ordinary jump stays one. */
  private get boosting(): boolean {
    return this.controls.boost && this.gas > 0 && this.aloft && !this.grounded;
  }

  private get reeling(): boolean {
    return this.controls.reel && this.gas > 0 && this.holding;
  }

  /**
   * Where a hook would go if it were fired now, aimed through the middle of the view.
   * The view may be behind the wearer, so the hook flies from the reels to what the view
   * points at, and holds on whatever it meets first on that way.
   */
  aim(eye: Vector3, look: Vector3, feet: Readonly<Vector3>): Aim {
    const reels = this.reels.copy(feet);
    reels.y += REEL_HEIGHT;
    const beyond = eye.distanceTo(reels) + WIRE_LENGTH;
    const seen = this.search(eye, look, beyond);
    const point = this.aimPoint.copy(eye).addScaledVector(look, seen?.distance ?? beyond);
    const direction = this.aimDirection.subVectors(point, reels);
    if (direction.lengthSq() < 1e-6) direction.copy(look);
    direction.normalize();
    const found = this.search(reels, direction, WIRE_LENGTH);
    const distance = found?.distance ?? WIRE_LENGTH;
    return {
      point: point.copy(reels).addScaledVector(direction, distance),
      distance,
      reaches: found !== null,
      grips: found?.grips ?? false,
      ledge: found?.ledge ?? null,
      front: found?.front ?? 0,
      inwards: found?.inwards ?? null,
      carrier: found?.carrier ?? null,
    };
  }

  /**
   * Fires, holds and lets go of the hooks, and uses or refills gas. Call once per fixed
   * step, before the body moves.
   */
  step(seconds: number, controls: GearControls, eye: Vector3, look: Vector3, wearer: Wearer): void {
    this.controls = { ...controls };
    this.look.copy(look).normalize();
    const reels = this.reels.copy(wearer.position);
    reels.y += REEL_HEIGHT;

    this.hooks.forEach((hook, i) => {
      const held = i === 0 ? controls.left : controls.right;
      if (held && !this.pressed[i]) hook.wanted = true;
      if (!held) {
        hook.wanted = false;
        hook.release();
      }
      this.pressed[i] = held;
      if (hook.wanted && hook.state === 'stowed') {
        hook.wanted = false;
        const aim = this.aim(eye, this.look, wearer.position);
        hook.fire(reels, aim);
        this.onShot?.(hook);
      }
      if (hook.advance(seconds, reels)) this.onBite?.(hook);
      // Up on top after climbing over the edge: the wire would only pull back down.
      if (hook.climbed && hook.state === 'holding' && wearer.grounded && this.isOver(hook, wearer.position)) hook.release();
    });

    this.grounded = wearer.grounded;
    if (this.holding) this.aloft = true;
    else if (wearer.grounded) this.aloft = false;
    // A push starts with a burst: at a new press, or when the gear lifts somebody who holds it.
    this.burst = Math.max(0, this.burst - seconds);
    if (!this.boosting) this.burst = 0;
    else if (this.burstReady) {
      this.burst = BURST_SECONDS;
      this.burstReady = false;
    }
    if (!controls.boost || wearer.grounded) this.burstReady = true;
    this.hiss = (this.boosting ? BOOST_GAS + (this.burst > 0 ? BURST_GAS : 0) : 0) + (this.reeling ? 1 : 0);
    this.gas = Math.max(0, this.gas - (this.hiss * seconds) / GAS_SECONDS);
    if (wearer.grounded && !this.holding) {
      const { x, z } = wearer.position;
      const fill = this.refillsFast(x, z) ? REFILL_INSIDE : REFILL_OUTSIDE;
      this.gas = Math.min(1, this.gas + seconds / fill);
    }
  }

  /**
   * Adds the pull of the wires and the push of the gas to a velocity for one step, and then
   * keeps every holding wire from getting longer. Gravity and the air are the body's business.
   */
  propel(seconds: number, feet: Readonly<Vector3>, velocity: Vector3, grounded: boolean): void {
    const reels = this.reels.copy(feet);
    reels.y += REEL_HEIGHT;
    const holding = this.hooks.filter((hook) => hook.state === 'holding');
    const pull = PULL * (holding.length === 2 ? BOTH_SHARE : 1) * seconds;
    const windSpeed = this.reeling ? GAS_WIND_SPEED : WIND_SPEED;
    const { toward } = this;

    for (const hook of holding) {
      toward.subVectors(hook.target, reels);
      const distance = toward.length();
      if (distance < 1e-4) continue;
      toward.divideScalar(distance);
      // Whether something stopped the body shows in its velocity before this step's pull.
      const { inwards } = hook;
      const movingInwards = velocity.x * inwards.x + velocity.z * inwards.z;
      // The reel pulls until the wearer comes as fast as it winds; it never holds anybody back.
      // Up over the top after climbing, it would only pull the wearer back over the edge.
      const wanted = windSpeed * smoothstep(ARRIVED, NEAR, distance);
      const coming = velocity.dot(toward);
      if (coming < wanted && !this.overTheTop(hook, feet)) velocity.addScaledVector(toward, Math.min(wanted - coming, pull));
      hook.climbing = this.climbs(hook, feet, movingInwards, grounded);
      if (hook.climbing) {
        // Pulled up against the edge of a roof or the wall: the wearer climbs over it.
        hook.climbed = true;
        // Fast enough to get up, but not flung high into the air when the reel came fast.
        const fastest = Math.sqrt(2 * GRAVITY * Math.max(0, (hook.ledge ?? feet.y) + CLIMB_OVERSHOOT - feet.y));
        velocity.y = Math.min(Math.max(velocity.y, CLIMB_SPEED), Math.max(CLIMB_SPEED, fastest));
        const along = velocity.x * inwards.x + velocity.z * inwards.z;
        let inward = Math.max(along, CLIMB_INWARDS);
        if (hook.ledge !== null && feet.y < hook.ledge + 0.25) {
          // Still below the top: out past anything that juts out above, such as a parapet.
          const beyond = (feet.x - hook.target.x) * inwards.x + (feet.z - hook.target.z) * inwards.z;
          const keep = -(hook.front + CLIMB_CLEARANCE);
          inward = Math.min(CLIMB_INWARDS, Math.max(-CLIMB_INWARDS, (keep - beyond) * 5));
        }
        velocity.x += inwards.x * (inward - along);
        velocity.z += inwards.z * (inward - along);
        // Sliding sideways along the wall dies away while climbing.
        const calm = 1 - Math.exp(-CLIMB_STEADYING * seconds);
        velocity.x -= (velocity.x - inwards.x * inward) * calm;
        velocity.z -= (velocity.z - inwards.z * inward) * calm;
      }
    }
    if (this.boosting && !grounded) {
      const push = BOOST + (this.burst > 0 ? BURST : 0);
      velocity.x += this.look.x * push * seconds;
      velocity.y += Math.min(this.look.y * push, BOOST_UP) * seconds;
      velocity.z += this.look.z * push * seconds;
    }

    // The reel takes in all slack, so a holding wire only ever gets shorter.
    for (const hook of holding) {
      toward.subVectors(reels, hook.target);
      const distance = toward.length();
      if (hook.climbing || this.overTheTop(hook, feet)) {
        hook.length = Math.max(hook.length, distance);
        continue;
      }
      hook.length = Math.min(hook.length, distance);
      if (distance < 1e-4) continue;
      toward.divideScalar(distance);
      const outwards = velocity.dot(toward);
      if (outwards > 0) velocity.addScaledVector(toward, -outwards);
      // Steps are not exact: a wire that came out a little is wound in again.
      const over = distance - hook.length;
      if (over > 0.01) velocity.addScaledVector(toward, -(over / seconds) * 0.5);
    }
  }

  /**
   * True while a wearer who climbed with this hook is above the top beside it: the wire then
   * pays out instead of pulling them back over the edge. Should they fall back below the top,
   * it holds them again.
   */
  private overTheTop(hook: Hook, feet: Readonly<Vector3>): boolean {
    return hook.climbed && hook.ledge !== null && feet.y > hook.ledge;
  }

  /** True once a wearer who climbed stands on the top itself, not on a parapet along its edge. */
  private isOver(hook: Hook, feet: Readonly<Vector3>): boolean {
    const { ledge, inwards, target } = hook;
    if (ledge === null) return true;
    const beyond = (feet.x - target.x) * inwards.x + (feet.z - target.z) * inwards.z;
    return feet.y < ledge + 0.25 || beyond > PAST_THE_EDGE + 0.5;
  }

  /**
   * True while a wearer next to a hook still has to climb over the top beside it: below that
   * top, above it but held back by something on it, or standing on that thing, such as a
   * parapet along the edge.
   */
  private climbs(hook: Hook, feet: Readonly<Vector3>, movingInwards: number, grounded: boolean): boolean {
    const { ledge, inwards, target } = hook;
    if (ledge === null) return false;
    const across = Math.hypot(target.x - feet.x, target.z - feet.z);
    const lowest = Math.min(ledge - CLIMB_BELOW_TOP, target.y - CLIMB_BELOW_HOOK);
    if (across > OVER_THE_EDGE || feet.y < lowest || feet.y > ledge + CLIMB_ABOVE) return false;
    const beyond = (feet.x - target.x) * inwards.x + (feet.z - target.z) * inwards.z;
    const onTop = feet.y > ledge + 0.25;
    // Standing on the parapet after climbing: one more step inwards, down onto the top.
    if (grounded) return hook.climbed && onTop && beyond < PAST_THE_EDGE + 0.5;
    // Well past the hook and above the top: over the edge, and about to land.
    if (beyond > PAST_THE_EDGE && feet.y > ledge) return false;
    // Something stopped the body last step if it hardly moves inwards any more.
    return !onTop || movingInwards < 0.5;
  }

  /** Fills the gas bottle at once. */
  refill(): void {
    this.gas = 1;
  }

  /** Lets go of both hooks. */
  releaseAll(): void {
    for (const hook of this.hooks) hook.release();
  }

  /** Puts both hooks back on their reels at once, as when the wearer is moved somewhere else. */
  stow(): void {
    for (const hook of this.hooks) hook.stow();
    this.pressed[0] = false;
    this.pressed[1] = false;
    this.controls = { ...LET_GO };
    this.hiss = 0;
    this.aloft = false;
    this.burst = 0;
    this.burstReady = true;
  }
}
