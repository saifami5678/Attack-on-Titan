import type { Vector3 } from 'three';
import type { SimulationClock } from '../../simulation/SimulationClock';
import type { SimulationSystem } from '../../simulation/SimulationManager';
import { SeededRandom, hashText } from '../../world/WorldSeed';
import { turned } from '../Footwork';
import { smoothstep } from '../Gait';
import { CLIP, CLIP_SECONDS, type Clip } from '../Clips';
import { dutyAt, towards, type Duty, type Resident, type Spot } from './Residents';
import type { Path, StreetMap, StreetSpot } from './StreetMap';

/** People this close to the viewer give way to each other and are moved on every step. */
const CLOSE = 60;
/** Everybody else is moved on every sixth step, which nobody can see from there. */
const REST = 6;
/** A walker aims at a point this far ahead on the way, which rounds off corners. */
const LOOK_AHEAD = 1.1;
/** Two people passing each other keep their middles at least this far apart. */
const APART = 0.68;
/** Within this distance people notice the viewer. */
const NOTICES = 7;
/** Seconds that somebody waits behind an obstacle before squeezing past it. */
const PATIENCE = 6;
/** Further from the viewer than this, people may be moved along when the clock runs too fast to walk. */
const UNSEEN = 120;
/** Walks that take more hours than this of the world's clock are shortened if nobody sees it. */
const LONG_WALK = 1.6;
/** A clock that jumps by more seconds than this was set by hand. */
const JUMP = 900;
/** Outside the walls, people run indoors when a Titan comes this close... */
const FLEE = 260;
/** ...and stay indoors until none is this close. */
const CALM = 400;

const ease = (rate: number, seconds: number): number => 1 - Math.exp(-rate * seconds);

/** Somebody standing in the way. Only the viewer's own body is not a townsperson. */
export interface Body {
  x: number;
  y: number;
  z: number;
}

/** One person of the town, wherever they are right now. */
export class Townsperson implements Body {
  x = 0;
  y = 0;
  z = 0;
  /** Direction the body faces: 0 is north, positive turns left. */
  yaw = 0;
  /** Metres per second. */
  speed = 0;
  /** 0 while inside a house, 1 outside. */
  shown = 0;
  /** Two movements that blend into each other, and how far each has played (0 to 1). */
  before: Clip = CLIP.stand;
  beforeTime = 0;
  now: Clip = CLIP.stand;
  nowTime = 0;
  change = 1;
  headYaw = 0;
  headPitch = 0;
  /** How much the ground rises per metre to the east and to the south. */
  slopeX = 0;
  slopeZ = 0;

  duty = -1;
  stop = -1;
  /** Where this person is, or is going. */
  spot: Spot | null = null;
  path: Path | null = null;
  walked = 0;
  corner = 0;
  /** Metres to the right of the middle of the way. */
  aside = 0;
  /** Metres by which somebody in the way pushes this person aside. */
  dodge = 0;
  /** Seconds of standing in front of an obstacle. */
  waiting = 0;
  /** Seconds left at this spot. */
  staying = 0;
  /** Will be at this spot as soon as nobody can see the change. */
  vanishing: Spot | null = null;
  /** Keeping indoors, or hurrying there, because a Titan is near. */
  sheltered = false;
  /** Running for shelter right now. */
  fleeing = false;
  thinkIn = 0;
  readonly random: SeededRandom;

  constructor(
    readonly id: number,
    readonly resident: Resident,
  ) {
    this.random = new SeededRandom(hashText(`behaviour/${id}`));
    this.thinkIn = this.random.next();
    this.beforeTime = this.random.next();
    this.nowTime = this.random.next();
  }

  get isInside(): boolean {
    return this.path === null && this.spot?.doing === 'inside';
  }
}

export interface PopulationReport {
  total: number;
  outside: number;
  walking: number;
  /** Keeping indoors, or running there, because of a Titan. */
  sheltered: number;
}

/** What somebody is doing, for people who ask. */
export interface TownspersonReport {
  person: Townsperson;
  distance: number;
  role: string;
  activity: string;
}

