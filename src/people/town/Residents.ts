import { HALL, HOUSE_TYPES, BARN, frontBays } from '../../world/landscape/HouseTypes';
import type { LandscapePlan } from '../../world/landscape/Landscape';
import type { Placement } from '../../world/landscape/TownPlan';
import type { PlacedProp } from '../../world/structures/PropPlacement';
import { PROP } from '../../world/structures/PropShapes';
import { hashText, type SeededRandom, type WorldSeed } from '../../world/WorldSeed';
import type { Obstacles } from './Obstacles';
import { SQUARE_RINGS, type StreetMap, type StreetSpot } from './StreetMap';

/** What somebody does while being somewhere. */
export type Doing = 'inside' | 'stand' | 'talk' | 'tend' | 'hoe';

/** A place for one person. */
export interface Spot {
  x: number;
  z: number;
  /** Direction to face: 0 is north, positive turns left. */
  facing: number;
  doing: Doing;
  /** Where one leaves the street to get here. */
  join: StreetSpot;
  /** People who talk with each other share a circle. */
  circle: number;
  /** Number of the resident who is here or on the way here, or -1. */
  holder: number;
}

/** What a resident does from a certain hour on, until the next duty begins. */
export interface Duty {
  from: number;
  name: string;
  /** Visited one after the other. */
  spots: Spot[];
  /** Seconds (of motion, not of the world's clock) to stay at each spot. */
  stay: number;
}

export const ROLES = ['seller', 'shopper', 'craftsperson', 'neighbour', 'guard', 'farmer'] as const;
export type Role = (typeof ROLES)[number];

/** The figures made by tools/build-townspeople.mjs, in the order of the file. */
export const FIGURES = [
  'labourer', 'baker', 'elder', 'guard', 'farmer', 'townswoman', 'weaver', 'grandmother', 'gardener',
] as const;
type Figure = (typeof FIGURES)[number];

export interface Looks {
  /** Index in FIGURES. */
  figure: number;
  /** Taller or shorter than the figure: about 0.95 to 1.05. */
  size: number;
  /** Index in CLOTH_COLOURS for the shirt, and for trousers or skirt. */
  top: number;
  bottom: number;
  /** Index in HAIR_COLOURS. */
  hair: number;
}

export interface Resident {
  role: Role;
  looks: Looks;
  /** Comfortable walking speed in metres per second. */
  pace: number;
  /** Which part of the street this person likes to use, 0.4 (near the middle) to 1. */
  side: number;
  /** In order of the hour they begin. Before the first one, yesterday's last one goes on. */
  duties: Duty[];
}

/** Colours that people could dye with plants: how much red, green and blue light cloth gives back. */
export const CLOTH_COLOURS: readonly (readonly [number, number, number])[] = [
  [0.62, 0.56, 0.44], [0.72, 0.69, 0.61], [0.46, 0.29, 0.1], [0.34, 0.12, 0.06], [0.29, 0.055, 0.045],
  [0.15, 0.17, 0.065], [0.065, 0.11, 0.055], [0.075, 0.13, 0.23], [0.12, 0.14, 0.175], [0.19, 0.12, 0.065],
  [0.095, 0.062, 0.038], [0.062, 0.058, 0.056], [0.27, 0.25, 0.225], [0.17, 0.065, 0.1],
];
const SHIRTS = [0, 0, 1, 1, 2, 3, 4, 5, 7, 12, 13, 6];
const TROUSERS = [9, 10, 11, 8, 5, 9, 12, 6];
const SKIRTS = [3, 4, 5, 6, 7, 8, 9, 13, 2, 12];
const UNIFORM = { top: 8, bottom: 11 } as const;

/** The same for hair: black, browns, red, blond, grey and white. */
export const HAIR_COLOURS: readonly (readonly [number, number, number])[] = [
  [0.022, 0.019, 0.018], [0.05, 0.033, 0.024], [0.105, 0.062, 0.036], [0.2, 0.115, 0.06],
  [0.23, 0.075, 0.03], [0.42, 0.29, 0.14], [0.33, 0.32, 0.31], [0.66, 0.65, 0.63],
];

