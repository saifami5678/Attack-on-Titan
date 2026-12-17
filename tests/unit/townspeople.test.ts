import { beforeAll, describe, expect, it } from 'vitest';
import { Population } from '../../src/people/town/Population';
import { FIGURES, dutyAt } from '../../src/people/town/Residents';
import { planTownLife, type TownLife } from '../../src/people/town/TownLife';
import { SimulationClock } from '../../src/simulation/SimulationClock';
import { generateTerrain, sampleHeight } from '../../src/world/TerrainGenerator';
import { settleLand, type Landscape } from '../../src/world/landscape/Landscape';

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

const groundAt = (x: number, z: number): number => sampleHeight(heights, x, z) ?? 0;

beforeAll(() => {
  const fields = generateTerrain(SEED);
  heights = fields.heights;
  land = settleLand(SEED, fields);
  const started = performance.now();
  life = planTownLife(land.plan, { heights, waterLevels: land.waterLevels, siteMap: land.siteMap }, SEED);
  planning = performance.now() - started;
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
