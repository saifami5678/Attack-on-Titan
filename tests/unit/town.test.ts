import { Vector3 } from 'three';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hearSpread } from '../../src/audio/SoundMath';
import { planWaterSounds } from '../../src/audio/WaterSounds';
import { WallHorizon } from '../../src/rendering/WallHorizon';
import { PhysicsManager, initialisePhysics } from '../../src/physics/PhysicsManager';
import { TreeTrunks } from '../../src/physics/TreeTrunks';
import { PlayerController } from '../../src/player/PlayerController';
import { generateTerrain, sampleHeight } from '../../src/world/TerrainGenerator';
import { TreeIndex } from '../../src/world/TreeIndex';
import { sampleWaterLevel } from '../../src/world/WaterGeometry';
import { TREE_STRIDE } from '../../src/world/landscape/ForestPlacement';
import { HOUSE_TYPES } from '../../src/world/landscape/HouseTypes';
import { settleLand, type Landscape } from '../../src/world/landscape/Landscape';
import { WALL } from '../../src/world/landscape/TownPlan';
import { collectSolids } from '../../src/world/structures/StructureSolids';
import { planSections, type WallSection } from '../../src/world/structures/WallLayout';
import { SeededRandom } from '../../src/world/WorldSeed';

/**
 * Walks through the real town with the real movement code. If a stall blocks a street or
 * a step is too high to climb, these tests notice before a person does.
 */
const STEP = 1 / 60;
const MOVEMENT = { walkSpeed: 1.5, sprintMultiplier: 3, jumpHeight: 0.5 };

let heights: Float32Array;
let land: Landscape;
let physics: PhysicsManager;
let trunks: TreeTrunks;
let trees: TreeIndex;
let player: PlayerController;
let sections: WallSection[];

const groundAt = (x: number, z: number): number => sampleHeight(heights, x, z) ?? 0;

beforeAll(async () => {
  await initialisePhysics();
  const fields = generateTerrain('TITAN-001');
  heights = fields.heights;
  land = settleLand('TITAN-001', fields);
  physics = new PhysicsManager();
  physics.addTerrain(heights);
  physics.addStructures(collectSolids(land.plan, groundAt));
  trees = new TreeIndex(land.trees);
  trunks = new TreeTrunks(physics, trees);
  player = new PlayerController(physics, new Vector3(0, groundAt(0, 0) + 0.1, 0));
  sections = planSections(land.plan.townPlan.wall, land.plan.town, groundAt);
  physics.step(STEP);
}, 180_000);

afterAll(() => physics.dispose());

function advance(yaw: number, moving: boolean, run = true): void {
  player.step(STEP, { strafe: 0, advance: moving ? 1 : 0, sprint: run }, yaw, MOVEMENT);
  physics.step(STEP);
  trunks.update(player.position.x, player.position.z);
}

function placeAt(x: number, y: number, z: number): void {
  player.teleport(new Vector3(x, y, z));
  trunks.update(x, z);
  for (let i = 0; i < 40; i += 1) advance(0, false);
}

/** Runs straight towards a spot. @returns how far away the walker ended up */
function goTo(x: number, z: number, seconds = 60): number {
  let closest = Infinity;
  let stuck = 0;
  for (let t = 0; t < seconds; t += STEP) {
    const dx = x - player.position.x;
    const dz = z - player.position.z;
    const distance = Math.hypot(dx, dz);
    if (distance < 0.3) return distance;
    stuck = distance < closest - 0.002 ? 0 : stuck + STEP;
    closest = Math.min(closest, distance);
    if (stuck > 1.2) break;
    advance(Math.atan2(-dx, -dz), true);
  }
  return Math.hypot(x - player.position.x, z - player.position.z);
}

function inSection(section: WallSection, x: number, z: number): Vector3 {
  return new Vector3(x, 0, z).applyMatrix4(section.matrix);
}

