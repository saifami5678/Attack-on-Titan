// @ts-expect-error The app itself runs in a browser, so the types of Node.js are not installed.
import { readFileSync } from 'node:fs';
import { Vector3 } from 'three';
import { beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '../../src/core/Configuration';
import { CLIP, REACH_LOWEST, TITAN_CLIP, TITAN_WALKING_SPEED } from '../../src/people/Clips';
import { Population } from '../../src/people/town/Population';
import { FIGURES, HAIR_COLOURS, dutyAt } from '../../src/people/town/Residents';
import { planTownLife, type TownLife } from '../../src/people/town/TownLife';
import { SimulationClock } from '../../src/simulation/SimulationClock';
import { generateTerrain, sampleHeight } from '../../src/world/TerrainGenerator';
import { settleLand, type Landscape } from '../../src/world/landscape/Landscape';
import { SeededRandom } from '../../src/world/WorldSeed';
import { TitanLand } from '../../src/titans/TitanLand';
import {
  FEWEST_TITANS,
  FOLLOW_PACE,
  KNIFE_REACH,
  MOST_TITANS,
  TITAN_EYE_COLOURS,
  TITAN_SKIN_TONES,
  TitanSystem,
  cutsToFell,
  type Titan,
  type TitanFigure,
} from '../../src/titans/TitanSystem';
import { GATE_ROOM } from '../../src/titans/WallShape';

/**
 * The townspeople of the real world of the default seed: where they live, where they go,
 * and that they get there over the streets without walking through anything.
 */
const SEED = 'TITAN-001';
const STRIDE = 1.4;

let heights: Float32Array;
let land: Landscape;
let life: TownLife;
let planning = 0;
let titanLand: TitanLand;
let titanLandMs = 0;

const groundAt = (x: number, z: number): number => sampleHeight(heights, x, z) ?? 0;

beforeAll(() => {
  const fields = generateTerrain(SEED);
  heights = fields.heights;
  land = settleLand(SEED, fields);
  const started = performance.now();
  life = planTownLife(land.plan, { heights, waterLevels: land.waterLevels, siteMap: land.siteMap }, SEED);
  planning = performance.now() - started;
  const titansStarted = performance.now();
  titanLand = new TitanLand({ heights, waterLevels: land.waterLevels, siteMap: land.siteMap }, land.plan);
  titanLandMs = performance.now() - titansStarted;
}, 240_000);

function createClock(hour: number, rate = 30): SimulationClock {
  return new SimulationClock({ startHour: hour, startDayOfYear: 120, realSecondsPerDay: 86_400 / rate, timeScale: 1 });
}

describe('the street map', () => {
  it('is planned quickly enough to do while the world opens', () => {
    console.info(`Planning the townspeople took ${planning.toFixed(0)} ms`);
    expect(planning).toBeLessThan(8000);
  });

  it('connects every street in and around the town with the market', () => {
    const { streets, residents } = life;
    const market = residents.find(({ role }) => role === 'seller')?.duties[0].spots[0].join;
    expect(market).toBeTruthy();
    if (!market) return;
    // The road beyond the river is left out: the bridge is not part of the map, and nobody lives there.
    const { plaza, wall } = land.plan.townPlan;
    const reach = Math.max(...wall.corners.map(({ x, z }) => Math.hypot(x - plaza.x, z - plaza.z))) + 60;
    const near = ({ x, z }: { x: number; z: number }): boolean => Math.hypot(x - plaza.x, z - plaza.z) < reach;
    let unreachable = 0;
    for (let i = 0; i < 60; i += 1) {
      const spot = streets.somewhere(i / 60, near);
      if (spot && !streets.route(spot, market)) unreachable += 1;
    }
    expect(unreachable).toBe(0);
  });

  it('has a way for everybody from each thing they do to the next', () => {
    const { streets, residents } = life;
    let missing = 0;
    for (const { duties } of residents) {
      duties.forEach((duty, i) => {
        const next = duties[(i + 1) % duties.length];
        if (!streets.route(duty.spots[duty.spots.length - 1].join, next.spots[0].join)) missing += 1;
      });
    }
    expect(missing).toBe(0);
  });

  it('leads around houses, stalls and the hall, never through them', () => {
    const { streets, obstacles, residents } = life;
    let checked = 0;
    for (const resident of residents.slice(0, 80)) {
      const [first, second] = resident.duties;
      if (!first || !second) continue;
      const path = streets.route(first.spots[0].join, second.spots[0].join);
      if (!path) continue;
      for (let i = 1; i < path.x.length; i += 1) {
        expect(obstacles.isWayFree(path.x[i - 1], path.z[i - 1], path.x[i], path.z[i], 0.3)).toBe(true);
        checked += 1;
      }
    }
    expect(checked).toBeGreaterThan(200);
  });
});

describe('the residents', () => {
  it('are the same for the same world', () => {
    const again = planTownLife(land.plan, { heights, waterLevels: land.waterLevels, siteMap: land.siteMap }, SEED);
    expect(JSON.stringify(again.residents.map(({ looks, duties }) => [looks, duties.map(({ from, spots }) => [from, spots.map(({ x, z }) => [x, z])])])))
      .toBe(JSON.stringify(life.residents.map(({ looks, duties }) => [looks, duties.map(({ from, spots }) => [from, spots.map(({ x, z }) => [x, z])])])));
  });

  it('include sellers, craftspeople, shoppers, neighbours, guards and farmers', () => {
    const roles = new Map<string, number>();
    for (const { role } of life.residents) roles.set(role, (roles.get(role) ?? 0) + 1);
    console.info('Residents:', Object.fromEntries(roles));
    for (const role of ['seller', 'craftspeople', 'shopper', 'neighbour', 'guard', 'farmer']) {
      expect(roles.get(role === 'craftspeople' ? 'craftsperson' : role) ?? 0).toBeGreaterThan(2);
    }
    expect(life.residents.length).toBeGreaterThan(150);
    for (const { looks } of life.residents) {
      expect(looks.figure).toBeGreaterThanOrEqual(0);
      expect(looks.figure).toBeLessThan(FIGURES.length);
    }
  });

  it('have somewhere to be at every hour, and stand where there is room', () => {
    const { residents, obstacles } = life;
    for (const resident of residents) {
      for (const hour of [0, 6.5, 9, 12, 15, 18, 21.5]) {
        const { index } = dutyAt(resident, hour);
        expect(resident.duties[index].spots.length).toBeGreaterThan(0);
      }
      for (const duty of resident.duties) {
        for (const spot of duty.spots) {
          // Sellers stand behind their counters and people draw water at the well: inside
          // the room that passers-by leave for the stall or the well.
          if (spot.doing === 'inside' || spot.doing === 'tend') continue;
          expect(obstacles.isFree(spot.x, spot.z, 0.2)).toBe(true);
        }
      }
    }
  });
});

describe('a day in the town', () => {
  it('starts with everybody where the hour says, many of them outside in the morning', () => {
    const population = new Population(life.residents, life.streets, groundAt, createClock(10), () => STRIDE);
    const { total, outside, walking } = population.report;
    console.info(`At 10:00 ${outside} of ${total} are outside, ${walking} walking`);
    expect(outside).toBeGreaterThan(total * 0.4);
    expect(walking).toBeGreaterThan(5);
    const night = new Population(life.residents, life.streets, groundAt, createClock(2), () => STRIDE).report;
    // At night only the guards are about.
    expect(night.outside).toBeLessThan(outside * 0.5);
  });

  it('lets people walk to where they are going without walking through each other', () => {
    const clock = createClock(8.9, 30);
    const population = new Population(life.residents, life.streets, groundAt, clock, () => STRIDE);
    const market = population.people.find(({ resident }) => resident.role === 'seller');
    if (!market) throw new Error('No seller');
    // The viewer stands at the market, where most people pass and give way.
    Object.assign(population.viewer, { x: market.x, y: market.y, z: market.z });
    const step = 1 / 30;
    let closest = Infinity;
    let arrived = 0;
    const wasWalking = new Set(population.people.filter(({ path }) => path).map(({ id }) => id));
    for (let i = 0; i < 30 * 120; i += 1) {
      population.step(step, clock.advance(step));
      if (i % 15 !== 0) continue;
      const near = population.closeBy.filter(({ path, shown }) => path && shown > 0.9);
      for (let a = 0; a < near.length; a += 1) {
        for (let b = a + 1; b < near.length; b += 1) {
          const apart = Math.hypot(near[a].x - near[b].x, near[a].z - near[b].z);
          if (Math.abs(near[a].y - near[b].y) < 1) closest = Math.min(closest, apart);
        }
      }
    }
    for (const person of population.people) if (wasWalking.has(person.id) && !person.path) arrived += 1;
    console.info(`Closest two walkers came: ${closest.toFixed(2)} m; ${arrived} arrived`);
    expect(closest).toBeGreaterThan(0.3);
    expect(arrived).toBeGreaterThan(3);
    for (const person of population.people) {
      expect(Number.isFinite(person.x) && Number.isFinite(person.z) && Number.isFinite(person.yaw)).toBe(true);
    }
  });
});

// ---- Titans ------------------------------------------------------------------------------

interface TitanFile {
  people: { name: string; height: number; elderly: boolean; eyes: number[]; bones: { name: string; at: number[] }[] }[];
}
const TITAN_FIGURES: TitanFigure[] = (
  JSON.parse(readFileSync('public/assets/models/titans/titans.json', 'utf8')) as TitanFile
).people.map(({ name, height, elderly, eyes, bones }) => {
  const neck = bones.find((bone) => bone.name === 'neck')!.at;
  return { name, height, elderly, eyes: eyes[1], stride: 1.3, neck: { y: neck[1], z: neck[2] } };
});

/** The townspeople and the Titans of one world, connected as WorldManager does it. */
function createLand(hour: number): { clock: SimulationClock; population: Population; titans: TitanSystem } {
  const clock = createClock(hour, 30);
  const population = new Population(life.residents, life.streets, groundAt, clock, () => STRIDE);
  const titans = new TitanSystem(titanLand, TITAN_FIGURES, clock, SEED);
  population.dangerAt = (x, z) => titans.nearestTo(x, z);
  population.isSafe = (x, z) => titanLand.wall.isInside(x, z);
  titans.bystanders = population.people;
  const { plaza } = land.plan.townPlan;
  Object.assign(population.viewer, { x: plaza.x, y: groundAt(plaza.x, plaza.z) + 1.6, z: plaza.z });
  Object.assign(titans.viewer, population.viewer);
  return { clock, population, titans };
}

function runFor(seconds: number, step: number, { clock, population, titans }: ReturnType<typeof createLand>, check?: () => boolean | void): number {
  for (let i = 0; i * step < seconds; i += 1) {
    const simulated = clock.advance(step);
    population.step(step, simulated);
    titans.step(step, simulated);
    if (check?.() === true) return (i + 1) * step;
  }
  return Infinity;
}

/** Leaves only the first Titan in the land, standing at a spot and facing a point. */
function onlyOneTitan(titans: TitanSystem, at: { x: number; z: number }, facing: { x: number; z: number }): Titan {
  for (const titan of titans.titans) titan.active = false;
  const [titan] = titans.titans;
  Object.assign(titan, { active: true, shown: 1, x: at.x, z: at.z, y: groundAt(at.x, at.z), speed: 0 });
  titan.yaw = Math.atan2(-(facing.x - at.x), -(facing.z - at.z));
  return titan;
}

describe('the Titans', () => {
  it('walk only on open land outside the town, away from the gates', () => {
    console.info(`The Titans' map of the land took ${titanLandMs.toFixed(0)} ms; ${(titanLand.openShare * 100).toFixed(0)}% is open`);
    expect(titanLandMs).toBeLessThan(5000);
    expect(titanLand.openShare).toBeGreaterThan(0.15);
    expect(titanLand.openShare).toBeLessThan(0.9);
    const { wall } = titanLand;
    const random = new SeededRandom(11);
    let open = 0;
    for (let i = 0; i < 20_000; i += 1) {
      const x = random.range(-1900, 1900);
      const z = random.range(-1900, 1900);
      if (!titanLand.isOpen(x, z)) continue;
      open += 1;
      // A square is open when its middle is; its corners are up to 11.3 m from there.
      expect(wall.outsideBy(x, z)).toBeGreaterThan(26 - 11.4);
      expect(wall.gateDistance(x, z)).toBeGreaterThan(GATE_ROOM - 11.4);
    }
    expect(open).toBeGreaterThan(1000);
  });

  it('find ways across the land that never cross closed ground', () => {
    const random = new SeededRandom(5);
    let found = 0;
    let slowest = 0;
    for (let i = 0; i < 16; i += 1) {
      const from = titanLand.somewhere(random);
      const to = from && titanLand.near(random, from.x, from.z, 300, 900);
      if (!from || !to) continue;
      const started = performance.now();
      const way = titanLand.route(from.x, from.z, to.x, to.z);
      slowest = Math.max(slowest, performance.now() - started);
      if (!way) continue;
      found += 1;
      for (let k = 1; k < way.x.length; k += 1) expect(titanLand.isClear(way.x[k - 1], way.z[k - 1], way.x[k], way.z[k])).toBe(true);
    }
    console.info(`Found ${found} of 16 ways; the slowest took ${slowest.toFixed(1)} ms`);
    expect(found).toBeGreaterThan(11);
  });

  it('are the same Titans for the same world, ten to twenty of them each day, none faster than a running person', () => {
    const one = new TitanSystem(titanLand, TITAN_FIGURES, createClock(9), SEED);
    const two = new TitanSystem(titanLand, TITAN_FIGURES, createClock(9), SEED);
    expect(one.titans.map(({ height, figure, looks }) => [height, figure, looks])).toEqual(
      two.titans.map(({ height, figure, looks }) => [height, figure, looks]),
    );
    // Each looks like nobody else: skin, hair and eyes of its own, grey or white hair when old.
    const looks = one.titans.map(({ looks }) => looks);
    for (const titan of one.titans) {
      const { skin, hair, eyes, marks } = titan.looks;
      expect(skin).toBeGreaterThanOrEqual(0);
      expect(skin).toBeLessThanOrEqual(TITAN_SKIN_TONES.length - 1);
      expect(Number.isInteger(hair) && hair >= 0 && hair < HAIR_COLOURS.length).toBe(true);
      expect(Number.isInteger(eyes) && eyes >= 0 && eyes < TITAN_EYE_COLOURS).toBe(true);
      expect(marks).toBeGreaterThanOrEqual(0);
      expect(marks).toBeLessThan(1);
      if (TITAN_FIGURES[titan.figure].elderly) expect(hair).toBeGreaterThanOrEqual(6);
    }
    expect(new Set(looks.map(({ hair }) => hair)).size).toBeGreaterThan(2);
    expect(new Set(looks.map(({ eyes }) => eyes)).size).toBeGreaterThan(1);
    expect(Math.max(...looks.map(({ skin }) => skin)) - Math.min(...looks.map(({ skin }) => skin))).toBeGreaterThan(2);
    const running = DEFAULT_SETTINGS.walkSpeed * DEFAULT_SETTINGS.sprintMultiplier;
    for (const titan of one.titans) {
      expect(titan.height).toBeGreaterThanOrEqual(5);
      expect(titan.height).toBeLessThanOrEqual(22);
      expect(titan.walkSpeed * FOLLOW_PACE).toBeLessThan(running);
    }
    // The biggest that could ever be, in the figure that is shortest as made, is still slower.
    const shortest = Math.min(...TITAN_FIGURES.map(({ height }) => height));
    expect(TITAN_WALKING_SPEED * Math.sqrt(22 / shortest) * 0.9 * FOLLOW_PACE).toBeLessThan(running);
    const heights = one.titans.map(({ height }) => height).sort((a, b) => a - b);
    console.info(`Titans of this world: ${heights.map((height) => height.toFixed(0)).join(', ')} m tall`);
    for (let day = 0; day < 40; day += 1) {
      expect(one.countOn(day)).toBeGreaterThanOrEqual(FEWEST_TITANS);
      expect(one.countOn(day)).toBeLessThanOrEqual(MOST_TITANS);
    }
  });

  // Half an hour of simulated roaming takes about a minute on a small computer.
  it('roam for half an hour without entering the town, passing a gate or touching anybody', () => {
    const world = createLand(9);
    const { titans, population } = world;
    const { wall } = titanLand;
    let walked = 0;
    let closestToPeople = Infinity;
    let fewest = Infinity;
    let most = 0;
    let lastPlaces = titans.titans.map(({ x, z }) => ({ x, z }));
    let reachedForPeople = 0;
    // Titans within a kilometre of the wall, where somebody on top of it can see them.
    let nearWall = 0;
    let atWall = 0;
    let sheltered = 0;
    let outdoors = 0;
    let samples = 0;
    runFor(30 * 60, 0.1, world, () => {
      const active = titans.titans.filter(({ active }) => active);
      fewest = Math.min(fewest, active.length);
      most = Math.max(most, active.length);
      samples += 1;
      sheltered += population.report.sheltered;
      if (samples % 10 === 0) {
        outdoors += 10 * population.people.filter((person) => person.shown > 0.3 && !wall.isInside(person.x, person.z)).length;
      }
      for (const titan of active) {
        if (titan.shown > 0.5 && wall.outsideBy(titan.x, titan.z) < 1000) nearWall += 1;
        if (titan.state === 'wall') atWall += 1;
        expect(wall.outsideBy(titan.x, titan.z)).toBeGreaterThan(titan.wallClearance - 0.5);
        expect(wall.gateDistance(titan.x, titan.z)).toBeGreaterThan(GATE_ROOM - 0.5);
        if (titan.state === 'reach') reachedForPeople += 1;
        for (const person of population.people) {
          if (person.shown < 0.3 || wall.isInside(person.x, person.z)) continue;
          closestToPeople = Math.min(closestToPeople, Math.hypot(person.x - titan.x, person.z - titan.z));
        }
      }
      titans.titans.forEach((titan, i) => {
        if (titan.active) walked += Math.min(5, Math.hypot(titan.x - lastPlaces[i].x, titan.z - lastPlaces[i].z));
      });
      lastPlaces = titans.titans.map(({ x, z }) => ({ x, z }));
    });
    console.info(
      `Titans: ${fewest} to ${most} at once, walked ${walked.toFixed(0)} m in all; closest to a townsperson outside: ${closestToPeople.toFixed(0)} m; ` +
        `within 1 km of the wall: ${(nearWall / samples).toFixed(1)} on average, ${(atWall / samples).toFixed(1)} standing at it; ` +
        `townspeople sheltering: ${(sheltered / samples).toFixed(1)} on average, out at work beyond the wall: ${(outdoors / samples).toFixed(1)}`,
    );
    expect(fewest).toBeGreaterThanOrEqual(FEWEST_TITANS);
    expect(most).toBeLessThanOrEqual(MOST_TITANS);
    // Most of them keep near the town, where they can be seen from the wall.
    expect(nearWall / samples).toBeGreaterThan(0.6 * fewest);
    expect(atWall / samples).toBeGreaterThan(1);
    expect(walked).toBeGreaterThan(1000);
    expect(reachedForPeople).toBe(0);
    expect(closestToPeople).toBeGreaterThan(20);
  }, 180_000);

  it('send farmers running indoors before a Titan comes near, and out again once it has gone', () => {
    const world = createLand(10);
    const { titans, population } = world;
    runFor(0.1, 0.1, world);
    const farmer = population.people.find(
      (person) => person.resident.role === 'farmer' && !person.isInside && person.shown > 0.9 && !person.path && titanLand.near(new SeededRandom(1), person.x, person.z, 200, 240),
    );
    if (!farmer) throw new Error('No farmer at work');
    const spot = titanLand.near(new SeededRandom(2), farmer.x, farmer.z, 200, 240);
    if (!spot) throw new Error('No room for a Titan');
    const titan = onlyOneTitan(titans, spot, farmer);
    let ran = false;
    let closest = Infinity;
    const safeAfter = runFor(90, 1 / 30, world, () => {
      if (farmer.fleeing && farmer.now === CLIP.run) ran = true;
      if (farmer.shown > 0.3) closest = Math.min(closest, Math.hypot(farmer.x - titan.x, farmer.z - titan.z));
      return farmer.isInside && farmer.shown === 0;
    });
    console.info(`A farmer ${ran ? 'ran' : 'went'} indoors in ${safeAfter.toFixed(1)} s; the Titan came no closer than ${closest.toFixed(0)} m`);
    expect(safeAfter).toBeLessThan(45);
    expect(ran).toBe(true);
    expect(closest).toBeGreaterThan(titan.keepsFromPeople);
    for (const person of population.people) {
      if (person.resident.role !== 'farmer') continue;
      if (Math.hypot(person.x - titan.x, person.z - titan.z) < 200) expect(person.sheltered).toBe(true);
    }
    // The Titan leaves; after a while the farmer goes back to work.
    titan.active = false;
    runFor(5, 1 / 30, world);
    expect(farmer.sheltered).toBe(false);
  });

  it('catch a player who stays in the open, but never one inside the walls', () => {
    const { wall } = titanLand;
    const random = new SeededRandom(3);
    const place = titanLand.somewhere(random, (x, z) => titanLand.canopyAt(x, z) < 0.05 && wall.outsideBy(x, z) > 250 && titanLand.isClear(x - 90, z, x + 90, z));
    if (!place) throw new Error('No open meadow');
    const outside = createLand(11);
    const player = { x: place.x, y: groundAt(place.x, place.z), z: place.z };
    outside.titans.player = player;
    runFor(0.1, 0.1, outside);
    onlyOneTitan(outside.titans, { x: place.x - 80, z: place.z }, place);
    let caughtBy: Titan | null = null;
    outside.titans.onCatch = (titan) => {
      caughtBy = titan;
    };
    const caughtAfter = runFor(120, 1 / 30, outside, () => caughtBy !== null);
    console.info(`A player standing in a meadow was caught after ${caughtAfter.toFixed(1)} s`);
    expect(caughtBy).not.toBeNull();

    // Just inside the wall, with a Titan right outside: it comes to the wall and stares.
    const inside = createLand(11);
    const on = wall.nearest(place.x, place.z);
    const middle = wall.middle;
    const inwards = Math.hypot(middle.x - on.x, middle.z - on.z);
    const safe = { x: on.x + ((middle.x - on.x) / inwards) * 8, y: 0, z: on.z + ((middle.z - on.z) / inwards) * 8 };
    safe.y = groundAt(safe.x, safe.z);
    expect(wall.isInside(safe.x, safe.z)).toBe(true);
    inside.titans.player = safe;
    runFor(0.1, 0.1, inside);
    const out = wall.keepOut(on.x, on.z, 60);
    const titan = onlyOneTitan(inside.titans, out, safe);
    titan.state = 'follow';
    titan.following = safe;
    titan.followsPlayer = true;
    let caught = false;
    let stared = false;
    inside.titans.onCatch = () => {
      caught = true;
    };
    runFor(60, 1 / 30, inside, () => {
      if (titan.state === 'wall') stared = true;
      expect(wall.outsideBy(titan.x, titan.z)).toBeGreaterThan(titan.wallClearance - 0.5);
    });
    expect(caught).toBe(false);
    expect(stared).toBe(true);
  });

  it('let a player who runs away escape', () => {
    const random = new SeededRandom(9);
    const place = titanLand.somewhere(random, (x, z) => titanLand.canopyAt(x, z) < 0.05 && titanLand.wall.outsideBy(x, z) > 250);
    if (!place) throw new Error('No open meadow');
    const world = createLand(14);
    const player = { x: place.x, y: groundAt(place.x, place.z), z: place.z };
    world.titans.player = player;
    runFor(0.1, 0.1, world);
    const titan = onlyOneTitan(world.titans, { x: place.x - 30, z: place.z }, place);
    let caught = false;
    world.titans.onCatch = () => {
      caught = true;
    };
    const sprint = 1.5 * 3.4;
    runFor(40, 1 / 30, world, () => {
      // Straight away from the Titan, as fast as the player can.
      const away = Math.hypot(player.x - titan.x, player.z - titan.z) || 1;
      player.x += ((player.x - titan.x) / away) * sprint / 30;
      player.z += ((player.z - titan.z) / away) * sprint / 30;
      player.y = groundAt(player.x, player.z);
    });
    console.info(`After 40 s of running the Titan was ${Math.hypot(player.x - titan.x, player.z - titan.z).toFixed(0)} m behind`);
    expect(caught).toBe(false);
  });
});

describe('fighting a Titan', () => {
  /** A Titan of the real world standing in an open meadow, with nobody else about. */
  function meadowTitan(seed: number): { world: ReturnType<typeof createLand>; titan: Titan } {
    const random = new SeededRandom(seed);
    const place = titanLand.somewhere(random, (x, z) => titanLand.canopyAt(x, z) < 0.05 && titanLand.wall.outsideBy(x, z) > 300);
    if (!place) throw new Error('No open meadow');
    const world = createLand(11);
    runFor(0.1, 0.1, world);
    const titan = onlyOneTitan(world.titans, place, { x: place.x, z: place.z - 50 });
    titan.state = 'rest';
    titan.timer = 1000;
    // Far enough away to watch it in peace.
    Object.assign(world.titans.viewer, { x: place.x + 400, y: titan.y, z: place.z });
    return { world, titan };
  }

  /** A point this far from the back of the neck, along the way it faces, turned by an angle about the upright. */
  function fromNape(titans: TitanSystem, titan: Titan, distance: number, turn = 0): { x: number; y: number; z: number } {
    const nape = titans.napeOf(titan);
    const { facing } = nape;
    const x = facing.x * Math.cos(turn) + facing.z * Math.sin(turn);
    const z = -facing.x * Math.sin(turn) + facing.z * Math.cos(turn);
    return { x: nape.x + x * distance, y: nape.y + facing.y * distance, z: nape.z + z * distance };
  }

  it('need more cuts the bigger they are', () => {
    expect(cutsToFell(5)).toBe(3);
    expect(cutsToFell(22)).toBe(6);
    for (let height = 5; height < 22; height += 0.5) expect(cutsToFell(height + 0.5)).toBeGreaterThanOrEqual(cutsToFell(height));
  });

  it('are hurt only by a cut to the back of the neck, from behind and within reach', () => {
    const { world, titan } = meadowTitan(21);
    const { titans } = world;
    const nape = titans.napeOf(titan);
    // The back of the neck is high up, behind the middle of the body.
    expect(nape.y - titan.y).toBeGreaterThan(0.8 * titan.height);
    expect(nape.y - titan.y).toBeLessThan(0.92 * titan.height);
    const behind = (nape.x - titan.x) * -Math.sin(titan.yaw) + (nape.z - titan.z) * -Math.cos(titan.yaw);
    expect(behind).toBeLessThan(0);

    const reach = KNIFE_REACH + 0.07 * titan.size;
    // In front of the throat, beside the head or at the knees: the knife glances off.
    const glances = [
      fromNape(titans, titan, -(0.15 * titan.size + 0.6)),
      fromNape(titans, titan, 0.9, Math.PI / 2 + 0.3),
      { x: titan.x - Math.sin(titan.yaw) * titan.radius, y: titan.y + 0.3 * titan.height, z: titan.z - Math.cos(titan.yaw) * titan.radius },
    ];
    for (const point of glances) {
      const cut = titans.cut(point);
      expect(cut?.titan).toBe(titan);
      expect(cut?.neck).toBe(false);
    }
    // Somebody in front of it slashing at its throat: that glances off too.
    const throat = titans.cut(fromNape(titans, titan, -(0.15 * titan.size + 0.25)), fromNape(titans, titan, -(0.15 * titan.size + 1.2)));
    expect(throat?.neck).toBe(false);
    // Out of reach behind it, or far away: only air.
    expect(titans.cut(fromNape(titans, titan, reach + 0.3))?.neck ?? false).toBe(false);
    expect(titans.cut({ x: titan.x + 200, y: titan.y + 2, z: titan.z })).toBeNull();
    expect(titan.cuts).toBe(0);
    expect(titan.flinch).toBe(0);
    // From behind, even a little to the side: a cut. Also a slash from close behind the neck
    // whose blade passes the nape and ends inside the neck.
    const strokes = [
      [fromNape(titans, titan, -0.05), fromNape(titans, titan, 0.9)],
      [fromNape(titans, titan, 0.5)],
      [fromNape(titans, titan, reach - 0.2)],
      [fromNape(titans, titan, 1, 0.8)],
    ].slice(0, titan.cutsNeeded - 1);
    for (const [blade, wielder] of strokes) {
      runFor(2, 1 / 30, world);
      const cut = titans.cut(blade, wielder);
      expect(cut).toEqual({ titan, neck: true, felled: false });
      expect(titan.flinch).toBe(1);
    }
    expect(titan.cuts).toBe(strokes.length);
    expect(titan.state).not.toBe('fall');
    // Townspeople are never cut.
    for (const person of world.population.people.slice(0, 200)) {
      expect(titans.cut({ x: person.x, y: person.y + 1, z: person.z })).toBeNull();
    }
  });

  it('have bodies that hooks bite, that take a hook along as they move and bend, and that nobody goes through', () => {
    const { world, titan } = meadowTitan(27);
    const { titans } = world;
    const nape = titans.napeOf(titan);
    const napePoint = new Vector3(nape.x, nape.y, nape.z);
    // From 30 m behind, straight at the back of the neck: the hook bites the skin there.
    const facing = new Vector3(nape.facing.x, nape.facing.y, nape.facing.z);
    const from = napePoint.clone().addScaledVector(facing, 30);
    const seen = titans.firstOnRay(from, facing.clone().negate(), 100, true);
    expect(seen?.titan).toBe(titan);
    const bite = from.clone().addScaledVector(facing, -(seen?.distance ?? 0));
    console.info(`A hook aimed at the nape bit ${bite.distanceTo(napePoint).toFixed(2)} m from it; the Titan is ${titan.height.toFixed(1)} m tall`);
    expect(bite.distanceTo(napePoint)).toBeLessThan(0.03 * titan.height);
    // Beside the head, and between the head and a raised arm, there is nothing to bite.
    const left = new Vector3(-Math.cos(titan.yaw), 0, Math.sin(titan.yaw));
    const beside = napePoint.clone().addScaledVector(left, 0.12 * titan.height).addScaledVector(facing, 30);
    expect(titans.firstOnRay(beside, facing.clone().negate(), 100, true)).toBeNull();

    // It walks on and turns; the bite stays at the same place on its neck.
    const held = titan.hold(bite);
    titan.x += 7;
    titan.z -= 3;
    titan.yaw += 0.8;
    const moved = titans.napeOf(titan);
    const now = held.where(new Vector3());
    expect(now.distanceTo(new Vector3(moved.x, moved.y, moved.z))).toBeCloseTo(bite.distanceTo(napePoint), 4);
    // It bends down to reach: the neck comes forwards and down, and the bite with it.
    Object.assign(titan, { state: 'reach', now: TITAN_CLIP.reach, nowTime: REACH_LOWEST });
    expect(titan.bend).toBe(1);
    const bent = titans.napeOf(titan);
    const low = held.where(new Vector3());
    expect(low.y).toBeLessThan(now.y - 0.1 * titan.height);
    expect(low.distanceTo(new Vector3(bent.x, bent.y, bent.z))).toBeCloseTo(bite.distanceTo(napePoint), 4);
    Object.assign(titan, { state: 'rest', now: TITAN_CLIP.stand, nowTime: 0 });

    // Somebody inside its chest is pushed out; somebody walking into its leg is stopped.
    const behind = new Vector3(Math.sin(titan.yaw), 0, Math.cos(titan.yaw));
    left.set(-Math.cos(titan.yaw), 0, Math.sin(titan.yaw));
    const chest = new Vector3(titan.x, titan.y + 0.7 * titan.height, titan.z);
    const velocity = new Vector3();
    titans.fend([chest], 0.34, velocity, 1 / 60);
    expect(velocity.length()).toBeGreaterThan(1);
    const shin = new Vector3(titan.x, titan.y + 0.2 * titan.height, titan.z).addScaledVector(left, 0.085 * titan.height);
    // Just touching the back of the shin.
    const outside = shin.clone().addScaledVector(behind, 0.05 * titan.height);
    const walking = behind.clone().multiplyScalar(-3);
    titans.fend([outside], 0.34, walking, 1 / 60);
    expect(walking.dot(behind)).toBeGreaterThan(-0.01);
    const away = new Vector3(titan.x + 50, titan.y + 1, titan.z);
    const still = new Vector3(1, 0, 0);
    titans.fend([away], 0.34, still, 1 / 60);
    expect(still.toArray()).toEqual([1, 0, 0]);
  });

  it('flinch at every cut, and stop reaching for the player', () => {
    const { world, titan } = meadowTitan(23);
    const { titans } = world;
    const ahead = { x: titan.x - Math.sin(titan.yaw) * 0.6 * titan.height, z: titan.z - Math.cos(titan.yaw) * 0.6 * titan.height };
    const player = { x: ahead.x, y: groundAt(ahead.x, ahead.z), z: ahead.z };
    titans.player = player;
    let caught = false;
    titans.onCatch = () => {
      caught = true;
    };
    const reachedAfter = runFor(20, 1 / 30, world, () => titan.state === 'reach');
    expect(reachedAfter).toBeLessThan(20);
    const pitch = titan.headPitch;
    titans.cut(fromNape(titans, titan, 0.6));
    expect(titan.state).not.toBe('reach');
    runFor(0.3, 1 / 30, world);
    // The head jerks down, and it stops.
    expect(titan.headPitch).toBeLessThan(pitch - 0.1);
    expect(titan.speed).toBeLessThan(0.3);
    expect(caught).toBe(false);
  });

  it('fall after enough cuts, lie still, fade away, and another comes later where nobody sees it', () => {
    const { world, titan } = meadowTitan(25);
    const { titans } = world;
    const sounds: string[] = [];
    titans.onFall = (_, __, part) => sounds.push(part);
    const needed = titan.cutsNeeded;
    expect(needed).toBe(cutsToFell(titan.height));
    for (let i = 1; i <= needed; i += 1) {
      const cut = titans.cut(fromNape(titans, titan, 0.8));
      expect(cut?.neck).toBe(true);
      expect(cut?.felled).toBe(i === needed);
      if (i < needed) runFor(1.5, 1 / 30, world);
    }
    expect(titan.state).toBe('fall');
    expect(titan.holds).toBe(false);
    const where = { x: titan.x, z: titan.z };
    // Once down, it takes no more cuts and holds no hooks.
    expect(titans.cut(fromNape(titans, titan, 0.8))).toBeNull();
    const down = new Vector3(0, -1, 0);
    expect(titans.firstOnRay(new Vector3(titan.x, titan.y + titan.height + 20, titan.z), down, 100, true)).toBeNull();
    runFor(titan.fallSeconds + 1, 1 / 30, world);
    expect(sounds).toEqual(['knees', 'body']);
    expect(titan.nowTime).toBeGreaterThan(0.9);
    expect(Math.hypot(titan.x - where.x, titan.z - where.z)).toBeLessThan(0.5);
    expect(titan.shown).toBe(1);
    // Lying there, it pushes whoever stands in it out sideways, and nobody high above it.
    const ahead = new Vector3(-Math.sin(titan.yaw), 0, -Math.cos(titan.yaw));
    const onIt = new Vector3(titan.x, titan.y + 0.12 * titan.height, titan.z).addScaledVector(ahead, 0.3 * titan.height);
    const pushed = new Vector3();
    titans.fend([onIt], 0.34, pushed, 1 / 60);
    expect(Math.hypot(pushed.x, pushed.z)).toBeGreaterThan(1);
    expect(pushed.y).toBe(0);
    const above = new Vector3();
    titans.fend([onIt.clone().setY(titan.y + 0.5 * titan.height)], 0.34, above, 1 / 60);
    expect(above.length()).toBe(0);
    runFor(8 + 4.5, 1 / 30, world);
    // Gone, and a different one waits to come in its place.
    const next = titans.titans[0];
    expect(next).not.toBe(titan);
    expect(next.id).toBe(titan.id);
    expect(next.generation).toBe(1);
    expect(next.active).toBe(false);
    expect(next.returnIn).toBeGreaterThan(100);
    expect([next.height, next.figure, next.looks]).not.toEqual([titan.height, titan.figure, titan.looks]);
    // The same world gives the same one.
    const again = meadowTitan(25);
    for (let i = 0; i < needed; i += 1) again.world.titans.cut(fromNape(again.world.titans, again.titan, 0.8));
    runFor(titan.fallSeconds + 14, 1 / 30, again.world);
    expect(again.world.titans.titans[0].height).toBe(next.height);
    // Minutes later it arrives, out of sight of the viewer.
    const arrivedAfter = runFor(400, 0.5, world, () => titans.titans[0].active);
    console.info(`A felled Titan of ${titan.height.toFixed(1)} m took ${needed} cuts; another came ${arrivedAfter.toFixed(0)} s after it faded`);
    expect(arrivedAfter).toBeLessThan(310);
    const viewer = titans.viewer;
    expect(Math.hypot(next.x - viewer.x, next.z - viewer.z)).toBeGreaterThan(700);
    expect(next.cuts).toBe(0);
    expect(next.holds).toBe(false);
  });
});
