import { Vector3 } from 'three';
import {
  FALL_BODY,
  FALL_KNEES,
  FALL_LAST,
  REACH_LOWEST,
  TITAN_CLIP,
  TITAN_CLIP_SECONDS,
  TITAN_WALKING_SPEED,
  type TitanClip,
} from '../people/Clips';
import { REACH_HAND, reachBend } from '../people/CrowdPoses';
import { turned } from '../people/Footwork';
import { SECONDS_PER_DAY, type SimulationClock } from '../simulation/SimulationClock';
import type { SimulationSystem } from '../simulation/SimulationManager';
import { SeededRandom, hashText } from '../world/WorldSeed';
import type { Carrier, CarriedPoint } from '../player/GrappleGear';
import { TitanShape, type BodyMeasures, type BodyState } from './TitanBody';
import type { TitanLand, Way } from './TitanLand';

/** The most Titans that roam the land at once; each day brings between the fewest and this many. */
export const MOST_TITANS = 20;
export const FEWEST_TITANS = 10;
/** Titans are drawn to the people in the town: most keep within this many metres outside the wall. */
const GATHER = 800;
/** Share of a Titan's walks that end at the wall, staring up at it. */
const WALL_VISITS = 0.4;
/** Titans come and go this far from the viewer, where the haze hides them. */
const UNSEEN = 700;
/** How far a Titan sees somebody in the open, and among trees. */
const SIGHT = 130;
const SIGHT_IN_FOREST = 45;
/** Titans notice townspeople outside the walls within this distance, but never touch them. */
const NOTICES_PEOPLE = 160;
/** A Titan following somebody walks this many times faster than when it wanders. */
export const FOLLOW_PACE = 1.25;
/** Seconds that a Titan keeps looking for somebody it lost sight of. */
const SEARCHES = 8;
/** A clock that jumps by more seconds than this was set by hand. */
const JUMP = 900;
/** Seconds of fading in or out. */
const FADE_SECONDS = 4;

/*
 * Fighting. Only a cut to the back of the neck counts. Each one makes the Titan flinch;
 * after enough of them, more for a bigger Titan, it sinks to its knees, falls forwards,
 * lies still and fades away. Some minutes later another one comes, where nobody sees it.
 */
/** Metres from the point of a knife to the skin at the back of a neck for a cut to land... */
export const KNIFE_REACH = 1.6;
/** ...plus this much per size of the Titan, for the thickness of its neck. */
const NECK_THICKNESS = 0.07;
/** The knife must come from behind: the direction from the nape to the knife, along the way the nape faces, at least this much. */
const FROM_BEHIND = 0.15;
/** Where the nape is: above and behind the neck joint, for a figure of size 1. */
const NAPE_UP = 0.03;
const NAPE_BACK = 0.07;
/** How fast the player is pushed out of a Titan's body at most, in metres per second. */
const FEND_SPEED = 6;
/** Seconds that a flinch lasts. */
const FLINCH_SECONDS = 0.9;
/** Seconds that a fallen Titan lies still before it fades away. */
const LIES_SECONDS = 8;
/** Seconds after a Titan faded away until another one comes in its place. */
const RETURN_LEAST = 120;
const RETURN_MOST = 300;

/** Cuts to the back of the neck that bring down a Titan of some height: 3 for the smallest, 6 for the biggest. */
export function cutsToFell(height: number): number {
  return 2 + Math.round(height / 6);
}

/**
 * Skin tones from pale to dark: how much light the skin gives back, in red, green and blue
 * (after the measured reflectance of human skin). A Titan's tone lies anywhere between two
 * neighbours.
 */
export const TITAN_SKIN_TONES: readonly (readonly [number, number, number])[] = [
  [0.7, 0.47, 0.38],
  [0.64, 0.41, 0.3],
  [0.54, 0.36, 0.24],
  [0.44, 0.285, 0.18],
  [0.29, 0.165, 0.1],
  [0.165, 0.088, 0.05],
  [0.09, 0.046, 0.028],
];
/** Eye colours in the Titans' picture (see tools/build-titans.mjs): brown, light brown, blue-green, grey. */
export const TITAN_EYE_COLOURS = 4;
/** Hair colours, numbered as HAIR_COLOURS of the townspeople: black to blond, and how often each comes. */
const HAIR_SHARES = [3, 4, 3, 2, 1, 1];
/** Grey and white, for old Titans. */
const OLD_HAIR = [6, 7];

/** How one Titan looks, apart from its figure and size. */
export interface TitanLooks {
  /** Place among TITAN_SKIN_TONES, between 0 and the last one. */
  skin: number;
  /** Number in HAIR_COLOURS. */
  hair: number;
  /** Number among the eye colours. */
  eyes: number;
  /** 0 to 1: moves the blotches and veins, so that no two Titans share them. */
  marks: number;
}

/** Chooses a Titan's looks; darker skin mostly comes with brown eyes. */
export function chooseLooks(random: SeededRandom, elderly: boolean): TitanLooks {
  const skin = random.next() * (TITAN_SKIN_TONES.length - 1);
  const dark = skin / (TITAN_SKIN_TONES.length - 1);
  const light = random.next();
  const eyes = light < 0.45 + 0.5 * dark ? 0 : light < 0.7 + 0.25 * dark ? 1 : light < 0.88 + 0.1 * dark ? 2 : 3;
  let hair: number;
  if (elderly) hair = OLD_HAIR[Math.floor(random.next() * OLD_HAIR.length)];
  else {
    // Fair hair only on lighter skin.
    const shares = HAIR_SHARES.map((share, i) => (i >= 3 ? share * (1 - dark) ** 2 : share));
    let left = random.next() * shares.reduce((sum, share) => sum + share, 0);
    hair = shares.findIndex((share) => (left -= share) < 0);
    if (hair < 0) hair = 0;
  }
  return { skin, hair, eyes, marks: random.next() };
}

const ease = (rate: number, seconds: number): number => 1 - Math.exp(-rate * seconds);
const clamp = (value: number, low: number, high: number): number => Math.min(high, Math.max(low, value));

/** Somebody a Titan can see. */
export interface Body {
  x: number;
  y: number;
  z: number;
}

/** A townsperson, as far as Titans care. */
export interface Bystander extends Body {
  shown: number;
}