describe('walking through the town', () => {
  it('leaves every street free to walk from the plaza to its end', () => {
    const problems: string[] = [];
    const { plaza } = land.plan.townPlan;
    for (const [index, street] of land.plan.townPlan.streets.entries()) {
      // On the plaza itself people walk around the well, the stalls and the hall.
      const [first, ...rest] = street.points.filter(
        (point) => street.closed || Math.hypot(point.x - plaza.x, point.z - plaza.z) > plaza.radius,
      );
      placeAt(first.x, groundAt(first.x, first.z) + 0.1, first.z);
      for (const point of rest) {
        const missed = goTo(point.x, point.z);
        if (missed > 1) {
          const { x, y, z } = player.position;
          problems.push(`street ${index} blocked at ${x.toFixed(1)}, ${y.toFixed(1)}, ${z.toFixed(1)}`);
          break;
        }
      }
    }
    expect(problems).toEqual([]);
  }, 120_000);

  it('lets people in and out through each gate', () => {
    for (const gate of land.plan.townPlan.wall.gates) {
      const section = sections[gate.section];
      const outside = inSection(section, 0, 24);
      const inside = inSection(section, 0, -24);
      placeAt(outside.x, groundAt(outside.x, outside.z) + 0.1, outside.z);
      expect(goTo(inside.x, inside.z), gate.name).toBeLessThan(1);
      expect(goTo(outside.x, outside.z), gate.name).toBeLessThan(1);
    }
  });

  it('keeps people out everywhere else', () => {
    for (const section of sections) {
      if (section.gateName) continue;
      const outside = inSection(section, 2, 16);
      const inside = inSection(section, 2, -10);
      placeAt(outside.x, groundAt(outside.x, outside.z) + 0.1, outside.z);
      expect(goTo(inside.x, inside.z), `section ${section.index}`).toBeGreaterThan(10);
    }
  });

  it('has stairs up to the walkway, which continues through the towers around the town', () => {
    const { stairSections, corners } = land.plan.townPlan.wall;
    for (const index of stairSections) {
      const section = sections[index];
      const { stairs } = section;
      if (!stairs) throw new Error(`Section ${index} has no stairs`);
      const lane = -(WALL.thickness / 2 + 1.5);
      const foot = inSection(section, stairs.footX - 2, lane);
      placeAt(foot.x, groundAt(foot.x, foot.z) + 0.1, foot.z);
      const landing = inSection(section, (stairs.landingFrom + stairs.landingTo) / 2, lane);
      expect(goTo(landing.x, landing.z), `stairs of section ${index}`).toBeLessThan(0.5);
      expect(player.position.y).toBeCloseTo(stairs.landingTop, 0);
      const top = inSection(section, (stairs.landingFrom + stairs.landingTo) / 2, 0);
      expect(goTo(top.x, top.z), `landing of section ${index}`).toBeLessThan(0.5);
    }
    // All the way around: every tower and every stretch of wall in turn.
    const first = stairSections[stairSections.length - 1];
    for (let i = 1; i <= corners.length; i += 1) {
      const corner = corners[(first + i) % corners.length];
      const middle = inSection(sections[(first + i) % corners.length], 0, 0);
      // Walk past the tower's middle on the side that faces the town, like a person would.
      expect(goTo(corner.x, corner.z), `tower ${(first + i) % corners.length}`).toBeLessThan(0.5);
      expect(player.position.y).toBeCloseTo(corner.top, 0);
      expect(goTo(middle.x, middle.z), `wall after tower ${(first + i) % corners.length}`).toBeLessThan(0.5);
    }
  }, 120_000);

  it('has a bridge that carries people over the river with dry feet', () => {
    const { bridge } = land.plan;
    const along = (distance: number): [number, number] => [
      bridge.x + bridge.directionX * distance,
      bridge.z + bridge.directionZ * distance,
    ];
    const [startX, startZ] = along(-bridge.halfLength - 12);
    placeAt(startX, groundAt(startX, startZ) + 0.1, startZ);
    expect(goTo(...along(0))).toBeLessThan(0.5);
    expect(player.position.y).toBeGreaterThan(bridge.waterLevel + 2);
    expect(goTo(...along(bridge.halfLength + 12))).toBeLessThan(0.5);
  });

  it('has solid houses', () => {
    const { houses } = land.plan.townPlan;
    for (let i = 0; i < houses.length; i += 97) {
      const house = houses[i];
      const type = HOUSE_TYPES[house.type];
      const front = type.depth / 2;
      const [sin, cos] = [Math.sin(house.yaw), Math.cos(house.yaw)];
      const x = house.x + sin * (front + 2.2);
      const z = house.z + cos * (front + 2.2);
      placeAt(x, groundAt(x, z) + 0.1, z);
      goTo(house.x, house.z, 6);
      const depth = (player.position.x - house.x) * sin + (player.position.z - house.z) * cos;
      expect(depth, `house ${i}`).toBeGreaterThan(front + 0.25);
    }
  });
});

