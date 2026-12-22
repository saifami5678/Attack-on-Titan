import RAPIER from '@dimforge/rapier3d-compat';
import { Vector3 } from 'three';
import { beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '../../src/core/Configuration';
import { SWIMMING_DEPTH } from '../../src/people/Swimming';
import { PhysicsManager, initialisePhysics } from '../../src/physics/PhysicsManager';
import { FollowCamera } from '../../src/player/FollowCamera';
import { findLandingSpot, type Surroundings } from '../../src/player/LandingSpot';
import { PlayerController, slopePace, type MoveIntent } from '../../src/player/PlayerController';
import { ViewGlide } from '../../src/player/ViewGlide';
import type { Solid } from '../../src/world/structures/Solids';

const STEP = 1 / 60;
const STILL: MoveIntent = { strafe: 0, advance: 0, sprint: false };
const FORWARD: MoveIntent = { strafe: 0, advance: 1, sprint: false };
const FLOOR = 100;

beforeAll(() => initialisePhysics());

/** A flat floor, with a wall of 4 m height that faces south at z = -10. */
function createRoom(): PhysicsManager {
  const physics = new PhysicsManager();
  physics.addStatic(RAPIER.ColliderDesc.cuboid(500, 5, 500).setTranslation(0, FLOOR - 5, 0), 'ground');
  physics.addStatic(RAPIER.ColliderDesc.cuboid(20, 2, 1).setTranslation(0, FLOOR + 2, -11), 'house');
  return physics;
}

function createPlayer(physics: PhysicsManager, height = FLOOR + 0.05): PlayerController {
  const player = new PlayerController(physics, new Vector3(0, height, 0));
  physics.step(STEP);
  return player;
}

function run(
  physics: PhysicsManager,
  player: PlayerController,
  seconds: number,
  intent: MoveIntent,
  water: number | null = null,
  yaw = Math.PI,
): void {
  for (let i = 0; i < Math.round(seconds / STEP); i += 1) {
    player.step(STEP, intent, yaw, DEFAULT_SETTINGS, water);
    physics.step(STEP);
  }
}

describe('a person on land', () => {
  it('walks, runs and jumps as a fit adult does', () => {
    const physics = createRoom();
    const player = createPlayer(physics);
    run(physics, player, 1, STILL);
    run(physics, player, 2, FORWARD);
    expect(player.speed).toBeCloseTo(1.5, 1);
    run(physics, player, 2, { ...FORWARD, sprint: true });
    expect(player.speed).toBeGreaterThan(4.5);
    expect(player.speed).toBeLessThan(6);
    run(physics, player, 1, STILL);
    expect(player.speed).toBeLessThan(0.05);
    player.pressJump();
    let highest = 0;
    for (let i = 0; i < 60; i += 1) {
      run(physics, player, STEP, STILL);
      highest = Math.max(highest, player.position.y - FLOOR);
    }
    expect(highest).toBeGreaterThan(0.42);
    expect(highest).toBeLessThan(0.6);
  });

  it('walks backwards slowly, unless the body turns around', () => {
    const physics = createRoom();
    const player = createPlayer(physics);
    run(physics, player, 2, { strafe: 0, advance: -1, sprint: true }, null, 0);
    expect(player.speed).toBeLessThan(2.5);
    run(physics, player, 2, { strafe: 0, advance: -1, sprint: true, facesTravel: true }, null, 0);
    expect(player.speed).toBeGreaterThan(4.5);
  });
});

describe('a staircase drawn on top of a ramp', () => {
  const RISE = 0.185;
  const TREAD = 0.251;
  const STEPS = 60;
  const TOP = FLOOR + STEPS * RISE;
  const END = -STEPS * TREAD;
  const rampAt = (z: number): number => FLOOR + (Math.max(0, -z) * RISE) / TREAD;

  /** Steps going north from z = 0 that only feet touch, over a ramp through their inner corners. */
  function createStairs(): PhysicsManager {
    const physics = new PhysicsManager();
    physics.addStatic(RAPIER.ColliderDesc.cuboid(500, 5, 500).setTranslation(0, FLOOR - 5, 0), 'ground');
    const solid = (points: number[][], onlyForFeet = false): Solid => ({ thing: 'wall staircase', corners: new Float32Array(points.flat()), onlyForFeet });
    const box = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): number[][] =>
      [x0, x1].flatMap((x) => [y0, y1].flatMap((y) => [z0, z1].map((z) => [x, y, z])));
    const solids = [
      solid([-1.2, 1.2].flatMap((x) => [[x, FLOOR, 0], [x, TOP, END], [x, FLOOR, END]])),
      solid(box(-1.2, FLOOR, END - 10, 1.2, TOP, END)),
    ];
    for (let i = 0; i < STEPS; i += 1) {
      solids.push(solid(box(-1.2, FLOOR + i * RISE - 0.3, -(i + 1) * TREAD, 1.2, FLOOR + (i + 1) * RISE, -i * TREAD), true));
    }
    physics.addStructures(solids);
    physics.step(STEP);
    return physics;
  }

  it('lets feet find the steps, while bodies, cameras and rays pass over the ramp', () => {
    const physics = createStairs();
    for (const i of [3, 17, 42]) {
      const z = -(i + 0.5) * TREAD;
      const near = rampAt(z);
      expect(physics.groundBelow(0, z, near, undefined, true)?.height).toBeCloseTo(FLOOR + (i + 1) * RISE, 3);
      expect(physics.groundBelow(0, z, near)?.height).toBeCloseTo(rampAt(z), 3);
      expect(physics.castRay(new Vector3(0, TOP + 5, z), new Vector3(0, -1, 0), 100)?.point.y).toBeCloseTo(rampAt(z), 3);
      expect(physics.hasRoom(new Vector3(0, rampAt(z) + 0.05, z))).toBe(true);
    }
  });

  it('carries a person up and down at the pace of real people on stairs', () => {
    const physics = createStairs();
    const player = createPlayer(physics);
    run(physics, player, 2.5, FORWARD, null, 0);
    const from = player.position.clone();
    run(physics, player, 5, FORWARD, null, 0);
    const up = Math.abs(player.position.z - from.z) / 5;
    expect(up).toBeGreaterThan(0.6);
    expect(up).toBeLessThan(1);
    // A rounded body resting on a slope of 36 degrees sits about 11 cm above it; feet reach down.
    const above = player.position.y - rampAt(player.position.z);
    expect(above, `height above the ramp at ${up.toFixed(2)} m/s`).toBeGreaterThan(-0.05);
    expect(above, `height above the ramp at ${up.toFixed(2)} m/s`).toBeLessThan(0.13);
    run(physics, player, 1, FORWARD, null, Math.PI);
    const turned = player.position.clone();
    run(physics, player, 2, FORWARD, null, Math.PI);
    expect(player.position.z, 'still on the stairs').toBeLessThan(-0.5);
    const down = Math.abs(player.position.z - turned.z) / 2;
    expect(down, `from ${turned.z.toFixed(2)} to ${player.position.z.toFixed(2)}, top at ${END}`).toBeGreaterThan(0.8);
    expect(down, `from ${turned.z.toFixed(2)} to ${player.position.z.toFixed(2)}, height ${(player.position.y - rampAt(player.position.z)).toFixed(2)}`).toBeLessThan(1.5);
    expect(slopePace(0)).toBe(1);
  });
});