/** Moves the townspeople through their day. */
export class Population implements SimulationSystem {
  readonly name = 'townspeople';
  readonly people: Townsperson[];
  /** Where the viewer's eyes are, and the player's body if there is one. */
  readonly viewer = { x: 0, y: 0, z: 0 };
  player: Body | null = null;
  /** Called for every step that somebody takes near the viewer. */
  onFootstep: ((person: Townsperson, distance: number) => void) | null = null;
  /** Metres from a spot to the nearest Titan. */
  dangerAt: (x: number, z: number) => number = () => Infinity;
  /** Whether a spot lies inside the walls, where no Titan comes. */
  isSafe: (x: number, z: number) => boolean = () => true;
  private readonly near: Townsperson[] = [];
  private ticks = 0;
  private lastClock: number;
  private seconds = 0;

  /**
   * @param strideOf metres that a figure covers during one round of the walking or running movement
   */
  constructor(
    residents: readonly Resident[],
    private readonly streets: StreetMap,
    private readonly groundAt: (x: number, z: number) => number,
    private readonly clock: SimulationClock,
    private readonly strideOf: (figure: number, running: boolean) => number,
  ) {
    this.people = residents.filter(({ duties }) => duties.length > 0).map((resident, id) => new Townsperson(id, resident));
    this.lastClock = clock.elapsedSeconds;
    this.settle();
  }

  get report(): PopulationReport {
    const outside = this.people.filter((person) => !person.isInside);
    return {
      total: this.people.length,
      outside: outside.length,
      walking: outside.filter(({ path }) => path).length,
      sheltered: this.people.filter(({ sheltered }) => sheltered).length,
    };
  }

  /** People who are close enough to bump into, for the player's controller. */
  get closeBy(): readonly Townsperson[] {
    return this.near;
  }

  private get hoursPerSecond(): number {
    return this.clock.rate / 3600;
  }

  step(realSeconds: number, simulatedSeconds: number): void {
    const now = this.clock.elapsedSeconds;
    const jumped = Math.abs(now - this.lastClock - simulatedSeconds) > JUMP;
    this.lastClock = now;
    if (jumped) this.settle();
    this.ticks += 1;
    this.seconds += realSeconds;
    const { near, viewer, people } = this;
    near.length = 0;
    for (const person of people) {
      const away = Math.hypot(person.x - viewer.x, person.z - viewer.z);
      if (away < CLOSE && person.shown > 0) near.push(person);
    }
    for (const person of people) {
      const away = Math.hypot(person.x - viewer.x, person.z - viewer.z);
      const isClose = away < CLOSE;
      if (!isClose && (this.ticks + person.id) % REST !== 0) continue;
      this.update(person, isClose ? realSeconds : realSeconds * REST, isClose, away);
    }
  }

  private update(person: Townsperson, seconds: number, isClose: boolean, away: number): void {
    person.thinkIn -= seconds;
    if (person.thinkIn <= 0) {
      person.thinkIn += 0.8 + person.random.next() * 0.4;
      this.think(person, away);
    }
    if (person.path) this.walk(person, seconds, isClose, away);
    else this.stay(person, seconds);
    if (person.isInside && person.shown <= 0) return;

    const hidden = person.isInside || person.vanishing !== null;
    person.shown = Math.min(1, Math.max(0, person.shown + (hidden ? -2.2 : 2.2) * seconds));
    if (person.vanishing && person.shown <= 0) {
      this.place(person, person.vanishing);
      person.vanishing = null;
    }
    this.play(person, seconds);
    person.y = this.groundAt(person.x, person.z);
    if (!isClose) return;
    this.lookAround(person, seconds, away);
    if ((this.ticks + person.id) % 4 === 0) {
      const { x, z } = person;
      person.slopeX = (this.groundAt(x + 0.4, z) - this.groundAt(x - 0.4, z)) / 0.8;
      person.slopeZ = (this.groundAt(x, z + 0.4) - this.groundAt(x, z - 0.4)) / 0.8;
    }
  }

  // ---- Deciding what to do -------------------------------------------------------

  private currentDuty({ resident, duty }: Townsperson): Duty {
    return resident.duties[duty];
  }

  /** About once a second: has the hour for something else come, or is it time to move on? */
  private think(person: Townsperson, away: number): void {
    if (person.vanishing) return;
    if (this.takeCover(person, away)) return;
    const { index } = dutyAt(person.resident, this.clock.hourOfDay);
    if (index !== person.duty) {
      person.duty = index;
      person.stop = -1;
    } else if (person.path || person.staying > 0 || this.currentDuty(person).spots.length < 2) {
      return;
    }
    const next = this.nextSpot(person);
    if (next) this.sendTo(person, next, away);
  }