describe('trees', () => {
  it('have solid trunks near the walker only', () => {
    const { x, z } = land.plan.town;
    let tree = -1;
    let nearest = Infinity;
    // A tree in the open countryside, with nothing else to bump into.
    trees.forEachNear(x, z, 1500, (candidate, distance) => {
      if (distance < 450 || distance > nearest) return;
      const o = candidate * TREE_STRIDE;
      if (Math.abs(groundAt(land.trees[o] + 4, land.trees[o + 2]) - land.trees[o + 1]) > 0.8) return;
      tree = candidate;
      nearest = distance;
    });
    const o = tree * TREE_STRIDE;
    const [treeX, treeZ] = [land.trees[o], land.trees[o + 2]];
    placeAt(treeX + 4, groundAt(treeX + 4, treeZ) + 0.1, treeZ);
    expect(trunks.count).toBeGreaterThan(0);
    expect(trunks.count).toBeLessThan(400);
    goTo(treeX, treeZ, 6);
    const gap = Math.hypot(player.position.x - treeX, player.position.z - treeZ);
    expect(gap).toBeGreaterThan(0.3 + trees.trunkRadiusOf(tree));
    expect(gap).toBeLessThan(2.5);
  });

  it('can be pointed at from far away', () => {
    const o = 500 * TREE_STRIDE;
    const [x, y, z] = [land.trees[o], land.trees[o + 1], land.trees[o + 2]];
    const eye = new Vector3(x, y + 400, z);
    const found = trees.firstOnRay(eye, new Vector3(0, -1, 0), 1000);
    expect(found).not.toBeNull();
    expect(found?.distance).toBeGreaterThan(360);
    expect(found?.distance).toBeLessThan(400);
    expect(trees.firstOnRay(eye, new Vector3(0, 1, 0), 1000)).toBeNull();
  });
});