/** What planning needs to know about the land. */
export interface Countryside {
  groundAt: (x: number, z: number) => number;
  /** Dry, level and free of trees. */
  isOpenLand: (x: number, z: number) => boolean;
}

/** Distance from a house front to somebody who has just come out of the door. */
const DOORSTEP = 0.5;

/** A point given in the own directions of a building or prop. */
function beside({ x, z, yaw }: Placement, across: number, ahead: number): { x: number; z: number } {
  const [cos, sin] = [Math.cos(yaw), Math.sin(yaw)];
  return { x: x + across * cos + ahead * sin, z: z - across * sin + ahead * cos };
}

/** Direction in which somebody at a looks at b. */
export function towards(ax: number, az: number, bx: number, bz: number): number {
  return Math.atan2(-(bx - ax), -(bz - az));
}

/** Finds places for everything people do during a day. */
class Places {
  private circles = 0;

  constructor(
    private readonly streets: StreetMap,
    private readonly obstacles: Obstacles,
  ) {}

  spot(x: number, z: number, facing: number, doing: Doing, circle = -1): Spot | null {
    const join = this.streets.join(x, z);
    return join && { x, z, facing, doing, join, circle, holder: -1 };
  }

  /** In front of a house door. Whoever arrives goes inside. */
  door(house: Placement & { type: number }): Spot | null {
    const { x, z } = beside(house, frontBays(house.type).doorX, HOUSE_TYPES[house.type].depth / 2 + DOORSTEP);
    return this.spot(x, z, house.yaw, 'inside');
  }

  /** A few people standing together. */
  circle(x: number, z: number, people: number, turn: number): Spot[] {
    const circle = this.circles;
    this.circles += 1;
    const radius = people > 2 ? 0.62 : 0.46;
    const spots: Spot[] = [];
    for (let i = 0; i < people; i += 1) {
      const angle = turn + (i / people) * Math.PI * 2;
      const at = { x: x + Math.cos(angle) * radius, z: z + Math.sin(angle) * radius };
      if (!this.obstacles.isFree(at.x, at.z, 0.35)) continue;
      const spot = this.spot(at.x, at.z, towards(at.x, at.z, x, z), 'talk', circle);
      if (spot) spots.push(spot);
    }
    return spots.length > 1 ? spots : [];
  }

  /** At the side of a street, looking across it. */
  roadside(share: number, side: 1 | -1, within: (x: number, z: number) => boolean): Spot | null {
    const join = this.streets.somewhere(share, ({ x, z }) => within(x, z));
    if (!join) return null;
    const course = this.streets.courseAt(join);
    const aside = (course.room + 0.25) * side;
    const x = join.x - course.z * aside;
    const z = join.z + course.x * aside;
    if (!this.obstacles.isFree(x, z, 0.35)) return null;
    return { x, z, facing: towards(x, z, join.x, join.z), doing: 'stand', join, circle: -1, holder: -1 };
  }
}