  /** The next free spot of the current duty, or null if others are at all of them. */
  private nextSpot(person: Townsperson): Spot | null {
    const { spots } = this.currentDuty(person);
    for (let i = 1; i <= spots.length; i += 1) {
      const stop = (person.stop + i + spots.length) % spots.length;
      const spot = spots[stop];
      if (spot === person.spot || (spot.holder >= 0 && spot.holder !== person.id)) continue;
      person.stop = stop;
      return spot;
    }
    return null;
  }

  /**
   * Outside the walls, people run indoors when a Titan comes near, and stay there until
   * the land is calm again. @returns true while they do
   */
  private takeCover(person: Townsperson, away: number): boolean {
    const danger = this.dangerAt(person.x, person.z);
    if (person.sheltered) {
      if (danger < CALM) return true;
      person.sheltered = false;
      person.fleeing = false;
      // Back to whatever the hour says.
      person.duty = -1;
      return false;
    }
    if (!(danger < FLEE) || this.isSafe(person.x, person.z)) return false;
    person.sheltered = true;
    if (person.isInside) return true;
    const shelter = this.shelterOf(person);
    if (!shelter) {
      person.sheltered = false;
      return false;
    }
    this.reserve(person, shelter);
    const from = this.streetAt(person);
    const path = from && this.wayBetween(person, from, shelter);
    if (path) {
      this.setOut(person, path);
      person.fleeing = true;
    } else {
      person.path = null;
      if (person.shown > 0 && away < UNSEEN) person.vanishing = shelter;
      else this.place(person, shelter);
    }
    return true;
  }

  /** The nearest door that this person may go in by: their own, or a neighbour's they visit. */
  private shelterOf(person: Townsperson): Spot | null {
    let best: Spot | null = null;
    let nearest = Infinity;
    for (const { spots } of person.resident.duties) {
      for (const spot of spots) {
        if (spot.doing !== 'inside') continue;
        const distance = Math.hypot(spot.x - person.x, spot.z - person.z);
        if (distance < nearest) {
          best = spot;
          nearest = distance;
        }
      }
    }
    return best;
  }

  private reserve(person: Townsperson, spot: Spot): void {
    if (person.spot && person.spot.holder === person.id) person.spot.holder = -1;
    spot.holder = person.id;
    person.spot = spot;
  }

  private sendTo(person: Townsperson, spot: Spot, away: number): void {
    const from = this.streetAt(person);
    const path = from && this.wayBetween(person, from, spot);
    const hours = path ? (path.length / person.resident.pace) * this.hoursPerSecond : Infinity;
    if (path && (hours < LONG_WALK || (away < UNSEEN && this.hoursPerSecond < 0.12))) {
      this.reserve(person, spot);
      this.setOut(person, path);
      return;
    }
    this.reserve(person, spot);
    person.path = null;
    // Far too little time to walk: fade away here and appear there.
    if (person.shown > 0 && away < UNSEEN) person.vanishing = spot;
    else this.place(person, spot);
  }

  private streetAt(person: Townsperson): StreetSpot | null {
    if (!person.path && person.spot) return person.spot.join;
    return this.streets.join(person.x, person.z);
  }

  /** The whole way from where somebody is, over the streets, to a spot beside them. */
  private wayBetween(start: { x: number; z: number }, from: StreetSpot, to: Spot): Path | null {
    const streets = this.streets.route(from, to.join);
    if (!streets) return null;
    const path: Path = { x: [start.x], z: [start.z], at: [0], room: [], length: 0 };
    const add = (x: number, z: number, room: number): void => {
      const last = path.x.length - 1;
      const step = Math.hypot(x - path.x[last], z - path.z[last]);
      if (step < 0.02) return;
      path.x.push(x);
      path.z.push(z);
      path.length += step;
      path.at.push(path.length);
      path.room.push(room);
    };
    streets.x.forEach((x, i) => add(x, streets.z[i], i === 0 ? 0 : streets.room[i - 1]));
    add(to.x, to.z, 0);
    path.room.push(0);
    return path;
  }

  private setOut(person: Townsperson, path: Path): void {
    person.path = path;
    person.walked = 0;
    person.corner = 0;
    person.aside = 0;
    person.dodge = 0;
    person.waiting = 0;
  }

  private place(person: Townsperson, spot: Spot): void {
    person.x = spot.x;
    person.z = spot.z;
    person.y = this.groundAt(spot.x, spot.z);
    person.yaw = spot.facing;
    this.arrive(person);
  }

  private arrive(person: Townsperson): void {
    person.path = null;
    person.dodge = 0;
    person.fleeing = false;
    person.staying = this.currentDuty(person).stay * (0.6 + 0.8 * person.random.next());
  }