describe('the settled land', () => {
  it('is the same for the same seed', () => {
    const again = settleLand('TITAN-001', generateTerrain('TITAN-001'));
    expect(JSON.stringify(again.plan)).toBe(JSON.stringify(land.plan));
    expect(again.trees).toEqual(land.trees);
    expect(again.siteMap).toEqual(land.siteMap);
  }, 120_000);

  it('has a river that never flows uphill and ends in the lake', () => {
    const { river, lake } = land.plan;
    for (let i = 1; i < river.length; i += 1) {
      expect(river[i].level).toBeLessThanOrEqual(river[i - 1].level + 1e-6);
    }
    expect(river[river.length - 1].level).toBeCloseTo(lake.level, 0);
    expect((sampleWaterLevel(land.waterLevels, lake.x, lake.z) ?? 0) - groundAt(lake.x, lake.z)).toBeGreaterThan(2);
  });

  it('has streams that run down out of the town’s way into other water', () => {
    const { streams, town } = land.plan;
    expect(streams.length).toBeGreaterThanOrEqual(4);
    for (const stream of streams) {
      expect(stream.length * 4).toBeGreaterThanOrEqual(120);
      for (let i = 1; i < stream.length; i += 1) {
        expect(stream[i].level).toBeLessThanOrEqual(stream[i - 1].level + 1e-6);
        expect(Math.hypot(stream[i].x - stream[i - 1].x, stream[i].z - stream[i - 1].z)).toBeLessThan(6);
      }
      // The water surface is drawn between its height samples just like the ground, so the
      // two are compared the same way. Stones and steps may break the surface here and there,
      // but never for long.
      let wet = 0;
      let dryRun = 0;
      for (const point of stream) {
        expect(Math.hypot(point.x - town.x, point.z - town.z)).toBeGreaterThan(town.radius + 40);
        const depth = (sampleHeight(land.waterLevels, point.x, point.z) ?? -1e3) - groundAt(point.x, point.z);
        dryRun = depth > 0 ? 0 : dryRun + 1;
        if (depth > 0) wet += 1;
        expect(dryRun).toBeLessThanOrEqual(8);
      }
      expect(wet / stream.length).toBeGreaterThan(2 / 3);
    }
  });

  it('keeps houses, lamps and trees out of the water and off the walls', () => {
    const { townPlan, countryHouses, town } = land.plan;
    const depthAt = (x: number, z: number): number => (sampleWaterLevel(land.waterLevels, x, z) ?? -1e3) - groundAt(x, z);
    for (const { x, z } of [...townPlan.houses, ...countryHouses, ...townPlan.lamps]) {
      expect(depthAt(x, z)).toBeLessThanOrEqual(0);
    }
    for (let o = 0; o < land.trees.length; o += TREE_STRIDE) {
      expect(depthAt(land.trees[o], land.trees[o + 2])).toBeLessThanOrEqual(0.05);
    }
    for (const house of townPlan.houses) {
      expect(Math.hypot(house.x - town.x, house.z - town.z)).toBeLessThan(town.radius - 6);
    }
  });

  it('surrounds the town with a wall without gaps', () => {
    const { corners, gates } = land.plan.townPlan.wall;
    expect(corners.length).toBeGreaterThan(8);
    expect(gates.length).toBeGreaterThanOrEqual(2);
    expect(sections.length).toBe(corners.length);
    for (const corner of corners) expect(corner.top - groundAt(corner.x, corner.z)).toBeGreaterThan(8);
  });

  it('lets the river, the streams and the lake shore be heard from where they are', () => {
    const { plan } = land;
    const water = planWaterSounds(plan, (x, z) => sampleHeight(heights, x, z), (x, z) => sampleWaterLevel(land.waterLevels, x, z));
    expect(water.river.length).toBe(plan.river.length);
    expect(water.rush.length).toBeGreaterThanOrEqual(plan.streams.reduce((sum, stream) => sum + stream.length, 0));
    // The shore is found in nearly every direction from the middle of the lake, at the water's edge.
    expect(water.shore.length).toBeGreaterThan(150);
    for (const point of water.shore) expect(Math.abs(groundAt(point.x, point.z) - plan.lake.level)).toBeLessThan(3);

    const ear = 1.6;
    const shore = water.shore[0];
    const atShore = hearSpread(water.shore, shore.x, plan.lake.level + ear, shore.z, 260);
    expect(atShore.loudness).toBeGreaterThan(0.6);
    const mid = plan.river[Math.floor(plan.river.length / 2)];
    const besideRiver = hearSpread(water.river, mid.x + mid.halfWidth + 3, mid.level + ear, mid.z, 320);
    expect(besideRiver.loudness).toBeGreaterThan(0.5);
    // In the middle of the town the river is at most a murmur.
    const { town } = plan;
    const inTown = hearSpread(water.river, town.x, town.height + ear, town.z, 320);
    expect(inTown.loudness).toBeLessThan(besideRiver.loudness * 0.6);
  });
});