/** The same things in another order. */
function shuffled<T>(list: readonly T[], random: SeededRandom): T[] {
  const result = [...list];
  for (let i = result.length - 1; i > 0; i -= 1) {
    const j = random.integer(i + 1);
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

const pick = <T>(list: readonly T[], random: SeededRandom): T => list[random.integer(list.length)];

function dress(figure: Figure, random: SeededRandom): Looks {
  const isWoman = figure === 'townswoman' || figure === 'weaver' || figure === 'grandmother';
  const isOld = figure === 'elder' || figure === 'grandmother';
  const top = pick(SHIRTS, random);
  const bottoms = (isWoman ? SKIRTS : TROUSERS).filter((colour) => colour !== top);
  const bottom = pick(bottoms, random);
  const dark = figure === 'guard' || figure === 'weaver' || figure === 'baker' || figure === 'gardener';
  const hair = isOld ? 6 + random.integer(2) : dark ? random.integer(2) : random.integer(6);
  const size = random.range(0.955, 1.045);
  return { figure: FIGURES.indexOf(figure), size, hair, ...(figure === 'guard' ? UNIFORM : { top, bottom }) };
}

const TOWN_FIGURES: readonly Figure[] = [
  'labourer', 'labourer', 'townswoman', 'townswoman', 'townswoman', 'weaver', 'weaver', 'baker', 'elder', 'grandmother',
];
const WORKING_FIGURES: readonly Figure[] = ['labourer', 'labourer', 'baker', 'weaver', 'townswoman', 'baker'];
const FARM_FIGURES: readonly Figure[] = ['farmer', 'gardener'];

/** Decides who lives in this world and what each of them does all day. The same seed gives the same people. */
export function planResidents(
  plan: LandscapePlan,
  props: readonly PlacedProp[],
  streets: StreetMap,
  obstacles: Obstacles,
  land: Countryside,
  seed: WorldSeed,
): Resident[] {
  const random = seed.stream('people/residents');
  const places = new Places(streets, obstacles);
  const { townPlan, town } = plan;
  const { plaza } = townPlan;
  const residents: Resident[] = [];

  const inTown = (x: number, z: number): boolean => Math.hypot(x - town.x, z - town.z) < town.radius - 14;
  const outsideSquare = (x: number, z: number): boolean =>
    inTown(x, z) && Math.hypot(x - plaza.x, z - plaza.z) > SQUARE_RINGS.behind + 6;

  // ---- Homes -------------------------------------------------------------------
  const doors = townPlan.houses.map((house) => places.door(house)).filter((spot) => spot !== null);
  if (doors.length === 0) return residents;
  // People who work on the square live within a few minutes' walk.
  const fromSquare = (spot: Spot): number => Math.hypot(spot.x - plaza.x, spot.z - plaza.z);
  const central = doors.filter((spot) => fromSquare(spot) < 125);
  /** The same door, for one more person. Any number of people can be inside a house. */
  const share = (door: Spot): Spot => ({ ...door });
  const closestDoor = (x: number, z: number): Spot => {
    const apart = (spot: Spot): number => Math.hypot(spot.x - x, spot.z - z);
    return doors.reduce((best, spot) => (apart(spot) < apart(best) ? spot : best));
  };

  // ---- Places to meet, buy and work ----------------------------------------------
  const stalls = props.filter(({ kind }) => kind === PROP.stallA || kind === PROP.stallB);
  const goods: Spot[] = [];
  for (const stall of stalls) {
    for (const across of [-1, 0, 1]) {
      const { x, z } = beside(stall, across * 0.95, 1.42);
      const spot = places.spot(x, z, stall.yaw, across === 0 ? 'tend' : 'stand');
      if (spot) goods.push(spot);
    }
  }
  const { well } = townPlan;
  const water: Spot[] = [];
  for (let i = 0; i < 4; i += 1) {
    const { x, z } = beside(well, Math.cos(i * 1.57 + 0.78) * 1.78, Math.sin(i * 1.57 + 0.78) * 1.78);
    const spot = places.spot(x, z, towards(x, z, well.x, well.z), 'tend');
    if (spot) water.push(spot);
  }
  const circles: Spot[][] = [];
  for (let i = 0; i < 60 && circles.length < 16; i += 1) {
    const angle = random.next() * Math.PI * 2;
    const radius = i % 3 === 0 ? random.range(26, 32.5) : random.range(8.5, 15);
    const x = plaza.x + Math.cos(angle) * radius;
    const z = plaza.z + Math.sin(angle) * radius;
    const tooClose = circles.some(([other]) => Math.hypot(other.x - x, other.z - z) < 4.5);
    if (tooClose || !obstacles.isFree(x, z, 0.95)) continue;
    const spots = places.circle(x, z, random.next() < 0.6 ? 2 : 3, random.next() * 6);
    if (spots.length > 0) circles.push(spots);
  }
  for (let i = 0; i < 120 && circles.length < 46; i += 1) {
    const corner = places.roadside(random.next(), i % 2 === 0 ? 1 : -1, outsideSquare);
    if (!corner) continue;
    const spots = places.circle(corner.x, corner.z, 2, random.next() * 6);
    if (spots.length > 0) circles.push(spots);
  }
  // Neighbours talking on a doorstep, a step out into the street.
  const streetDoors = shuffled(doors.filter(({ x, z }) => outsideSquare(x, z)), random);
  for (let i = 0; i < streetDoors.length && circles.length < 64; i += 1) {
    const door = streetDoors[i];
    const x = door.x + Math.sin(door.facing) * 1.5;
    const z = door.z + Math.cos(door.facing) * 1.5;
    if (!obstacles.isFree(x, z, 0.9)) continue;
    const spots = places.circle(x, z, 2, door.facing + Math.PI / 2 + random.range(-0.4, 0.4));
    if (spots.length > 0) circles.push(spots);
  }
  const corners: Spot[] = [];
  for (let i = 0; i < 240 && corners.length < 100; i += 1) {
    const spot = places.roadside(random.next(), i % 2 === 0 ? 1 : -1, inTown);
    if (spot) corners.push(spot);
  }
  const taverns = shuffled(central, random).slice(0, 4);

  const add = (role: Role, figure: Figure, duties: (Duty | null)[], extra: Partial<Resident> = {}): void => {
    const slow = figure === 'elder' || figure === 'grandmother';
    residents.push({
      role,
      looks: dress(figure, random),
      pace: slow ? random.range(0.85, 1.05) : random.range(1.15, 1.5),
      side: random.range(0.4, 1),
      duties: duties.filter((duty) => duty !== null).sort((a, b) => a.from - b.from),
      ...extra,
    });
  };
  const duty = (from: number, name: string, spots: (Spot | null)[], stay = Infinity): Duty | null => {
    const found = spots.filter((spot) => spot !== null);
    return found.length > 0 ? { from, name, spots: found, stay } : null;
  };
  const meeting = (from: number, name = 'Talking with neighbours'): Duty | null =>
    circles.length > 0 ? duty(from, name, pick(circles, random)) : null;
  const evening = (from: number, home: Spot): (Duty | null)[] => {
    const roll = random.next();
    const late = from + random.range(1.2, 2.2);
    if (roll < 0.35) return [meeting(from), duty(late, 'At home', [home])];
    if (roll < 0.6) return [duty(from, 'At the tavern', [share(pick(taverns, random))]), duty(from + random.range(2, 4), 'At home', [home])];
    return [duty(from, 'At home', [home])];
  };
  const shopping = (from: number): Duty | null => {
    const tour = shuffled(goods, random).slice(0, 4 + random.integer(3));
    if (water.length > 0 && random.next() < 0.4) tour.splice(random.integer(tour.length + 1), 0, pick(water, random));
    return duty(from, 'At the market', tour, random.range(14, 30));
  };
  const stroll = (from: number): Duty | null =>
    duty(from, 'Taking a walk', shuffled(corners, random).slice(0, 6), random.range(5, 14));
  const errand = (from: number): Duty | null =>
    duty(from, 'Visiting a neighbour', [share(pick(doors, random))]);

  // ---- The market ------------------------------------------------------------------
  for (const stall of stalls) {
    const { x, z } = beside(stall, random.range(-0.5, 0.5), -0.68);
    const counter = places.spot(x, z, stall.yaw + Math.PI, 'tend');
    if (!counter) continue;
    const home = share(pick(central, random));
    add('seller', pick(WORKING_FIGURES, random), [
      duty(random.range(6.3, 7.4), 'Selling goods', [counter]),
      ...evening(random.range(17.4, 18.4), home),
    ]);
  }

  // ---- Work in front of the houses -----------------------------------------------------
  const benches = props.filter(({ kind, x, z }) => (kind === PROP.barrel || kind === PROP.crates) && outsideSquare(x, z));
  const workshops: Spot[] = [];
  for (const bench of shuffled(benches, random)) {
    if (workshops.length >= 44) break;
    const { x, z } = beside({ ...bench, yaw: bench.kind === PROP.barrel ? closestDoor(bench.x, bench.z).facing : bench.yaw }, bench.kind === PROP.crates ? 0.35 : 0, 0.78);
    if (!obstacles.isFree(x, z, 0.3)) continue;
    const spot = places.spot(x, z, towards(x, z, bench.x, bench.z), 'tend');
    if (spot && !workshops.some((other) => Math.hypot(other.x - x, other.z - z) < 1.2)) workshops.push(spot);
  }
  for (const workshop of workshops) {
    const home = share(closestDoor(workshop.x, workshop.z));
    const noon = random.range(11.6, 12.6);
    add('craftsperson', pick(WORKING_FIGURES, random), [
      duty(random.range(6.6, 8.2), 'At work', [workshop]),
      random.next() < 0.5 ? meeting(noon) : duty(noon, 'Having lunch', [share(home)]),
      duty(random.range(13, 13.8), 'At work', [workshop]),
      ...evening(random.range(17.2, 18.6), home),
    ]);
  }

  // ---- Shoppers and neighbours -----------------------------------------------------------
  for (let i = 0; i < 96; i += 1) {
    const home = share(pick(random.next() < 0.7 ? central : doors, random));
    const morning = random.range(7, 13.5);
    add('shopper', pick(TOWN_FIGURES, random), [
      shopping(morning),
      random.next() < 0.45 ? meeting(morning + random.range(1.6, 2.6)) : null,
      duty(morning + random.range(3, 3.8), 'At home', [share(home)]),
      random.next() < 0.5 ? stroll(random.range(17, 18)) : null,
      ...evening(random.range(18.2, 20), home),
    ]);
  }
  for (let i = 0; i < 92; i += 1) {
    const home = share(pick(doors, random));
    const morning = random.range(6.8, 10.5);
    add('neighbour', pick(TOWN_FIGURES, random), [
      random.next() < 0.5 ? errand(morning) : stroll(morning),
      duty(random.range(11.8, 13), 'Having lunch', [share(home)]),
      random.next() < 0.5 ? stroll(random.range(14, 15)) : errand(random.range(13.6, 15.4)),
      random.next() < 0.5 ? meeting(random.range(16, 17.4)) : shopping(random.range(15.8, 17)),
      ...evening(random.range(18.4, 20.4), home),
    ]);
  }

  // ---- Carriers --------------------------------------------------------------------------
  // They bring goods from the market to houses all day, so the streets are never empty.
  const delivery = (from: number): Duty | null => {
    const market = (): Spot | null => (goods.length > 0 ? pick(goods, random) : null);
    const house = (): Spot => share(pick(doors, random));
    return duty(from, 'Carrying goods', [market(), house(), house(), market(), house()], random.range(10, 25));
  };
  for (let i = 0; i < 22; i += 1) {
    const home = share(pick(doors, random));
    add('craftsperson', pick(WORKING_FIGURES, random), [
      delivery(random.range(7, 8.5)),
      duty(random.range(11.8, 12.6), 'Having lunch', [share(home)]),
      delivery(random.range(13, 13.8)),
      ...evening(random.range(17, 18.2), home),
    ]);
  }

  // ---- Guards --------------------------------------------------------------------------------
  const barracks = beside(townPlan.hall, HALL.width / 2 - 3, HALL.depth / 2 + 0.8);
  const guardHome = (): Spot => share(closestDoor(barracks.x, barracks.z));
  const shifts = [
    { from: 6, until: 18 },
    { from: 18, until: 6 },
  ];
  for (const gate of townPlan.wall.gates) {
    const { corners: wall } = townPlan.wall;
    const a = wall[gate.section];
    const b = wall[(gate.section + 1) % wall.length];
    const [gx, gz] = [(a.x + b.x) / 2, (a.z + b.z) / 2];
    const away = Math.hypot(gx - town.x, gz - town.z);
    const [outX, outZ] = [(gx - town.x) / away, (gz - town.z) / away];
    for (const { from, until } of shifts) {
      for (const side of [-1, 1]) {
        const x = gx - outX * 8.6 - outZ * 4.9 * side;
        const z = gz - outZ * 8.6 + outX * 4.9 * side;
        const post = places.spot(x, z, towards(x, z, gx - outX * 20, gz - outZ * 20), 'stand');
        if (!post) continue;
        add('guard', 'guard', [duty(from, 'Guarding the gate', [post]), duty(until, 'Resting', [guardHome()])]);
      }
    }
  }
  const alongWall = (x: number, z: number): boolean => {
    const away = Math.hypot(x - town.x, z - town.z);
    return away > town.radius * 0.8 && away < town.radius - 10;
  };
  for (let i = 0; i < 10; i += 1) {
    const { from, until } = shifts[i % 2];
    const round = Array.from({ length: 5 }, (_, k) =>
      places.roadside((i * 0.1 + k * 0.17 + random.range(0, 0.05)) % 1, 1, i % 5 < 3 ? alongWall : inTown),
    );
    add('guard', 'guard', [duty(from, 'On patrol', round, random.range(6, 16)), duty(until, 'Resting', [guardHome()])]);
  }

  // ---- Farms ------------------------------------------------------------------------------------
  const farms = plan.countryHouses.filter(({ type }) => type !== BARN);
  const farmDoors = farms.map((farm) => places.door(farm));
  farms.forEach((farm, i) => {
    const door = farmDoors[i];
    if (!door) return;
    const { width, depth } = HOUSE_TYPES[farm.type];
    const field: Spot[] = [];
    for (let attempt = 0; attempt < 30 && field.length < 6; attempt += 1) {
      const side = attempt % 2 === 0 ? 1 : -1;
      const { x, z } = beside(farm, side * (width / 2 + random.range(3, 13)), depth / 2 + random.range(-6, 3));
      if (!obstacles.isFree(x, z, 0.9) || !land.isOpenLand(x, z)) continue;
      const spot = places.spot(x, z, random.range(-Math.PI, Math.PI), 'hoe');
      if (spot && !field.some((other) => Math.hypot(other.x - x, other.z - z) < 1.8)) field.push(spot);
    }
    const near = farmDoors.filter((other) => other !== null && other !== door && Math.hypot(other.x - door.x, other.z - door.z) < 130);
    for (let person = 0; person < Math.min(2, Math.floor(field.length / 2)); person += 1) {
      const own = field.filter((_, k) => k % 2 === person);
      add('farmer', FARM_FIGURES[(i + person) % 2], [
        duty(random.range(5.8, 7), 'Working in the field', own, random.range(35, 70)),
        duty(random.range(11.7, 12.5), 'Having lunch', [share(door)]),
        duty(random.range(13, 13.9), 'Working in the field', own, random.range(35, 70)),
        near.length > 0 && random.next() < 0.5 ? duty(random.range(17.5, 18.4), 'Visiting a neighbour', [share(pick(near, random) as Spot)]) : null,
        duty(random.range(19, 20.5), 'At home', [share(door)]),
      ]);
    }
  });
  return residents;
}

/** The duty that a resident has at some hour, and how many hours ago it began. */
export function dutyAt({ duties }: Resident, hour: number): { index: number; since: number } {
  let index = duties.length - 1;
  for (let i = 0; i < duties.length; i += 1) if (duties[i].from <= hour) index = i;
  if (duties[0].from > hour) index = duties.length - 1;
  return { index, since: (hour - duties[index].from + 24) % 24 };
}

/** A number from 0 to 1 that always stays the same for a resident and a question. */
export const trait = (resident: number, question: string): number => hashText(`${question}/${resident}`) / 4294967296;