/** What the Titans need to know about each figure made by tools/build-titans.mjs. */
export interface TitanFigure extends BodyMeasures {
  name: string;
  /** Old figures have grey or white hair. */
  elderly?: boolean;
  /** Metres covered by one round of the walking movement at size 1. */
  stride: number;
}

export type TitanState = 'rest' | 'roam' | 'wall' | 'follow' | 'reach' | 'leave' | 'fall';

/** One Titan. */
export class Titan implements BodyState, Carrier {
  x = 0;
  y = 0;
  z = 0;
  /** Direction the body faces: 0 is north, positive turns left. */
  yaw = 0;
  speed = 0;
  /** 0 while away, 1 when fully there. */
  shown = 0;
  /** Whether this Titan is in the world at all. */
  active = false;
  before: TitanClip = TITAN_CLIP.stand;
  beforeTime = 0;
  now: TitanClip = TITAN_CLIP.stand;
  nowTime = 0;
  change = 1;
  headYaw = 0;
  headPitch = 0;
  slopeX = 0;
  slopeZ = 0;

  state: TitanState = 'rest';
  way: Way | null = null;
  corner = 0;
  /** Going to stand at the wall at the end of the way. */
  toWall = false;
  /** Seconds left of resting or standing at the wall. */
  timer = 0;
  noticeIn = 0;
  following: Body | null = null;
  followsPlayer = false;
  /** Seconds since the one followed was last seen. */
  lost = 0;
  planIn = 0;
  /** Seconds into reaching. */
  reached = 0;
  handChecked = false;
  /** Something to look at, or null to look ahead. */
  lookAt: Body | null = null;
  /** Cuts to the back of the neck so far. */
  cuts = 0;
  /** 1 just after a cut, then down to 0 over FLINCH_SECONDS. */
  flinch = 0;
  /** Seconds since it began to fall. */
  fallen = 0;
  /** Seconds until this Titan comes into the land in place of one that fell; 0 if it is not waiting. */
  returnIn = 0;
  readonly random: SeededRandom;
  /** Metres from the soles to the top of the head. */
  readonly height: number;
  /** How many times bigger than the figure as made. */
  readonly size: number;
  readonly walkSpeed: number;
  readonly reachSeconds: number;
  /** Where the right hand comes lowest while reaching, in the body's own frame (X left, Z forward). */
  readonly hand: { x: number; z: number };

  /**
   * @param generation 0 for the first Titan in its place, then 1 for the one that comes after
   *   it fell, and so on; each looks different
   */
  readonly looks: TitanLooks;

  constructor(
    readonly id: number,
    readonly figure: number,
    /** Its body, for what touches it. */
    readonly shape: TitanShape,
    seed: string,
    readonly generation = 0,
    elderly = false,
  ) {
    const name = generation === 0 ? `${id}` : `${id}/${generation}`;
    this.random = new SeededRandom(hashText(`titan/${seed}/${name}`));
    this.looks = chooseLooks(new SeededRandom(hashText(`titan skin/${seed}/${name}`)), elderly);
    // Half of them between eight and seventeen metres; a few small ones and a few of over
    // twenty. Even the biggest walks slower than a running person (see the tests).
    const pick = new SeededRandom(hashText(`titan looks/${seed}/${name}`));
    this.height = 5 + 17 * Math.pow(pick.next(), 1.3);
    this.size = this.height / shape.measures.height;
    this.walkSpeed = TITAN_WALKING_SPEED * Math.sqrt(this.size) * 0.9;
    this.reachSeconds = TITAN_CLIP_SECONDS[TITAN_CLIP.reach] * Math.pow(this.size, 0.4);
    const eyeScale = (shape.measures.eyes / 1.63) * this.size;
    this.hand = { x: REACH_HAND.x * eyeScale, z: REACH_HAND.z * eyeScale };
    this.nowTime = this.random.next();
  }

  /** Townspeople are never closer to a Titan than this. */
  get keepsFromPeople(): number {
    return 22 + 0.5 * this.height;
  }

  /** How close the middle of a Titan comes to the middle of the wall. */
  get wallClearance(): number {
    return 0.1 * this.height + 6;
  }

  get radius(): number {
    return 0.12 * this.height + 0.6;
  }

  /** Cuts to the back of the neck that bring it down. */
  get cutsNeeded(): number {
    return cutsToFell(this.height);
  }

  /** Whether hooks can hold on it and knives cut it: it is there, and standing. */
  get holds(): boolean {
    return this.active && this.state !== 'fall' && this.shown > 0.5;
  }

  /** Seconds from the first wobble until it lies on the ground. */
  get fallSeconds(): number {
    return TITAN_CLIP_SECONDS[TITAN_CLIP.fall] * Math.pow(this.size, 0.35);
  }

  /** How far it is bent down to reach, 0 to 1. */
  get bend(): number {
    return this.state === 'reach' && this.now === TITAN_CLIP.reach ? reachBend(this.nowTime) : 0;
  }

  /** Down on the ground, or most of the way there. */
  get lying(): boolean {
    return this.state === 'fall' && this.fallen > 0.5 * this.fallSeconds;
  }

  /** Remembers a point of its body, which then goes wherever the body goes. */
  hold(point: Readonly<Vector3>): CarriedPoint {
    const { shape } = this;
    const upper = shape.isUpper(this, point);
    const own = shape.toOwn(this, point, upper, new Vector3());
    return { where: (out) => shape.toWorld(this, own, upper, out) };
  }
}

/** What a knife did. */
export interface Cut {
  titan: Titan;
  /** True if it landed on the back of the neck; otherwise it only glanced off the body. */
  neck: boolean;
  /** True if this cut brought the Titan down. */
  felled: boolean;
}

/** Where the back of a neck is, and the way it faces (length 1). */
export interface Nape {
  x: number;
  y: number;
  z: number;
  facing: { x: number; y: number; z: number };
}

export interface TitanReport {
  present: number;
  /** Following the player. */
  following: number;
  /** Metres from the viewer to the nearest Titan. */
  nearest: number;
}

/** What somebody asked about a Titan. */
export interface TitanSighting {
  titan: Titan;
  distance: number;
  description: string;
}

/**
 * Moves the Titans. They roam the land outside the walls, rest, come to stare at the wall,
 * follow the player and reach down for them. They never pass the wall or the gates and
 * never touch a townsperson.
 */