  /**
   * Puts everybody where they would be at this hour, some of them halfway along a street.
   * Used at the start and whenever the clock is set.
   */
  settle(): void {
    const { hourOfDay } = this.clock;
    for (const person of this.people) {
      if (person.spot?.holder === person.id) person.spot.holder = -1;
      person.spot = null;
    }
    for (const person of this.people) {
      const { resident } = person;
      const { index, since } = dutyAt(resident, hourOfDay);
      const seconds = since / this.hoursPerSecond;
      person.duty = index;
      person.vanishing = null;
      person.sheltered = false;
      person.fleeing = false;
      const { spots, stay } = this.currentDuty(person);
      person.stop = (spots.length > 1 ? Math.floor(seconds / (stay + 25)) : 0) % spots.length - 1;
      const previous = resident.duties[(index + resident.duties.length - 1) % resident.duties.length];
      const start = previous.spots[previous.spots.length - 1];
      const spot = this.nextSpot(person);
      const metres = seconds * resident.pace;
      if (!spot) {
        // Others are already there, so this person has not left yet.
        person.spot = start;
        this.place(person, start);
      } else {
        this.reserve(person, spot);
        const path = metres < 600 && previous !== this.currentDuty(person) ? this.wayBetween(start, start.join, spot) : null;
        if (path && metres < path.length) {
          this.setOut(person, path);
          person.walked = metres;
          this.putOnWay(person);
        } else {
          this.place(person, spot);
          person.staying *= person.random.next();
        }
      }
      person.shown = person.isInside ? 0 : 1;
      person.now = person.path ? CLIP.walk : this.clipFor(person);
      person.change = 1;
      person.speed = person.path ? resident.pace : 0;
    }
  }

  // ---- Walking -----------------------------------------------------------------------

  /** Finds the piece of the way that lies a certain number of metres from its start. */
  private cornerBefore(path: Path, metres: number, from: number): number {
    let corner = from;
    while (corner < path.x.length - 2 && path.at[corner + 1] <= metres) corner += 1;
    return corner;
  }

  /** How far to the right of the middle this person walks, less near doors and stalls. */
  private ownSide({ resident, aside, path, walked }: Townsperson): number {
    if (!path) return 0;
    return aside * resident.side * smoothstep(0, 3, walked) * smoothstep(0, 3, path.length - walked);
  }

  private putOnWay(person: Townsperson): void {
    const { path } = person;
    if (!path) return;
    const i = this.cornerBefore(path, person.walked, 0);
    person.corner = i;
    const piece = Math.max(1e-6, path.at[i + 1] - path.at[i]);
    const [dx, dz] = [(path.x[i + 1] - path.x[i]) / piece, (path.z[i + 1] - path.z[i]) / piece];
    const along = person.walked - path.at[i];
    person.aside = path.room[i];
    const side = this.ownSide(person);
    person.x = path.x[i] + dx * along - dz * side;
    person.z = path.z[i] + dz * along + dx * side;
    person.y = this.groundAt(person.x, person.z);
    person.yaw = Math.atan2(-dx, -dz);
  }

