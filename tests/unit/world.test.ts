import { Matrix4, Vector3 } from 'three';
import { beforeAll, describe, expect, it } from 'vitest';
import type { Townsperson } from '../../src/people/town/Population';
import { PeopleBodies } from '../../src/physics/PeopleBodies';
import { PhysicsManager, initialisePhysics } from '../../src/physics/PhysicsManager';
import { PlayerController, type MoveIntent } from '../../src/player/PlayerController';
import { Atmosphere, groundIlluminance, skyToAmbient } from '../../src/rendering/Atmosphere';
import { sunDirection } from '../../src/simulation/Celestial';
import { GROUND_LIMITS, classifyGround } from '../../src/world/GroundRules';
import { ROCK_STRIDE, placeRocks } from '../../src/world/RockPlacement';
import { createRockCollisionPoints, createRockGeometry } from '../../src/world/RockShapes';
import {
  HEIGHTMAP_SIZE,
  SAMPLE_SPACING,
  TerrainShape,
  generateTerrain,
  sampleHeight,
  sampleSlopeDegrees,
  type TerrainFields,
} from '../../src/world/TerrainGenerator';
import {
  CHUNK_VERTICES,
  LOD_STRIDES,
  buildChunkIndices,
  buildChunks,
  toHalfFloat,
} from '../../src/world/TerrainGeometry';
import { SHADOW_MAP_SIZE, computeTerrainShadow } from '../../src/world/TerrainShadow';
import { REGION_SIZE } from '../../src/world/WorldCoordinates';
import { WorldSeed } from '../../src/world/WorldSeed';

// Fewer raindrops than the real app keeps the tests quick; the code path is identical.
const QUICK = { dropletCount: 12_000 };
const STEP = 1 / 60;
const STILL: MoveIntent = { strafe: 0, advance: 0, sprint: false };
const MOVEMENT = { walkSpeed: 3.2, sprintMultiplier: 2.2, jumpHeight: 1.1 };

let fields: TerrainFields;

beforeAll(async () => {
  await initialisePhysics();
  fields = generateTerrain('TITAN-001', QUICK);
}, 120_000);

describe('terrain generation', () => {
  it('gives identical land for the same seed and different land for another', () => {
    const again = generateTerrain('TITAN-001', QUICK);
    expect(again.heights).toEqual(fields.heights);
    expect(again.flow).toEqual(fields.flow);
    const other = generateTerrain('TITAN-002', QUICK);
    let different = 0;
    for (let i = 0; i < other.heights.length; i += 997) {
      if (Math.abs(other.heights[i] - fields.heights[i]) > 1) different += 1;
    }
    expect(different).toBeGreaterThan(900);
  }, 120_000);

  it('contains valid numbers with real mountains and valleys', () => {
    let low = Infinity;
    let high = -Infinity;
    for (const height of fields.heights) {
      if (!Number.isFinite(height)) throw new Error('Found a height that is not a number');
      low = Math.min(low, height);
      high = Math.max(high, height);
    }
    expect(high - low).toBeGreaterThan(450);
    expect(high).toBeLessThan(2300);
    expect(low).toBeGreaterThan(-100);
  });

  it('gives each seed mountains of its own', () => {
    const peaks = ['TITAN-001', 'TITAN-002', 'Northern Reach'].map((name) => {
      const shape = new TerrainShape(new WorldSeed(name));
      let peak = { x: 0, y: -Infinity, z: 0 };
      for (let z = -1900; z <= 1900; z += 50) {
        for (let x = -1900; x <= 1900; x += 50) {
          const y = shape.heightAt(x, z);
          if (y > peak.y) peak = { x, y, z };
        }
      }
      return peak;
    });
    for (const peak of peaks) {
      expect(peak.y).toBeGreaterThan(1000);
      expect(peak.y).toBeLessThan(2000);
    }
    // The highest summits stand in different places.
    for (let i = 0; i < peaks.length; i += 1) {
      for (let j = i + 1; j < peaks.length; j += 1) {
        expect(Math.hypot(peaks[i].x - peaks[j].x, peaks[i].z - peaks[j].z)).toBeGreaterThan(300);
      }
    }
  });

  it('meets the distant land exactly at the region border', () => {
    const shape = new TerrainShape(new WorldSeed('TITAN-001'));
    for (const along of [-1800, -640, 0, 904, 2000]) {
      const edge = -REGION_SIZE / 2;
      expect(sampleHeight(fields.heights, along, edge)).toBeCloseTo(shape.heightAt(along, edge), 2);
    }
  });

  it('reports no height outside the region', () => {
    expect(sampleHeight(fields.heights, 5000, 0)).toBeNull();
    expect(sampleHeight(fields.heights, 0, Number.NaN)).toBeNull();
  });
});

