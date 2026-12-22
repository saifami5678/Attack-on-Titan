import type { Vector3 } from 'three';
import {
  REACH_LOWEST,
  TITAN_CLIP,
  TITAN_CLIP_SECONDS,
  TITAN_WALKING_SPEED,
  type TitanClip,
} from '../people/Clips';
import { REACH_HAND } from '../people/CrowdPoses';
import { turned } from '../people/Footwork';
import { SECONDS_PER_DAY, type SimulationClock } from '../simulation/SimulationClock';
import type { SimulationSystem } from '../simulation/SimulationManager';
import { SeededRandom, hashText } from '../world/WorldSeed';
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

/** Mannequin colours: how much light the skin gives back, in red, green and blue. */
export const TITAN_COLOURS: readonly (readonly [number, number, number])[] = [
  [0.62, 0.58, 0.54],
  [0.5, 0.38, 0.28],
  [0.3, 0.3, 0.31],
  [0.36, 0.24, 0.15],
  [0.12, 0.075, 0.05],
];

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
export interface TitanFigure {
  name: string;
  /** Height in metres at size 1. */
  height: number;
  /** Height of the eyes at size 1. */
  eyes: number;
  /** Metres covered by one round of the walking movement at size 1. */
  stride: number;
}

export type TitanState = 'rest' | 'roam' | 'wall' | 'follow' | 'reach' | 'leave';

/** One Titan. */
export class Titan {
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
  readonly random: SeededRandom;
  /** Metres from the soles to the top of the head. */
  readonly height: number;
  /** How many times bigger than the figure as made. */
  readonly size: number;
  readonly walkSpeed: number;
  readonly reachSeconds: number;
  /** Where the right hand comes lowest while reaching, in the body's own frame (X left, Z forward). */
  readonly hand: { x: number; z: number };

  constructor(
    readonly id: number,
    readonly figure: number,
    readonly colour: number,
    shape: TitanFigure,
    seed: string,
  ) {
    this.random = new SeededRandom(hashText(`titan/${seed}/${id}`));
    // Half of them between eight and seventeen metres; a few small ones and a few of over
    // twenty. Even the biggest walks slower than a running person (see the tests).
    const pick = new SeededRandom(hashText(`titan looks/${seed}/${id}`));
    this.height = 5 + 17 * Math.pow(pick.next(), 1.3);
    this.size = this.height / shape.height;
    this.walkSpeed = TITAN_WALKING_SPEED * Math.sqrt(this.size) * 0.9;
    this.reachSeconds = TITAN_CLIP_SECONDS[TITAN_CLIP.reach] * Math.pow(this.size, 0.4);
    const eyeScale = (shape.eyes / 1.63) * this.size;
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
    this.titans = Array.from({ length: MOST_TITANS }, (_, id) => {
      const figure = hashText(`titan figure/${seed}/${id}`) % figures.length;
      const colour = hashText(`titan colour/${seed}/${id}`) % TITAN_COLOURS.length;
      return new Titan(id, figure, colour, figures[figure], seed);
    });
    this.lastClock = clock.elapsedSeconds;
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
      if (titan.active && titan.shown > 0) nearest = Math.min(nearest, Math.hypot(titan.x - x, titan.z - z));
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
  }

  // ---- Coming and going ---------------------------------------------------------------

  /** Puts the Titans of this day somewhere in the land, at the start and whenever the clock is set. */
  settle(): void {
    for (const titan of this.titans) {
      titan.active = false;
      titan.shown = 0;
    }
    this.muster(true);
  }

  /** Brings Titans in or sends them away until there are as many as the day wants. */
  private muster(atOnce: boolean): void {
    const count = this.countOn(this.day);
    this.titans.forEach((titan, i) => {
      if (i < count && !titan.active) this.arrive(titan, atOnce);
      else if (i >= count && titan.active && titan.state !== 'leave') this.leave(titan);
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
    switch (titan.state) {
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
        const dx = b.x - a.x;
        const dz = b.z - a.z;
        const distance = Math.hypot(dx, dz);
        const room = a.radius + b.radius + 1.5;
        if (distance >= room) continue;
        const push = (room - distance) / 2 / Math.max(1e-6, distance);
        const [px, pz] = distance < 1e-6 ? [room / 2, 0] : [dx * push, dz * push];
        a.x -= px;
        a.z -= pz;
        b.x += px;
        b.z += pz;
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
    if (titan.state === 'reach' || titan.state === 'leave' || titan.shown < 0.5) return;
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
      if (clip === TITAN_CLIP.reach) return 0;
      return seconds / (TITAN_CLIP_SECONDS[clip] * Math.pow(titan.size, 0.4));
    };
    const step = round(titan.now);
    if (titan.now === TITAN_CLIP.walk && this.onFootstep && away < 400 && Math.floor(titan.nowTime * 2) !== Math.floor((titan.nowTime + step) * 2)) {
      this.onFootstep(titan, away);
    }
    titan.nowTime = (titan.nowTime + step) % 1;
    titan.beforeTime = (titan.beforeTime + round(titan.before)) % 1;
    if (titan.now === TITAN_CLIP.reach) titan.nowTime = Math.min(0.9999, titan.reached / titan.reachSeconds);
    titan.change = Math.min(1, titan.change + seconds / 0.7);
    const clip: TitanClip =
      titan.state === 'reach' ? TITAN_CLIP.reach : titan.speed > 0.15 ? TITAN_CLIP.walk : TITAN_CLIP.stand;
    if (clip === titan.now || (titan.change < 1 && clip !== TITAN_CLIP.reach)) return;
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
    const share = ease(1.5, seconds);
    titan.headYaw += (yaw - titan.headYaw) * share;
    titan.headPitch += (pitch - titan.headPitch) * share;
    // The feet follow the slope of the ground under them.
    const reach = 0.12 * titan.height;
    const { x, z } = titan;
    titan.slopeX = (this.land.groundAt(x + reach, z) - this.land.groundAt(x - reach, z)) / (2 * reach);
    titan.slopeZ = (this.land.groundAt(x, z + reach) - this.land.groundAt(x, z - reach)) / (2 * reach);
  }

  // ---- For others who ask ----------------------------------------------------------------

  /** The first Titan on a line of sight. */
  firstOnRay(origin: Vector3, direction: Vector3, reach: number): TitanSighting | null {
    let best: Titan | null = null;
    let nearest = reach;
    const flat = Math.hypot(direction.x, direction.z);
    for (const titan of this.titans) {
      if (!titan.active || titan.shown < 0.5) continue;
      const dx = titan.x - origin.x;
      const dz = titan.z - origin.z;
      const distance = flat > 1e-4 ? (dx * direction.x + dz * direction.z) / (flat * flat) : origin.y - titan.y - titan.height;
      if (distance <= 0 || distance >= nearest) continue;
      const missX = dx - direction.x * distance;
      const missZ = dz - direction.z * distance;
      const y = origin.y + direction.y * distance - titan.y;
      if (Math.hypot(missX, missZ) > titan.radius + 0.4 || y < -0.5 || y > titan.height + 0.3) continue;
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
    };
    const text = doing[titan.state];
    return text.charAt(0).toUpperCase() + text.slice(1);
  }
}