describe('what the great wall hides', () => {
  interface Spot {
    x: number;
    y: number;
    z: number;
  }

  /** An independent check: whether a straight line of sight runs into the wall, not through a gate. */
  function blocked(from: Spot, to: Spot): boolean {
    const { corners, gates } = land.plan.townPlan.wall;
    return corners.some((a, section) => {
      const b = corners[(section + 1) % corners.length];
      const side = (p: Spot): number => (b.x - a.x) * (p.z - a.z) - (b.z - a.z) * (p.x - a.x);
      const share = side(from) / (side(from) - side(to));
      if (!(share > 0 && share < 1)) return false;
      const length = Math.hypot(b.x - a.x, b.z - a.z);
      const x = from.x + (to.x - from.x) * share;
      const z = from.z + (to.z - from.z) * share;
      const along = ((x - a.x) * (b.x - a.x) + (z - a.z) * (b.z - a.z)) / (length * length);
      if (along < 0 || along > 1) return false;
      const open = gates.some((gate) => gate.section === section) && Math.abs(along - 0.5) * length < WALL.gateWidth / 2;
      return !open && from.y + (to.y - from.y) * share < a.top + (b.top - a.top) * along;
    });
  }

  it('never leaves out anything that can be seen', () => {
    const { plaza, wall } = land.plan.townPlan;
    const random = new SeededRandom(4711);
    const reach = Math.hypot(wall.corners[0].x - plaza.x, wall.corners[0].z - plaza.z);
    let hidden = 0;
    for (let view = 0; view < 400; view += 1) {
      const around = random.range(0, Math.PI * 2);
      const away = reach * random.range(0, 2.6);
      const x = plaza.x + Math.cos(around) * away;
      const z = plaza.z + Math.sin(around) * away;
      const height = random.next() < 0.7 ? 1.7 : random.range(2, 60);
      const eye = { x, y: groundAt(x, z) + height, z };
      const horizon = new WallHorizon(wall);
      horizon.look(eye);
      // The viewer may move a little before it is worked out again.
      const later = { x: eye.x + random.range(-0.4, 0.4), y: eye.y + random.range(-0.4, 0.4), z: eye.z + random.range(-0.4, 0.4) };
      for (let i = 0; i < 60; i += 1) {
        const direction = random.range(0, Math.PI * 2);
        const distance = reach * random.range(0, 3);
        const middle = { x: plaza.x + Math.cos(direction) * distance, z: plaza.z + Math.sin(direction) * distance };
        const radius = random.range(2, 60);
        const top = groundAt(middle.x, middle.z) + random.range(1, 30);
        if (!horizon.hides(middle.x, middle.z, radius, top)) continue;
        hidden += 1;
        for (let k = 0; k < 24; k += 1) {
          const turn = random.range(0, Math.PI * 2);
          const out = radius * Math.sqrt(random.next());
          const point = { x: middle.x + Math.cos(turn) * out, y: top - (k % 3) * 4, z: middle.z + Math.sin(turn) * out };
          if (!blocked(later, point)) throw new Error(`visible, but left out: from ${JSON.stringify(later)} to ${JSON.stringify(point)}`);
        }
      }
    }
    expect(hidden).toBeGreaterThan(2000);
  });

  it('hides most of the town from a person outside', () => {
    const { plaza, houses, wall } = land.plan.townPlan;
    const { corners } = wall;
    const corner = corners[2];
    const x = plaza.x + (corner.x - plaza.x) * 1.5;
    const z = plaza.z + (corner.z - plaza.z) * 1.5;
    const horizon = new WallHorizon(wall);
    horizon.look({ x, y: groundAt(x, z) + 1.7, z });
    const hidden = houses.filter((house) => horizon.hides(house.x, house.z, 9, house.y + 14)).length;
    expect(hidden / houses.length).toBeGreaterThan(0.6);
  });
});