describe('terrain geometry', () => {
  it('builds valid triangles that face upwards at every detail level', () => {
    const { positions } = buildChunks(fields.heights);
    for (const stride of LOD_STRIDES) {
      const indices = buildChunkIndices(stride);
      expect(Math.max(...indices)).toBeLessThan(CHUNK_VERTICES);
      const surface = (64 / stride) ** 2 * 6;
      const corner = (i: number): Vector3 => new Vector3().fromArray(positions, indices[i] * 3);
      for (let i = 0; i < surface; i += 3) {
        const a = corner(i);
        const normal = corner(i + 1).sub(a).cross(corner(i + 2).sub(a));
        expect(normal.y).toBeGreaterThan(0);
      }
    }
  });

  it('converts numbers to half precision correctly', () => {
    expect(toHalfFloat(0)).toBe(0);
    expect(toHalfFloat(1)).toBe(0x3c00);
    expect(toHalfFloat(-2)).toBe(0xc000);
    expect(toHalfFloat(0.5)).toBe(0x3800);
    expect(toHalfFloat(1e9)).toBe(0x7bff);
  });
});

describe('ground rules', () => {
  it('classifies typical places sensibly', () => {
    const wild = { dry: 100, road: -100, paving: -100, canopy: 0 };
    expect(classifyGround(150, 2, 0.1, wild)).toBe('Meadow');
    expect(classifyGround(300, 20, 0.1, wild)).toBe('Mossy hillside');
    expect(classifyGround(400, 55, 0.1, wild)).toBe('Bare rock');
    expect(classifyGround(GROUND_LIMITS.snowFull + 50, 10, 0.1, wild)).toBe('Snow');
    expect(classifyGround(150, 2, 0.97, wild)).toBe('Loose stones');
  });

  it('puts water, streets, roads and forests before the natural ground', () => {
    const wild = { dry: 100, road: -100, paving: -100, canopy: 0 };
    expect(classifyGround(150, 2, 0.1, { ...wild, dry: -1 })).toBe('Under water');
    expect(classifyGround(150, 2, 0.1, { ...wild, paving: 1 })).toBe('Cobbled street');
    expect(classifyGround(150, 2, 0.1, { ...wild, road: 1 })).toBe('Dirt road');
    expect(classifyGround(150, 2, 0.1, { ...wild, canopy: 0.9 })).toBe('Forest floor');
  });
});

describe('mountain shadows', () => {
  it('lights nearly everything at noon and leaves slopes dark at a low sun', () => {
    const share = (hour: number): number => {
      const shadow = computeTerrainShadow(fields.heights, sunDirection(hour, 52));
      expect(shadow.length).toBe(SHADOW_MAP_SIZE ** 2);
      return shadow.reduce((sum, value) => sum + value, 0) / shadow.length / 255;
    };
    const noon = share(12);
    const evening = share(18);
    expect(noon).toBeGreaterThan(0.97);
    expect(evening).toBeLessThan(noon - 0.15);
    expect(share(0)).toBe(0);
  });

  it('matches a direct check along the light ray', () => {
    const sun = sunDirection(17.5, 52);
    const shadow = computeTerrainShadow(fields.heights, sun);
    let agree = 0;
    let checked = 0;
    for (let row = 40; row < SHADOW_MAP_SIZE - 40; row += 23) {
      for (let column = 40; column < SHADOW_MAP_SIZE - 40; column += 23) {
        const value = shadow[row * SHADOW_MAP_SIZE + column] / 255;
        if (value > 0.1 && value < 0.9) continue;
        const x = column * SAMPLE_SPACING * 2 - REGION_SIZE / 2;
        const z = row * SAMPLE_SPACING * 2 - REGION_SIZE / 2;
        const height = (sampleHeight(fields.heights, x, z) ?? 0) + 1;
        let blocked = false;
        for (let t = 12; t < 4000 && !blocked; t += 6) {
          const ground = sampleHeight(fields.heights, x + sun.x * t, z + sun.z * t);
          if (ground === null) break;
          blocked = ground > height + sun.y * t;
        }
        checked += 1;
        if (blocked === value < 0.5) agree += 1;
      }
    }
    expect(checked).toBeGreaterThan(150);
    expect(agree / checked).toBeGreaterThan(0.95);
  });
});