describe('floors that people built', () => {
  it('carry a running and jumping person without sinking, sticking or stumbling', () => {
    for (const half of [10, 60, 250]) {
      const physics = new PhysicsManager();
      physics.addStatic(RAPIER.ColliderDesc.cuboid(half, 5, half).setTranslation(0, FLOOR - 5, 0), 'great wall');
      const player = createPlayer(physics);
      let lowest = Infinity;
      let stumbles = 0;
      let before = 0;
      for (let i = 0; i < 1800; i += 1) {
        if (i % 130 === 0) player.pressJump();
        // Turning all the time keeps the runner in a circle that fits on the smallest floor.
        run(physics, player, STEP, { ...FORWARD, sprint: i % 600 > 300 }, null, i * 0.025);
        lowest = Math.min(lowest, player.position.y - FLOOR);
        // Letting go of the run key slows people down gradually; a stumble happens at once.
        if (i > 60 && player.speed < before - 1) stumbles += 1;
        before = player.speed;
      }
      expect(lowest, `floor of ${half * 2} m`).toBeGreaterThan(-0.04);
      expect(stumbles, `floor of ${half * 2} m`).toBe(0);
    }
  });
});

describe('the solid world', () => {
  it('finds solid things where they are, step after step, as they come, move and go', () => {
    const physics = createRoom();
    const down = new Vector3(0, -1, 0);
    const below = (x: number) => physics.castRay(new Vector3(x, FLOOR + 10, 30), down, 20)?.thing;
    const start = physics.world.colliders.len();
    const person = physics.addStatic(RAPIER.ColliderDesc.capsule(0.6, 0.24).setTranslation(0, FLOOR + 0.84, 30), 'person');
    physics.step(STEP);
    expect(below(0)).toBe('person');
    for (let i = 1; i <= 30; i += 1) {
      physics.move(person, { x: i * 0.1, y: FLOOR + 0.84, z: 30 });
      physics.step(STEP);
    }
    expect(below(3)).toBe('person');
    expect(below(0)).toBe('ground');
    physics.remove(person);
    physics.step(STEP);
    expect(below(3)).toBe('ground');
    expect(physics.world.colliders.len()).toBe(start);
    // The player's body is made and removed through Rapier's own calls.
    const player = createPlayer(physics);
    run(physics, player, 1, FORWARD);
    expect(player.position.y - FLOOR).toBeGreaterThan(-0.04);
    expect(Math.hypot(player.position.x, player.position.z)).toBeGreaterThan(1);
    player.dispose();
    physics.step(STEP);
    expect(physics.world.colliders.len()).toBe(start);
  });
});

