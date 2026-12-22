// @ts-expect-error The app itself runs in a browser, so the types of Node.js are not installed.
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '../../src/core/Configuration';
import { CLIP, TITAN_WALKING_SPEED } from '../../src/people/Clips';
import { Population } from '../../src/people/town/Population';
import { FIGURES, dutyAt } from '../../src/people/town/Residents';
import { planTownLife, type TownLife } from '../../src/people/town/TownLife';
import { SimulationClock } from '../../src/simulation/SimulationClock';
import { generateTerrain, sampleHeight } from '../../src/world/TerrainGenerator';
import { settleLand, type Landscape } from '../../src/world/landscape/Landscape';
import { SeededRandom } from '../../src/world/WorldSeed';
import { TitanLand } from '../../src/titans/TitanLand';
import {
  FEWEST_TITANS,
  FOLLOW_PACE,
  MOST_TITANS,
  TitanSystem,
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
  people: { name: string; height: number; eyes: number[] }[];
}
const TITAN_FIGURES: TitanFigure[] = (
  JSON.parse(readFileSync('public/assets/models/titans/titans.json', 'utf8')) as TitanFile
).people.map(({ name, height, eyes }) => ({ name, height, eyes: eyes[1], stride: 1.3 }));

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
    expect(one.titans.map(({ height, figure, colour }) => [height, figure, colour])).toEqual(
      two.titans.map(({ height, figure, colour }) => [height, figure, colour]),
    );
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