  private walk(person: Townsperson, seconds: number, isClose: boolean, away: number): void {
    const { path, resident } = person;
    if (!path) return;
    const goal = Math.min(path.length, person.walked + LOOK_AHEAD);
    const i = this.cornerBefore(path, goal, person.corner);
    const here = this.cornerBefore(path, person.walked, person.corner);
    person.corner = here;
    const piece = Math.max(1e-6, path.at[i + 1] - path.at[i]);
    const [dx, dz] = [(path.x[i + 1] - path.x[i]) / piece, (path.z[i + 1] - path.z[i]) / piece];
    person.aside += Math.max(-seconds, Math.min(seconds, path.room[i] - person.aside));
    const side = this.ownSide(person) + person.dodge;
    const along = goal - path.at[i];
    const toX = path.x[i] + dx * along - dz * side - person.x;
    const toZ = path.z[i] + dz * along + dx * side - person.z;
    const distance = Math.hypot(toX, toZ);
    const left = path.length - person.walked;
    if (left < LOOK_AHEAD && distance < 0.07 + person.speed * seconds) {
      this.arrive(person);
      return;
    }
    const [wayX, wayZ] = [toX / Math.max(1e-6, distance), toZ / Math.max(1e-6, distance)];
    const turn = turned(Math.atan2(-wayX, -wayZ) - person.yaw);
    person.yaw = turned(person.yaw + Math.max(-3.4 * seconds, Math.min(3.4 * seconds, turn * ease(7, seconds))));

    // Running for shelter: as fast as each person can.
    const pace = person.fleeing ? Math.min(3.7, resident.pace * 2.5) : resident.pace;
    let wanted = pace * Math.max(0.2, Math.cos(turn));
    wanted = Math.min(wanted, 0.35 + left * 0.9);
    if (isClose) wanted *= this.giveWay(person, wayX, wayZ, seconds);
    person.speed += (wanted - person.speed) * ease(wanted < person.speed ? 9 : 4, seconds);
    const move = Math.min(distance, person.speed * seconds);
    person.x += wayX * move;
    person.z += wayZ * move;
    // Progress is measured along the way. A walker who was pushed far aside first comes back.
    const progress = Math.max(0.25, wayX * dx + wayZ * dz);
    if (distance < LOOK_AHEAD * 2.2) person.walked = Math.min(path.length, person.walked + move * progress);
    // Where the way folds back on itself, the point ahead lies close by in a straight line.
    // Somebody who reached it would only creep on, so it moves on ahead of them.
    const short = LOOK_AHEAD / 2 - (distance - move);
    if (short > 0) person.walked = Math.min(path.length, person.walked + short);
    this.countStep(person, move, away);
  }

  /** Tells the sound system about each foot that comes down. */
  private countStep(person: Townsperson, move: number, away: number): void {
    if (!this.onFootstep || away > 16 || (person.now !== CLIP.walk && person.now !== CLIP.run)) return;
    const { looks } = person.resident;
    const rounds = move / (this.strideOf(looks.figure, person.now === CLIP.run) * looks.size);
    if (Math.floor(person.nowTime * 2) !== Math.floor((person.nowTime + rounds) * 2)) this.onFootstep(person, away);
  }

  /** Steps aside for others and for the player. @returns share of the usual speed that is left */
  private giveWay(person: Townsperson, wayX: number, wayZ: number, seconds: number): number {
    let free = 1;
    let push = 0;
    const meet = (other: Body, headingX: number, headingZ: number): void => {
      const dx = other.x - person.x;
      const dz = other.z - person.z;
      if (Math.abs(dx) > 2.4 || Math.abs(dz) > 2.4 || Math.abs(other.y - person.y) > 1.5) return;
      const ahead = dx * wayX + dz * wayZ;
      const right = -dx * wayZ + dz * wayX;
      if (ahead < 0.02 || ahead > 2.3 || Math.abs(right) > APART) return;
      // Somebody walking the same way at the same speed is not in the way.
      const closing = person.speed - (headingX * wayX + headingZ * wayZ);
      if (closing < 0.15 && ahead > 0.9) return;
      const turnRight = Math.abs(right) < 0.16 ? person.waiting < PATIENCE / 2 : right < 0;
      const missing = APART - Math.abs(right);
      const urgency = 1 - smoothstep(0.9, 2.3, ahead);
      push += (turnRight ? missing : -missing) * (0.35 + 0.65 * urgency);
      if (Math.abs(right) < 0.5) free = Math.min(free, smoothstep(0.42, 1, ahead));
    };
    for (const other of this.near) {
      if (other === person || other.shown < 0.5) continue;
      const speed = other.path ? other.speed : 0;
      meet(other, -Math.sin(other.yaw) * speed, -Math.cos(other.yaw) * speed);
    }
    if (this.player) meet(this.player, 0, 0);
    person.waiting = free < 0.25 ? person.waiting + seconds : Math.max(0, person.waiting - seconds * 0.5);
    const limit = 1.1;
    const wanted = push === 0 ? 0 : Math.max(-limit, Math.min(limit, person.dodge + push));
    person.dodge += (wanted - person.dodge) * ease(push === 0 ? 0.9 : 3.2, seconds);
    return person.waiting > PATIENCE ? Math.max(0.5, free) : free;
  }

  // ---- Being somewhere ------------------------------------------------------------------

  private stay(person: Townsperson, seconds: number): void {
    person.speed *= Math.exp(-8 * seconds);
    person.staying -= seconds;
    if (person.spot) person.yaw = turned(person.yaw + turned(person.spot.facing - person.yaw) * ease(4.5, seconds));
  }