describe('a person in water', () => {
  it('is slowed down by wading, the more the deeper it gets', () => {
    const speeds = [0, 0.4, 0.8, 1.1].map((depth) => {
      const physics = createRoom();
      const player = createPlayer(physics);
      run(physics, player, 3, FORWARD, FLOOR + depth);
      expect(player.medium).toBe('ground');
      expect(player.waterDepth).toBeCloseTo(depth, 1);
      return player.speed;
    });
    for (let i = 1; i < speeds.length; i += 1) expect(speeds[i]).toBeLessThanOrEqual(speeds[i - 1]);
    expect(speeds[1]).toBeLessThan(1.2);
    expect(speeds[3]).toBeGreaterThan(0.5);
  });

  it('floats with the head above the surface and swims', () => {
    const physics = createRoom();
    const water = FLOOR + 6;
    const player = createPlayer(physics);
    run(physics, player, 8, STILL, water);
    expect(player.medium).toBe('water');
    expect(player.position.y).toBeCloseTo(water - SWIMMING_DEPTH, 1);
    run(physics, player, 4, FORWARD, water);
    expect(player.speed).toBeGreaterThan(0.8);
    expect(player.speed).toBeLessThan(1.1);
    run(physics, player, 4, { ...FORWARD, sprint: true }, water);
    expect(player.speed).toBeGreaterThan(1.3);
    expect(player.speed).toBeLessThan(1.7);
    expect(player.position.y).toBeCloseTo(water - SWIMMING_DEPTH, 1);
  });

  it('is caught by deep water after falling from a wall', () => {
    const physics = createRoom();
    const water = FLOOR + 7;
    const player = createPlayer(physics, FLOOR + 37);
    let deepest = Infinity;
    for (let i = 0; i < 600; i += 1) {
      run(physics, player, STEP, STILL, water);
      deepest = Math.min(deepest, player.position.y);
    }
    expect(deepest).toBeLessThan(water - 2);
    expect(deepest).toBeGreaterThan(FLOOR - 0.1);
    expect(player.position.y).toBeCloseTo(water - SWIMMING_DEPTH, 1);
  });

  it('stands up again where it is shallow', () => {
    const physics = createRoom();
    const player = createPlayer(physics);
    run(physics, player, 4, STILL, FLOOR + 3);
    expect(player.medium).toBe('water');
    run(physics, player, 3, STILL, FLOOR + 1);
    expect(player.medium).toBe('ground');
    expect(player.position.y).toBeCloseTo(FLOOR, 1);
  });
});