describe('atmosphere', () => {
  const atmosphere = new Atmosphere();

  it('makes sunlight white at noon, red at sunset and absent at night', () => {
    const noon = atmosphere.sunlightAtGround(0.9);
    const sunset = atmosphere.sunlightAtGround(0.03);
    expect(noon[2] / noon[0]).toBeGreaterThan(0.75);
    expect(sunset[2] / sunset[0]).toBeLessThan(0.2);
    expect(atmosphere.sunlightAtGround(-0.1)).toEqual([0, 0, 0]);
  });

  it('gives a blue sky by day and a much darker one by night', () => {
    const moon = { x: 0, y: -1, z: 0 };
    const brightness = (hour: number): number => {
      const sun = sunDirection(hour, 52);
      const table = atmosphere.buildSkyTable(sun, moon, 0);
      expect(table.data.every(Number.isFinite)).toBe(true);
      const direct = atmosphere.sunlightAtGround(sun.y);
      const ambient = skyToAmbient(table, sun, direct);
      // Blue sky, but whitened by the clouds in it.
      if (hour === 12) expect(ambient[2]).toBeGreaterThan(ambient[0] * 1.1);
      return groundIlluminance(ambient, direct, sun.y);
    };
    const noon = brightness(12);
    const dusk = brightness(19);
    const midnight = brightness(0);
    expect(noon).toBeGreaterThan(dusk);
    expect(dusk).toBeGreaterThan(midnight);
    expect(noon / midnight).toBeGreaterThan(500);
  });
});

describe('physics matches the visible ground', () => {
  it('finds the solid ground within 2 cm of the drawn surface', () => {
    const physics = new PhysicsManager();
    physics.addTerrain(fields.heights);
    physics.step(STEP);
    const down = new Vector3(0, -1, 0);
    let worst = 0;
    for (let i = 0; i < 400; i += 1) {
      const x = ((i * 137.31) % 3900) - 1950 + 0.37;
      const z = ((i * 311.77) % 3900) - 1950 + 0.71;
      const hit = physics.castRay(new Vector3(x, 3000, z), down, 5000);
      const expected = sampleHeight(fields.heights, x, z);
      expect(hit?.thing).toBe('ground');
      if (hit && expected !== null) worst = Math.max(worst, Math.abs(hit.point.y - expected));
    }
    expect(worst).toBeLessThan(0.02);
    physics.dispose();
  });
});

describe('rocks', () => {
  it('are placed the same way for the same seed, in valid positions', () => {
    const rocks = placeRocks('TITAN-001', fields);
    expect(placeRocks('TITAN-001', fields)).toEqual(rocks);
    expect(rocks.length % ROCK_STRIDE).toBe(0);
    expect(rocks.length / ROCK_STRIDE).toBeGreaterThan(300);
    expect(rocks.every(Number.isFinite)).toBe(true);
  });

  it('have outward-facing surfaces', () => {
    for (let variant = 0; variant < 4; variant += 1) {
      const geometry = createRockGeometry(variant, 4);
      const position = geometry.getAttribute('position');
      const normal = geometry.getAttribute('normal');
      for (let i = 0; i < position.count; i += 7) {
        const p = new Vector3().fromBufferAttribute(position, i);
        const n = new Vector3().fromBufferAttribute(normal, i);
        expect(p.dot(n)).toBeGreaterThan(0);
      }
    }
  });
});