export class TitanSystem implements SimulationSystem {
  readonly name = 'titans';
  readonly titans: Titan[];
  private readonly shapes: readonly TitanShape[];
  private readonly own = new Vector3();
  private readonly world = new Vector3();
  /** Where the viewer's eyes are. */
  readonly viewer = { x: 0, y: 0, z: 0 };
  /** The player's body while one is played, otherwise null. */
  player: Body | null = null;
  /** Townspeople; only those outside the walls matter. */
  bystanders: readonly Bystander[] = [];
  /** Called when a Titan's hand closes on the player. */
  onCatch: ((titan: Titan) => void) | null = null;
  /** Called for every foot that comes down within hearing. */
  onFootstep: ((titan: Titan, distance: number) => void) | null = null;
  /** Called when a falling Titan's knees, and then its body, come down on the ground. */
  onFall: ((titan: Titan, distance: number, part: 'knees' | 'body') => void) | null = null;
  private outsiders: Bystander[] = [];
  private lookIn = 0;
  private routes = 0;
  private day = -1;
  private lastClock: number;
  /** Seconds during which the player goes unnoticed, after waking up. */
  private calm = 0;

  constructor(
    readonly land: TitanLand,
    private readonly figures: readonly TitanFigure[],
    private readonly clock: SimulationClock,
    private readonly seed: string,
  ) {
    this.shapes = figures.map((figure) => new TitanShape(figure));
    this.titans = Array.from({ length: MOST_TITANS }, (_, id) => this.createTitan(id, 0));
    this.lastClock = clock.elapsedSeconds;
  }

  private createTitan(id: number, generation: number): Titan {
    const name = generation === 0 ? `${id}` : `${id}/${generation}`;
    const { figures, seed } = this;
    const figure = hashText(`titan figure/${seed}/${name}`) % figures.length;
    return new Titan(id, figure, this.shapes[figure], seed, generation, figures[figure].elderly);
  }

  /** How many Titans roam on a day of the world. */
  countOn(day: number): number {
    return FEWEST_TITANS + Math.floor((hashText(`titans/${this.seed}/${day}`) / 4294967296) * (MOST_TITANS - FEWEST_TITANS + 1));
  }

  get report(): TitanReport {
    let present = 0;
    let following = 0;
    let nearest = Infinity;
    for (const titan of this.titans) {
      if (!titan.active) continue;
      present += 1;
      if (titan.followsPlayer) following += 1;
      nearest = Math.min(nearest, Math.hypot(titan.x - this.viewer.x, titan.z - this.viewer.z));
    }
    return { present, following, nearest };
  }

  /** Metres from a point to the nearest Titan that is there. */
  nearestTo(x: number, z: number): number {
    let nearest = Infinity;
    for (const titan of this.titans) {
      if (titan.active && titan.shown > 0 && titan.state !== 'fall') nearest = Math.min(nearest, Math.hypot(titan.x - x, titan.z - z));
    }
    return nearest;
  }

  /** Every Titan stops following the player and leaves them alone for a while. */
  forget(calmSeconds = 30): void {
    this.calm = calmSeconds;
    for (const titan of this.titans) {
      if (!titan.followsPlayer) continue;
      this.stopFollowing(titan);
      this.rest(titan, 3 + titan.random.next() * 4);
    }
  }

  step(realSeconds: number, simulatedSeconds: number): void {
    const now = this.clock.elapsedSeconds;
    const jumped = Math.abs(now - this.lastClock - simulatedSeconds) > JUMP;
    this.lastClock = now;
    const day = Math.floor(now / SECONDS_PER_DAY);
    this.lookIn -= realSeconds;
    if (this.lookIn <= 0 || jumped || this.day < 0) {
      this.lookIn = 0.5;
      const { wall } = this.land;
      this.outsiders = this.bystanders.filter((person) => person.shown > 0.3 && !wall.isInside(person.x, person.z));
    }
    if (jumped || this.day < 0) {
      this.day = day;
      this.settle();
    } else if (day !== this.day) {
      this.day = day;
      this.muster(false);
    }
    if (realSeconds <= 0) return;
    this.calm = Math.max(0, this.calm - realSeconds);
    // Finding a way over the land takes a few milliseconds; only one Titan does it per step.
    this.routes = 1;
    for (const titan of this.titans) if (titan.active) this.update(titan, realSeconds);
    this.keepApart();
    // Another one comes in the place of each that fell, a while later and out of sight.
    const count = this.countOn(this.day);
    this.titans.forEach((titan, i) => {
      if (titan.active || titan.returnIn <= 0) return;
      titan.returnIn = Math.max(0, titan.returnIn - realSeconds);
      if (titan.returnIn === 0 && i < count) this.arrive(titan, false);
    });
  }

  // ---- Coming and going ---------------------------------------------------------------

  /** Puts the Titans of this day somewhere in the land, at the start and whenever the clock is set. */
  settle(): void {
    for (const titan of this.titans) {
      titan.active = false;
      titan.shown = 0;
      titan.returnIn = 0;
    }
    this.muster(true);
  }

  /** Brings Titans in or sends them away until there are as many as the day wants. */
  private muster(atOnce: boolean): void {
    const count = this.countOn(this.day);
    this.titans.forEach((titan, i) => {
      if (i < count && !titan.active) this.arrive(titan, atOnce);
      else if (i >= count && titan.active && titan.state !== 'leave' && titan.state !== 'fall') this.leave(titan);
    });
  }