  private clipFor(person: Townsperson): Clip {
    const { spot } = person;
    if (person.path) return person.speed > 2.1 ? CLIP.run : person.speed > 0.18 ? CLIP.walk : CLIP.stand;
    if (spot?.doing === 'tend') return CLIP.tend;
    if (spot?.doing === 'hoe') return CLIP.hoe;
    if (spot?.doing !== 'talk') return CLIP.stand;
    // People take turns: one tells something while the others listen.
    const circle = this.currentDuty(person).spots.filter((other) => other.circle === spot.circle);
    const here = circle.filter(({ holder }) => holder >= 0 && this.people[holder].spot?.circle === spot.circle && !this.people[holder].path);
    if (here.length < 2) return CLIP.stand;
    const turn = Math.floor(this.seconds / 6.5 + spot.circle * 0.37) % here.length;
    return here[turn] === spot ? CLIP.talk : CLIP.stand;
  }

  /** Plays the movement that belongs to what somebody does, blending from the one before. */
  private play(person: Townsperson, seconds: number): void {
    const { looks } = person.resident;
    const round = (clip: Clip): number =>
      clip === CLIP.walk || clip === CLIP.run
        ? (person.speed * seconds) / (this.strideOf(looks.figure, clip === CLIP.run) * looks.size)
        : seconds / CLIP_SECONDS[clip];
    person.nowTime = (person.nowTime + round(person.now)) % 1;
    person.beforeTime = (person.beforeTime + round(person.before)) % 1;
    person.change = Math.min(1, person.change + seconds / 0.35);
    const clip = this.clipFor(person);
    if (clip === person.now || person.change < 1) return;
    person.before = person.now;
    person.beforeTime = person.nowTime;
    person.now = clip;
    person.change = 0;
  }

  /** People look at somebody who comes close, some longer than others. */
  private lookAround(person: Townsperson, seconds: number, away: number): void {
    const { viewer, player } = this;
    let yaw = 0;
    let pitch = 0;
    const busy = person.now === CLIP.hoe || person.now === CLIP.tend;
    if (player && away < NOTICES) {
      const curious = (this.seconds * 0.09 + person.id * 0.381) % 1;
      if (away < 2.4 || curious < (busy ? 0.25 : 0.45)) {
        const target = towards(person.x, person.z, player.x, player.z);
        const aside = turned(target - person.yaw);
        if (Math.abs(aside) < 1.75) {
          yaw = Math.max(-1.15, Math.min(1.15, aside));
          const distance = Math.hypot(player.x - person.x, player.z - person.z);
          pitch = Math.max(-0.5, Math.min(0.4, (player.y - person.y) / Math.max(0.8, distance)));
          if (busy) pitch += 0.35;
        }
      }
    }
    void viewer;
    const share = ease(3.5, seconds);
    person.headYaw += (yaw - person.headYaw) * share;
    person.headPitch += (pitch - person.headPitch) * share;
  }

  // ---- For others who ask ------------------------------------------------------------------

  /** The first person on a line of sight. */
  firstOnRay(origin: Vector3, direction: Vector3, reach: number): TownspersonReport | null {
    let best: Townsperson | null = null;
    let nearest = reach;
    const flat = Math.hypot(direction.x, direction.z);
    for (const person of this.people) {
      if (person.shown < 0.5) continue;
      const dx = person.x - origin.x;
      const dz = person.z - origin.z;
      const height = 1.75 * person.resident.looks.size;
      // Everybody is an upright cylinder; looking straight down, only its top can be hit.
      const distance = flat > 1e-4 ? (dx * direction.x + dz * direction.z) / (flat * flat) : origin.y - person.y - height;
      if (distance <= 0 || distance >= nearest) continue;
      const missX = dx - direction.x * distance;
      const missZ = dz - direction.z * distance;
      const y = origin.y + direction.y * distance - person.y;
      if (Math.hypot(missX, missZ) > 0.32 || y < -0.1 || y > height + 0.1) continue;
      best = person;
      nearest = distance;
    }
    return best && { person: best, distance: nearest, ...this.describe(best) };
  }

  describe(person: Townsperson): { role: string; activity: string } {
    const { name } = this.currentDuty(person);
    const roles = { seller: 'Market seller', shopper: 'Townsperson', craftsperson: 'Craftsperson', neighbour: 'Townsperson', guard: 'Guard', farmer: 'Farmer' };
    if (person.fleeing) return { role: roles[person.resident.role], activity: 'Running from a Titan' };
    return { role: roles[person.resident.role], activity: person.path ? `On the way: ${name.toLowerCase()}` : name };
  }
}