describe('player movement', () => {
  function createFlatWorld(slopeDegrees = 0): { physics: PhysicsManager; heights: Float32Array } {
    const rise = Math.tan((slopeDegrees * Math.PI) / 180);
    const heights = new Float32Array(HEIGHTMAP_SIZE * HEIGHTMAP_SIZE);
    for (let row = 0; row < HEIGHTMAP_SIZE; row += 1) {
      for (let column = 0; column < HEIGHTMAP_SIZE; column += 1) {
        heights[row * HEIGHTMAP_SIZE + column] =
          100 + Math.max(0, column - 512) * SAMPLE_SPACING * rise;
      }
    }
    const physics = new PhysicsManager();
    physics.addTerrain(heights);
    return { physics, heights };
  }

  function run(
    physics: PhysicsManager,
    player: PlayerController,
    seconds: number,
    intent: MoveIntent,
    yaw = 0,
  ): void {
    for (let i = 0; i < Math.round(seconds / STEP); i += 1) {
      player.step(STEP, intent, yaw, MOVEMENT);
      physics.step(STEP);
    }
  }

  it('falls, lands and stands still on the ground', () => {
    const { physics } = createFlatWorld();
    const player = new PlayerController(physics, new Vector3(0, 106, 0));
    physics.step(STEP);
    run(physics, player, 3, STILL);
    expect(player.grounded).toBe(true);
    expect(player.position.y).toBeGreaterThan(99.95);
    expect(player.position.y).toBeLessThan(100.06);
  });

  it('walks at the chosen speed in the direction faced, and sprints faster', () => {
    const { physics } = createFlatWorld();
    const player = new PlayerController(physics, new Vector3(-100, 100.1, 0));
    physics.step(STEP);
    run(physics, player, 1, STILL);
    run(physics, player, 2, { strafe: 0, advance: 1, sprint: false });
    expect(player.position.z).toBeLessThan(-5.4);
    expect(player.position.z).toBeGreaterThan(-6.5);
    expect(Math.abs(player.position.x + 100)).toBeLessThan(0.05);
    expect(player.speed).toBeCloseTo(MOVEMENT.walkSpeed, 1);

    run(physics, player, 1.5, { strafe: 0, advance: 1, sprint: true }, -Math.PI / 2);
    expect(player.position.x).toBeGreaterThan(-93);
    expect(player.speed).toBeCloseTo(MOVEMENT.walkSpeed * MOVEMENT.sprintMultiplier, 0);
  });

  it('jumps to about the chosen height, once per press, and lands again', () => {
    const { physics } = createFlatWorld();
    const player = new PlayerController(physics, new Vector3(0, 100.1, 0));
    physics.step(STEP);
    run(physics, player, 1, STILL);
    const floor = player.position.y;
    player.pressJump();
    let peak = 0;
    for (let i = 0; i < 90; i += 1) {
      run(physics, player, STEP, STILL);
      peak = Math.max(peak, player.position.y - floor);
    }
    expect(peak).toBeGreaterThan(0.95);
    expect(peak).toBeLessThan(1.2);
    expect(player.grounded).toBe(true);
    expect(player.position.y).toBeCloseTo(floor, 1);
  });

  it('can climb a hillside but not a cliff', () => {
    const climb = (degrees: number): number => {
      const { physics } = createFlatWorld(degrees);
      const player = new PlayerController(physics, new Vector3(-2, 100.1, 0.7));
      physics.step(STEP);
      run(physics, player, 1, STILL);
      run(physics, player, 5, { strafe: 1, advance: 0, sprint: true });
      return player.position.y - 100;
    };
    expect(climb(30)).toBeGreaterThan(6);
    expect(climb(65)).toBeLessThan(1);
    expect(climb(54)).toBeLessThan(1);
  });

  it('is stopped by a boulder', () => {
    const { physics } = createFlatWorld();
    const rocks = Float32Array.from([0, 100.4, -6, 2.4, 0, 0, 0, 1]);
    physics.addRocks({
      rocks,
      matrixOf: (_, __, out) => out.copy(new Matrix4().makeTranslation(0, 100.4, -6)),
      pointsOf: createRockCollisionPoints,
    });
    const player = new PlayerController(physics, new Vector3(0, 100.1, 0));
    physics.step(STEP);
    run(physics, player, 1, STILL);
    run(physics, player, 3, { strafe: 0, advance: 1, sprint: false });
    expect(player.position.z).toBeGreaterThan(-5.2);
  });

  it('cannot walk through a townsperson, who stays solid while walking away', () => {
    const { physics } = createFlatWorld();
    const people = new PeopleBodies(physics);
    const person = { x: 0, y: 100, z: -3, shown: 1, resident: { looks: { size: 1 } } } as unknown as Townsperson;
    const player = new PlayerController(physics, new Vector3(0, 100.1, 0));
    physics.step(STEP);
    for (let i = 0; i < Math.round(3 / STEP); i += 1) {
      people.update([person], player.position.x, player.position.z);
      run(physics, player, STEP, { strafe: 0, advance: 1, sprint: false });
    }
    expect(people.count).toBe(1);
    // The capsules of two bodies keep their middles about half a metre apart.
    expect(player.position.z).toBeGreaterThan(-3 + 0.4);
    // Somebody who walks off is followed by their solid shape, and far away they are no longer solid.
    person.z = -6;
    people.update([person], player.position.x, player.position.z);
    run(physics, player, 1.2, { strafe: 0, advance: 1, sprint: false });
    expect(player.position.z).toBeLessThan(-3);
    person.z = -60;
    people.update([person], player.position.x, player.position.z);
    expect(people.count).toBe(0);
  });

  it('never falls through the generated land while sprinting across it', () => {
    const physics = new PhysicsManager();
    physics.addTerrain(fields.heights);
    const ground = (x: number, z: number): number => sampleHeight(fields.heights, x, z) ?? 0;
    const player = new PlayerController(physics, new Vector3(0, ground(0, 0) + 0.1, 0));
    physics.step(STEP);
    let deepest = 0;
    for (let leg = 0; leg < 12; leg += 1) {
      for (let i = 0; i < 300; i += 1) {
        if (i % 80 === 0) player.pressJump();
        run(physics, player, STEP, { strafe: 0, advance: 1, sprint: true }, leg * 1.9);
        const { x, y, z } = player.position;
        deepest = Math.min(deepest, y - ground(x, z));
      }
    }
    expect(deepest).toBeGreaterThan(-0.25);
    expect(Math.hypot(player.position.x, player.position.z)).toBeGreaterThan(5);
    expect(sampleSlopeDegrees(fields.heights, 0, 0)).not.toBeNull();
  });
});