  /**
   * Puts a Titan in the land. When the world opens or the clock is set (`atOnce`), Titans
   * may be anywhere around the town and some already stand at the wall; those near the
   * viewer fade in. Later ones arrive where the viewer cannot see them.
   */
  private arrive(titan: Titan, atOnce: boolean): void {
    const { land, viewer } = this;
    const { random } = titan;
    const awayFromPeople = (x: number, z: number): boolean =>
      this.outsiders.every((person) => Math.hypot(person.x - x, person.z - z) > 300);
    const away = (x: number, z: number): number => Math.hypot(x - viewer.x, z - viewer.z);
    const furthest = atOnce ? 250 : UNSEEN;
    const free = (x: number, z: number): boolean => away(x, z) > furthest && awayFromPeople(x, z);
    let spot: { x: number; z: number } | null = null;
    let atWall = false;
    if (atOnce && random.next() < WALL_VISITS) {
      spot = this.wallPoint(titan, random.range(-Math.PI, Math.PI));
      if (spot && !free(spot.x, spot.z)) spot = null;
      atWall = spot !== null;
    }
    spot ??=
      land.somewhere(random, (x, z) => free(x, z) && this.gathered(x, z)) ??
      land.somewhere(random, free) ??
      land.somewhere(random, (x, z) => away(x, z) > 250);
    if (!spot) return;
    titan.active = true;
    titan.returnIn = 0;
    titan.cuts = 0;
    titan.flinch = 0;
    titan.fallen = 0;
    titan.x = spot.x;
    titan.z = spot.z;
    titan.y = land.groundAt(spot.x, spot.z);
    titan.yaw = random.range(-Math.PI, Math.PI);
    titan.speed = 0;
    titan.shown = atOnce && away(spot.x, spot.z) > UNSEEN ? 1 : 0;
    titan.now = TITAN_CLIP.stand;
    titan.change = 1;
    this.stopFollowing(titan);
    if (atWall) {
      titan.yaw = this.towardsWall(titan);
      this.standAtWall(titan, null);
    } else {
      this.rest(titan, random.range(0, 20));
    }
  }

  private leave(titan: Titan): void {
    this.stopFollowing(titan);
    titan.state = 'leave';
    titan.way = null;
  }

  // ---- Every step ---------------------------------------------------------------------

  private update(titan: Titan, seconds: number): void {
    const away = Math.hypot(titan.x - this.viewer.x, titan.z - this.viewer.z);
    if (titan.state === 'fall') {
      this.fall(titan, seconds, away);
      return;
    }
    titan.flinch = Math.max(0, titan.flinch - seconds / FLINCH_SECONDS);
    if (titan.state === 'leave') {
      if (away > UNSEEN || titan.shown < 1) titan.shown -= seconds / FADE_SECONDS;
      if (titan.shown <= 0) {
        titan.active = false;
        titan.shown = 0;
        return;
      }
    } else {
      titan.shown = Math.min(1, titan.shown + seconds / FADE_SECONDS);
    }
    titan.noticeIn -= seconds;
    if (titan.noticeIn <= 0) {
      titan.noticeIn = 0.4 + titan.random.next() * 0.2;
      this.notice(titan);
    }
    const before = { x: titan.x, z: titan.z };
    // A cut stops it in its tracks for a moment.
    if (titan.flinch > 0.3) this.standStill(titan, seconds);
    else switch (titan.state) {
      case 'rest':
        this.standStill(titan, seconds);
        titan.timer -= seconds;
        if (titan.timer <= 0) this.wander(titan);
        break;
      case 'wall':
        this.standStill(titan, seconds);
        this.face(titan, this.towardsWall(titan), seconds);
        titan.timer -= seconds;
        if (titan.timer <= 0) {
          titan.lookAt = null;
          this.wander(titan, true);
        }
        break;
      case 'roam':
        if (this.walkWay(titan, seconds, titan.walkSpeed)) {
          if (titan.toWall) this.standAtWall(titan, null);
          else this.rest(titan, titan.random.range(8, 30));
        }
        break;
      case 'leave':
        if (!titan.way || this.walkWay(titan, seconds, titan.walkSpeed)) {
          if (away <= UNSEEN && !this.plan(titan, this.land.near(titan.random, titan.x, titan.z, 400, 900))) this.standStill(titan, seconds);
        }
        break;
      case 'follow':
        this.follow(titan, seconds);
        break;
      case 'reach':
        this.reach(titan, seconds);
        break;
    }
    this.keepOut(titan, before);
    titan.y = this.land.groundAt(titan.x, titan.z);
    this.play(titan, seconds, away);
    if (away < 900) this.lookAround(titan, seconds);
  }

  /** Keeps a Titan out of the town, away from the gates and away from townspeople. */
  private keepOut(titan: Titan, before: { x: number; z: number }): void {
    const { wall } = this.land;
    let { x, z } = wall.keepOut(titan.x, titan.z, titan.wallClearance);
    ({ x, z } = wall.keepFromGates(x, z));
    const keep = titan.keepsFromPeople;
    for (const person of this.outsiders) {
      const dx = x - person.x;
      const dz = z - person.z;
      const distance = Math.hypot(dx, dz);
      if (distance >= keep) continue;
      // Never closer than before; a Titan that was already this close only moves away.
      const was = Math.hypot(before.x - person.x, before.z - person.z);
      if (distance < was) {
        x = before.x;
        z = before.z;
      }
    }
    titan.x = x;
    titan.z = z;
  }

  /** Titans push each other aside rather than walk through each other. */
  private keepApart(): void {
    const { titans } = this;
    for (let i = 0; i < titans.length; i += 1) {
      const a = titans[i];
      if (!a.active) continue;
      for (let j = i + 1; j < titans.length; j += 1) {
        const b = titans[j];
        if (!b.active) continue;
        // One that fell stays where it lies; the other steps round it.
        const aLies = a.state === 'fall';
        const bLies = b.state === 'fall';
        if (aLies && bLies) continue;
        const dx = b.x - a.x;
        const dz = b.z - a.z;
        const distance = Math.hypot(dx, dz);
        const room = a.radius + b.radius + 1.5;
        if (distance >= room) continue;
        const push = (room - distance) / Math.max(1e-6, distance);
        const [px, pz] = distance < 1e-6 ? [room, 0] : [dx * push, dz * push];
        const aShare = aLies ? 0 : bLies ? 1 : 0.5;
        a.x -= px * aShare;
        a.z -= pz * aShare;
        b.x += px * (1 - aShare);
        b.z += pz * (1 - aShare);
      }
    }
  }

  // ---- Deciding --------------------------------------------------------------------------

  private rest(titan: Titan, seconds: number): void {
    titan.state = 'rest';
    titan.timer = seconds;
    titan.way = null;
    titan.toWall = false;
  }

  private standAtWall(titan: Titan, lookAt: Body | null): void {
    titan.state = 'wall';
    titan.timer = titan.random.range(40, 110);
    titan.way = null;
    titan.toWall = false;
    titan.lookAt = lookAt;
  }

  /** Whether a spot lies in the land around the town where most Titans keep. */
  private gathered(x: number, z: number): boolean {
    return this.land.wall.outsideBy(x, z) < GATHER;
  }