describe('becoming the player', () => {
  const dry: Surroundings = { heightAt: () => FLOOR, waterLevelAt: () => null };
  const eye = new Vector3(0, FLOOR + 30, 20);
  const towards = (x: number, y: number, z: number): Vector3 => new Vector3(x, y, z).sub(eye).normalize();

  it('lands where one points: on the ground, or on top of a building', () => {
    const physics = createRoom();
    physics.step(STEP);
    const ground = findLandingSpot(dry, physics, eye, towards(5, FLOOR, 3));
    expect(ground?.distanceTo(new Vector3(5, FLOOR, 3))).toBeLessThan(0.1);
    const roof = findLandingSpot(dry, physics, eye, towards(2, FLOOR + 4, -11));
    expect(roof?.distanceTo(new Vector3(2, FLOOR + 4, -11))).toBeLessThan(0.1);
  });

  it('stands in front of a wall that one points at, not inside it', () => {
    const physics = createRoom();
    physics.step(STEP);
    const low = new Vector3(0, FLOOR + 1.7, 5);
    const spot = findLandingSpot(dry, physics, low, new Vector3(0, 0, -1));
    expect(spot?.y).toBeCloseTo(FLOOR, 0);
    expect(spot?.z).toBeGreaterThan(-9.6);
    expect(spot?.z).toBeLessThan(-8.5);
    expect(spot && physics.hasRoom(spot)).toBe(true);
  });

  it('floats where one points at deep water', () => {
    const physics = createRoom();
    physics.step(STEP);
    const lake: Surroundings = { heightAt: () => FLOOR, waterLevelAt: () => FLOOR + 5 };
    const spot = findLandingSpot(lake, physics, eye, towards(0, FLOOR + 5, 6));
    expect(spot?.y).toBeCloseTo(FLOOR + 5 - SWIMMING_DEPTH, 1);
    expect(spot?.z).toBeCloseTo(6, 0);
  });

  it('uses the spot below when pointing at the sky, and nothing outside the land', () => {
    const physics = createRoom();
    physics.step(STEP);
    const below = findLandingSpot(dry, physics, eye, new Vector3(0, 1, 0));
    expect(below?.distanceTo(new Vector3(0, FLOOR, 20))).toBeLessThan(0.1);
    const nowhere: Surroundings = { heightAt: () => null, waterLevelAt: () => null };
    expect(findLandingSpot(nowhere, physics, eye, new Vector3(0, 1, 0))).toBeNull();
  });

  it('looks for room next to things that are in the way', () => {
    const physics = createRoom();
    physics.addStatic(RAPIER.ColliderDesc.cylinder(3, 0.4).setTranslation(5, FLOOR + 3, 5), 'tree');
    physics.step(STEP);
    const inside = new Vector3(5.2, FLOOR + 0.04, 5);
    expect(physics.hasRoom(inside)).toBe(false);
    const room = physics.findRoom(inside);
    expect(physics.hasRoom(room)).toBe(true);
    expect(room.distanceTo(inside)).toBeLessThan(2);
    expect(room.y).toBeCloseTo(FLOOR, 0);
  });
});

describe('the camera behind the player', () => {
  it('keeps its distance, but never enters a wall', () => {
    const physics = createRoom();
    physics.step(STEP);
    const camera = new FollowCamera();
    const free = (from: Vector3, direction: Vector3, reach: number, radius: number): number =>
      physics.freeDistance(from, direction, reach, radius);
    const out = new Vector3();
    const place = (feet: Vector3, yaw: number): Vector3 => {
      for (let i = 0; i < 240; i += 1) camera.place(STEP, feet, 1.5, yaw, -0.1, 3.2, free, () => null, out);
      return out;
    };
    // Looking north in the open: the camera hangs behind, to the south.
    const open = place(new Vector3(0, FLOOR, 0), 0);
    expect(open.z).toBeGreaterThan(3);
    expect(open.z).toBeLessThan(3.4);
    // Looking south with the back to the wall, whose surface is at z = -10.
    const tight = place(new Vector3(0, FLOOR, -9), Math.PI);
    expect(tight.z).toBeGreaterThan(-9.95);
    expect(tight.z).toBeLessThan(-9.2);
  });

  it('stays above water', () => {
    const camera = new FollowCamera();
    const out = new Vector3();
    for (let i = 0; i < 60; i += 1) {
      camera.place(STEP, new Vector3(0, 0, 0), 1.7, 0, 0.6, 3.2, (_, __, reach) => reach, () => 1.5, out);
    }
    expect(out.y).toBeGreaterThan(1.6);
  });
});

describe('gliding to another view', () => {
  it('starts where the view was, ends exactly where it belongs and tilts by the full amount', () => {
    const glide = new ViewGlide();
    const target = new Vector3(10, 5, -3);
    glide.begin(new Vector3(0, 50, 0), 1, 0.7);
    const view = target.clone();
    let tilt = glide.apply(STEP, view);
    expect(view.distanceTo(new Vector3(0, 50, 0))).toBeLessThan(0.1);
    let previous = view.distanceTo(target);
    while (glide.active) {
      view.copy(target);
      tilt += glide.apply(STEP, view);
      expect(view.distanceTo(target)).toBeLessThanOrEqual(previous + 1e-9);
      previous = view.distanceTo(target);
    }
    expect(view.distanceTo(target)).toBeLessThan(1e-6);
    expect(tilt).toBeCloseTo(0.7, 5);
  });
});