  /**
   * Chooses somewhere to go: often a meadow some way off in the land around the town,
   * sometimes the wall. A Titan that has strayed further away comes back towards the town.
   */
  private wander(titan: Titan, awayFromWall = false): void {
    const { land } = this;
    const { random } = titan;
    let goal: { x: number; z: number } | null = null;
    let toWall = false;
    if (!awayFromWall && random.next() < WALL_VISITS) {
      goal = this.wallPoint(titan);
      toWall = goal !== null;
    }
    const nearest = awayFromWall ? 350 : 200;
    if (!goal && this.gathered(titan.x, titan.z)) {
      goal = land.near(random, titan.x, titan.z, nearest, 900, (x, z) => this.gathered(x, z));
    } else if (!goal) {
      const out = land.wall.outsideBy(titan.x, titan.z);
      goal = land.near(random, titan.x, titan.z, nearest, 900, (x, z) => land.wall.outsideBy(x, z) < out - 150);
    }
    goal ??= land.near(random, titan.x, titan.z, nearest, 900);
    if (!this.plan(titan, goal)) {
      this.rest(titan, 2 + random.next() * 3);
      return;
    }
    titan.state = 'roam';
    titan.toWall = toWall;
  }

  /**
   * A point just outside the wall, on one side of the town: by default the Titan's own.
   * @param side direction from the middle of the town, 0 towards +Z, positive towards +X
   */
  private wallPoint(titan: Titan, side = Math.atan2(titan.x - this.land.wall.middle.x, titan.z - this.land.wall.middle.z)): { x: number; z: number } | null {
    const { wall } = this.land;
    const { middle } = wall;
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const angle = side + titan.random.range(-0.9, 0.9);
      const far = { x: middle.x + Math.sin(angle) * 3000, z: middle.z + Math.cos(angle) * 3000 };
      const on = wall.nearest(far.x, far.z);
      const point = wall.keepOut(on.x, on.z, 30 + titan.random.next() * 12);
      if (wall.gateDistance(point.x, point.z) > 90 && this.land.isOpen(point.x, point.z)) return point;
    }
    return null;
  }

  /** Finds a way to a goal. @returns false if there is none, or no time to look this step */
  private plan(titan: Titan, goal: { x: number; z: number } | null): boolean {
    if (!goal || this.routes <= 0) return false;
    this.routes -= 1;
    const way = this.land.route(titan.x, titan.z, goal.x, goal.z);
    if (!way || way.x.length < 2) return false;
    titan.way = way;
    titan.corner = 0;
    return true;
  }

  /** Can the player be seen and caught at all: outside the walls, and not up on them? */
  private playerOutside(): Body | null {
    const { player, land } = this;
    if (!player) return null;
    const outside = land.wall.outsideBy(player.x, player.z);
    if (outside < 8) return null;
    return player;
  }

  private sightOf(body: Body): number {
    return this.land.canopyAt(body.x, body.z) > 0.45 ? SIGHT_IN_FOREST : SIGHT;
  }

  /** About twice a second: is there anybody to follow? */
  private notice(titan: Titan): void {
    if (titan.state === 'reach' || titan.state === 'leave' || titan.shown < 0.5 || titan.flinch > 0) return;
    if (titan.followsPlayer) return;
    const player = this.calm > 0 ? null : this.playerOutside();
    if (player) {
      const distance = Math.hypot(player.x - titan.x, player.z - titan.z);
      const sees = distance < this.sightOf(player) + titan.height && (this.inFront(titan, player, 1.9) || distance < 30 + titan.height);
      if (sees) {
        this.startFollowing(titan, player, true);
        return;
      }
    }
    if (titan.following) return;
    let nearest: Bystander | null = null;
    let nearestDistance = NOTICES_PEOPLE;
    for (const person of this.outsiders) {
      const distance = Math.hypot(person.x - titan.x, person.z - titan.z);
      if (distance < nearestDistance && this.inFront(titan, person, 1.9)) {
        nearest = person;
        nearestDistance = distance;
      }
    }
    if (nearest) this.startFollowing(titan, nearest, false);
  }

  private inFront(titan: Titan, body: Body, halfAngle: number): boolean {
    const angle = Math.atan2(-(body.x - titan.x), -(body.z - titan.z));
    return Math.abs(turned(angle - titan.yaw)) < halfAngle;
  }

  private startFollowing(titan: Titan, body: Body, isPlayer: boolean): void {
    titan.state = 'follow';
    titan.following = body;
    titan.followsPlayer = isPlayer;
    titan.lookAt = body;
    titan.lost = 0;
    titan.planIn = 0;
    titan.way = null;
    titan.toWall = false;
  }

  private stopFollowing(titan: Titan): void {
    titan.following = null;
    titan.followsPlayer = false;
    titan.lookAt = null;
  }

  // ---- Following and reaching --------------------------------------------------------

  private follow(titan: Titan, seconds: number): void {
    const target = titan.following;
    if (!target) {
      this.rest(titan, 4);
      return;
    }
    const { wall } = this.land;
    const distance = Math.hypot(target.x - titan.x, target.z - titan.z);
    if (titan.followsPlayer) {
      if (this.player !== target || this.calm > 0) {
        this.stopFollowing(titan);
        this.rest(titan, 4 + titan.random.next() * 4);
        return;
      }
      if (!this.playerOutside()) {
        // Gone inside or up on the wall: the Titan comes to the wall and stares at it.
        this.walkToWall(titan, target, seconds);
        return;
      }
    } else if ((target as Bystander).shown < 0.3 || wall.isInside(target.x, target.z)) {
      this.stopFollowing(titan);
      this.rest(titan, 6 + titan.random.next() * 10);
      return;
    }
    const seen = distance < this.sightOf(target) + titan.height + 20;
    titan.lost = seen ? 0 : titan.lost + seconds;
    if (titan.lost > SEARCHES) {
      this.stopFollowing(titan);
      this.rest(titan, 5 + titan.random.next() * 5);
      return;
    }
    if (!titan.followsPlayer) {
      // Comes no closer than it may, and watches.
      if (distance < titan.keepsFromPeople + 8) {
        this.standStill(titan, seconds);
        this.face(titan, Math.atan2(-(target.x - titan.x), -(target.z - titan.z)), seconds);
        return;
      }
    } else if (this.handMiss(titan, target) < 2.5 + 0.18 * titan.height || distance < 0.6 * titan.hand.z) {
      titan.state = 'reach';
      titan.reached = 0;
      titan.handChecked = false;
      return;
    }
    const pace = titan.walkSpeed * FOLLOW_PACE;
    const close = distance < 40 + titan.height;
    if (close || this.land.isClear(titan.x, titan.z, target.x, target.z)) {
      titan.way = null;
      const slow = titan.followsPlayer ? Math.max(0, distance - titan.hand.z) : distance - titan.keepsFromPeople;
      this.steer(titan, target.x - titan.x, target.z - titan.z, pace, slow, seconds);
      return;
    }
    titan.planIn -= seconds;
    if ((titan.planIn <= 0 || !titan.way) && this.plan(titan, target)) titan.planIn = 2.5;
    if (!titan.way || this.walkWay(titan, seconds, pace)) {
      titan.way = null;
      this.standStill(titan, seconds);
    }
  }

  /** How far the right hand would come down from somebody, if the Titan reached now. */
  private handMiss(titan: Titan, body: Body): number {
    const hand = this.handAt(titan);
    return Math.hypot(body.x - hand.x, body.z - hand.z);
  }

  /** Where the right hand comes lowest, in the world. */
  handAt(titan: Titan): { x: number; z: number } {
    const s = Math.sin(titan.yaw);
    const c = Math.cos(titan.yaw);
    const { x, z } = titan.hand;
    return { x: titan.x - c * x - s * z, z: titan.z + s * x - c * z };
  }

  private walkToWall(titan: Titan, target: Body, seconds: number): void {
    const { wall } = this.land;
    const on = wall.nearest(target.x, target.z);
    const out = wall.keepOut(on.x, on.z, titan.wallClearance + 0.5);
    const spot = wall.keepFromGates(out.x, out.z);
    const dx = spot.x - titan.x;
    const dz = spot.z - titan.z;
    const distance = Math.hypot(dx, dz);
    if (distance < 2 + 0.1 * titan.height || (distance < 60 && titan.speed < 0.05 && titan.now === TITAN_CLIP.stand && titan.change >= 1)) {
      this.stopFollowing(titan);
      this.standAtWall(titan, target);
      return;
    }
    if (distance > 120 && !this.land.isClear(titan.x, titan.z, spot.x, spot.z)) {
      titan.planIn -= seconds;
      if ((titan.planIn <= 0 || !titan.way) && this.plan(titan, spot)) titan.planIn = 4;
      if (titan.way && !this.walkWay(titan, seconds, titan.walkSpeed)) return;
    }
    titan.way = null;
    this.steer(titan, dx, dz, titan.walkSpeed, distance, seconds);
  }

  private reach(titan: Titan, seconds: number): void {
    titan.reached += seconds;
    const share = titan.reached / titan.reachSeconds;
    const target = titan.following;
    titan.speed *= Math.exp(-4 * seconds);
    if (target && share < REACH_LOWEST * 0.85) {
      // Aims the hand while bending down, and shuffles a little closer.
      const dx = target.x - titan.x;
      const dz = target.z - titan.z;
      const aim = Math.atan2(-dx, -dz) - Math.atan2(titan.hand.x, titan.hand.z);
      this.face(titan, aim, seconds, 0.9);
      const forward = -Math.sin(titan.yaw) * dx - Math.cos(titan.yaw) * dz;
      const shuffle = clamp((forward - titan.hand.z) * 0.8, -0.4 * titan.walkSpeed, 0.6 * titan.walkSpeed);
      titan.x += -Math.sin(titan.yaw) * shuffle * seconds;
      titan.z += -Math.cos(titan.yaw) * shuffle * seconds;
    }
    if (!titan.handChecked && share >= REACH_LOWEST) {
      titan.handChecked = true;
      const player = this.playerOutside();
      if (player && titan.followsPlayer && target === player && this.catches(titan, player)) this.onCatch?.(titan);
    }
    if (share >= 1) {
      titan.state = titan.following ? 'follow' : 'rest';
      titan.timer = 3;
    }
  }

  /** Whether the hand, now at its lowest, closes on somebody. */
  catches(titan: Titan, body: Body): boolean {
    const ground = this.land.groundAt(body.x, body.z);
    if (body.y - ground > 0.25 * titan.height + 2) return false;
    if (this.handMiss(titan, body) < 0.12 * titan.height + 1.5) return true;
    return Math.hypot(body.x - titan.x, body.z - titan.z) < 0.15 * titan.height + 1;
  }

  // ---- Fighting -------------------------------------------------------------------------

  /** Where the back of a Titan's neck is now, also while it reaches down. */
  napeOf(titan: Titan, out: Nape = { x: 0, y: 0, z: 0, facing: { x: 0, y: 0, z: 0 } }): Nape {
    const { shape } = titan;
    const { neck } = shape.measures;
    const point = shape.toWorld(titan, this.own.set(0, neck.y + NAPE_UP, neck.z - NAPE_BACK), true, this.world);
    out.x = point.x;
    out.y = point.y;
    out.z = point.z;
    const facing = shape.directionToWorld(titan, this.own.set(0, 0, -1), true, this.world);
    out.facing.x = facing.x;
    out.facing.y = facing.y;
    out.facing.z = facing.z;
    return out;
  }

  /**
   * Keeps a body out of the Titans: whoever is inside one is pushed out, and nobody moves
   * further in. Changes the body's velocity for the next step.
   * @param centres middles of balls that make up the body
   */
  fend(centres: readonly Vector3[], radius: number, velocity: Vector3, seconds: number): void {
    for (const titan of this.titans) {
      // While it sinks to its knees, it is in the way of nobody; once down, it is again.
      if (!titan.active || titan.shown < 0.5 || (titan.state === 'fall' && !titan.lying)) continue;
      const [first] = centres;
      if (Math.hypot(first.x - titan.x, first.z - titan.z) > 0.4 * titan.height + radius + 2) continue;
      if (first.y > titan.y + 1.1 * titan.height || first.y < titan.y - 3) continue;
      const forwardX = -Math.sin(titan.yaw) * titan.speed;
      const forwardZ = -Math.cos(titan.yaw) * titan.speed;
      for (const centre of centres) {
        titan.shape.overlap(titan, centre, radius, (out, depth) => {
          // How fast the body moves away from the Titan's skin, the Titan's own walk taken away.
          const away = velocity.dot(out) - (forwardX * out.x + forwardZ * out.z);
          const wanted = Math.min(FEND_SPEED, (0.5 * depth) / seconds);
          if (away < wanted) velocity.addScaledVector(out, wanted - away);
        });
      }
    }
  }

  /**
   * A knife cuts from the wielder's shoulders to where the blade reaches. A cut that passes
   * the back of the neck of a standing Titan, by somebody behind it, counts; one that meets a
   * Titan anywhere else glances off. Townspeople are never cut.
   * @param wielder where the stroke starts; leave out for a cut at one point
   * @returns what it met, or null if only air
   */
  cut(blade: Body, wielder: Body = blade): Cut | null {
    let best: Titan | null = null;
    let bestDistance = Infinity;
    let glanced: Titan | null = null;
    const nape: Nape = { x: 0, y: 0, z: 0, facing: { x: 0, y: 0, z: 0 } };
    const strokeX = blade.x - wielder.x;
    const strokeY = blade.y - wielder.y;
    const strokeZ = blade.z - wielder.z;
    const stroke = strokeX * strokeX + strokeY * strokeY + strokeZ * strokeZ;
    for (const titan of this.titans) {
      if (!titan.holds) continue;
      this.napeOf(titan, nape);
      // Where the stroke comes nearest the nape...
      const fromX = nape.x - wielder.x;
      const fromY = nape.y - wielder.y;
      const fromZ = nape.z - wielder.z;
      const along = stroke > 1e-9 ? Math.min(1, Math.max(0, (fromX * strokeX + fromY * strokeY + fromZ * strokeZ) / stroke)) : 0;
      const distance = Math.hypot(strokeX * along - fromX, strokeY * along - fromY, strokeZ * along - fromZ);
      // ...and whether the one who cuts is behind the neck.
      const apart = Math.hypot(fromX, fromY, fromZ);
      const behind = -(fromX * nape.facing.x + fromY * nape.facing.y + fromZ * nape.facing.z) / Math.max(apart, 1e-6);
      if (distance < KNIFE_REACH + NECK_THICKNESS * titan.size && (behind > FROM_BEHIND || apart < 0.3)) {
        if (distance < bestDistance) {
          best = titan;
          bestDistance = distance;
        }
      } else if (!glanced && this.touches(titan, blade)) {
        glanced = titan;
      }
    }
    if (!best) return glanced && { titan: glanced, neck: false, felled: false };
    const titan = best;
    titan.cuts += 1;
    titan.flinch = 1;
    if (titan.cuts >= titan.cutsNeeded) {
      this.fell(titan);
      return { titan, neck: true, felled: true };
    }
    // Startled out of reaching, it turns to find whoever did it.
    const player = this.calm > 0 ? null : this.playerOutside();
    if (player && !titan.followsPlayer) this.startFollowing(titan, player, true);
    else if (titan.state === 'reach') {
      titan.state = titan.following ? 'follow' : 'rest';
      titan.timer = 3;
    }
    return { titan, neck: true, felled: false };
  }

  /** Whether a point is on or just beside a Titan's body. */
  private touches(titan: Titan, point: Body): boolean {
    const across = Math.hypot(point.x - titan.x, point.z - titan.z);
    return across < titan.radius + 1.2 && point.y > titan.y - 0.5 && point.y < titan.y + titan.height + 0.5;
  }

  private fell(titan: Titan): void {
    this.stopFollowing(titan);
    titan.state = 'fall';
    titan.fallen = 0;
    titan.way = null;
    titan.toWall = false;
  }

  /** Sinks down, lies still, fades away; then another takes its place some minutes later. */
  private fall(titan: Titan, seconds: number, away: number): void {
    const before = titan.fallen / titan.fallSeconds;
    titan.fallen += seconds;
    const share = titan.fallen / titan.fallSeconds;
    for (const [moment, part] of [[FALL_KNEES, 'knees'], [FALL_BODY, 'body']] as const) {
      if (before < moment && share >= moment && away < 1500) this.onFall?.(titan, away, part);
    }
    titan.speed *= Math.exp(-6 * seconds);
    titan.flinch = 0;
    const share2 = 1 - Math.exp(-3 * seconds);
    titan.headYaw -= titan.headYaw * share2;
    titan.headPitch -= titan.headPitch * share2;
    titan.y = this.land.groundAt(titan.x, titan.z);
    this.play(titan, seconds, away);
    if (titan.fallen < titan.fallSeconds + LIES_SECONDS) return;
    titan.shown -= seconds / FADE_SECONDS;
    if (titan.shown > 0) return;
    const index = this.titans.indexOf(titan);
    const next = this.createTitan(titan.id, titan.generation + 1);
    next.returnIn = titan.random.range(RETURN_LEAST, RETURN_MOST);
    this.titans[index] = next;
  }

  // ---- Moving --------------------------------------------------------------------------

  private standStill(titan: Titan, seconds: number): void {
    titan.speed *= Math.exp(-3 * seconds);
    if (titan.speed < 0.02) titan.speed = 0;
    titan.x += -Math.sin(titan.yaw) * titan.speed * seconds;
    titan.z += -Math.cos(titan.yaw) * titan.speed * seconds;
  }

  /** Turns slowly to a direction, as heavy things do. */
  private face(titan: Titan, yaw: number, seconds: number, quickness = 1): void {
    const rate = (0.25 + 0.9 / Math.sqrt(titan.size)) * quickness;
    const turn = turned(yaw - titan.yaw);
    titan.yaw = turned(titan.yaw + clamp(turn * ease(2, seconds), -rate * seconds, rate * seconds));
  }

  private towardsWall(titan: Titan): number {
    const on = this.land.wall.nearest(titan.x, titan.z);
    return Math.atan2(-(on.x - titan.x), -(on.z - titan.z));
  }

  /** Walks in the direction it faces while turning towards a point. */
  private steer(titan: Titan, dx: number, dz: number, pace: number, left: number, seconds: number): void {
    const want = Math.atan2(-dx, -dz);
    const turn = turned(want - titan.yaw);
    this.face(titan, want, seconds);
    let wanted = pace * Math.max(0, Math.cos(turn));
    wanted = Math.min(wanted, Math.max(0, left) * 0.5);
    if (wanted < 0.12) wanted = 0;
    titan.speed += (wanted - titan.speed) * ease(wanted < titan.speed ? 2.5 : 1, seconds);
    titan.x += -Math.sin(titan.yaw) * titan.speed * seconds;
    titan.z += -Math.cos(titan.yaw) * titan.speed * seconds;
  }

  /** Follows the way. @returns true on arriving */
  private walkWay(titan: Titan, seconds: number, pace: number): boolean {
    const { way } = titan;
    if (!way) return true;
    for (;;) {
      const next = titan.corner + 1;
      if (next >= way.x.length) {
        titan.way = null;
        return true;
      }
      const dx = way.x[next] - titan.x;
      const dz = way.z[next] - titan.z;
      const distance = Math.hypot(dx, dz);
      const last = next === way.x.length - 1;
      if (distance < (last ? 1.5 + 0.1 * titan.height : 4 + 0.3 * titan.height)) {
        titan.corner = next;
        continue;
      }
      let left = distance;
      for (let i = next + 1; i < way.x.length; i += 1) left += Math.hypot(way.x[i] - way.x[i - 1], way.z[i] - way.z[i - 1]);
      this.steer(titan, dx, dz, pace, left, seconds);
      return false;
    }
  }

  // ---- Looking alive -----------------------------------------------------------------------

  private play(titan: Titan, seconds: number, away: number): void {
    const { stride } = this.figures[titan.figure];
    const round = (clip: TitanClip): number => {
      if (clip === TITAN_CLIP.walk) return (titan.speed * seconds) / (stride * titan.size);
      if (clip === TITAN_CLIP.reach || clip === TITAN_CLIP.fall) return 0;
      return seconds / (TITAN_CLIP_SECONDS[clip] * Math.pow(titan.size, 0.4));
    };
    const step = round(titan.now);
    if (titan.now === TITAN_CLIP.walk && this.onFootstep && away < 400 && Math.floor(titan.nowTime * 2) !== Math.floor((titan.nowTime + step) * 2)) {
      this.onFootstep(titan, away);
    }
    titan.nowTime = (titan.nowTime + step) % 1;
    titan.beforeTime = (titan.beforeTime + round(titan.before)) % 1;
    if (titan.now === TITAN_CLIP.reach) titan.nowTime = Math.min(0.9999, titan.reached / titan.reachSeconds);
    if (titan.now === TITAN_CLIP.fall) titan.nowTime = Math.min(FALL_LAST, titan.fallen / titan.fallSeconds);
    titan.change = Math.min(1, titan.change + seconds / (titan.state === 'fall' ? 0.35 : 0.7));
    const clip: TitanClip =
      titan.state === 'fall'
        ? TITAN_CLIP.fall
        : titan.state === 'reach'
          ? TITAN_CLIP.reach
          : titan.speed > 0.15
            ? TITAN_CLIP.walk
            : TITAN_CLIP.stand;
    if (clip === titan.now || (titan.change < 1 && clip !== TITAN_CLIP.reach && clip !== TITAN_CLIP.fall)) return;
    titan.before = titan.now;
    titan.beforeTime = titan.nowTime;
    titan.now = clip;
    titan.nowTime = 0;
    titan.change = 0;
  }

  private lookAround(titan: Titan, seconds: number): void {
    let yaw = 0;
    let pitch = 0;
    const target = titan.lookAt;
    if (titan.state === 'reach') {
      pitch = -0.2;
    } else if (target) {
      const aside = turned(Math.atan2(-(target.x - titan.x), -(target.z - titan.z)) - titan.yaw);
      if (Math.abs(aside) < 1.9) {
        yaw = clamp(aside, -1, 1);
        const distance = Math.max(1, Math.hypot(target.x - titan.x, target.z - titan.z));
        pitch = clamp(Math.atan2(target.y - (titan.y + 0.93 * titan.height), distance), -0.7, 0.55);
      }
    } else if (titan.state === 'wall') {
      pitch = 0.45;
    }
    // A cut makes the head jerk down and aside.
    pitch -= 0.55 * titan.flinch;
    yaw += 0.3 * titan.flinch * (titan.cuts % 2 === 0 ? 1 : -1);
    const share = ease(titan.flinch > 0 ? 9 : 1.5, seconds);
    titan.headYaw += (yaw - titan.headYaw) * share;
    titan.headPitch += (pitch - titan.headPitch) * share;
    // The feet follow the slope of the ground under them.
    const reach = 0.12 * titan.height;
    const { x, z } = titan;
    titan.slopeX = (this.land.groundAt(x + reach, z) - this.land.groundAt(x - reach, z)) / (2 * reach);
    titan.slopeZ = (this.land.groundAt(x, z + reach) - this.land.groundAt(x, z - reach)) / (2 * reach);
  }

  // ---- For others who ask ----------------------------------------------------------------

  /**
   * The first Titan on a line of sight.
   * @param direction length 1
   * @param standing leaves out those that fell, as hooks do
   */
  firstOnRay(origin: Vector3, direction: Vector3, reach: number, standing = false): TitanSighting | null {
    let best: Titan | null = null;
    let nearest = reach;
    for (const titan of this.titans) {
      if (!titan.active || titan.shown < 0.5 || (standing && !titan.holds)) continue;
      // First a ball around the whole body, as when it is drawn.
      const middleY = titan.y + 0.5 * titan.height;
      const toX = titan.x - origin.x;
      const toY = middleY - origin.y;
      const toZ = titan.z - origin.z;
      const along = toX * direction.x + toY * direction.y + toZ * direction.z;
      const ball = 0.8 * titan.height + 1;
      if (along < -ball || along - ball > nearest) continue;
      if (toX * toX + toY * toY + toZ * toZ - along * along > ball * ball) continue;
      const distance = titan.shape.meet(titan, origin, direction);
      if (distance >= nearest) continue;
      best = titan;
      nearest = distance;
    }
    return best && { titan: best, distance: nearest, description: this.describe(best) };
  }

  describe(titan: Titan): string {
    const doing: Record<TitanState, string> = {
      rest: 'standing still',
      roam: titan.toWall ? 'walking towards the wall' : 'wandering',
      wall: 'staring at the wall',
      follow: titan.followsPlayer ? 'following you' : 'watching a farmer',
      reach: 'reaching down',
      leave: 'walking away',
      fall: titan.fallen < titan.fallSeconds ? 'falling' : 'lying still',
    };
    const text = doing[titan.state];
    return text.charAt(0).toUpperCase() + text.slice(1);
  }
}
