import RAPIER from '@dimforge/rapier3d-compat';
import { Vector3 } from 'three';
import { beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '../../src/core/Configuration';
import { PhysicsManager, initialisePhysics } from '../../src/physics/PhysicsManager';
import { GrappleGear, LET_GO, REEL_HEIGHT, WIRE_LENGTH, type GearControls } from '../../src/player/GrappleGear';
import { createHookSearch } from '../../src/player/HookSearch';
import { PlayerController, type MoveIntent } from '../../src/player/PlayerController';

const STEP = 1 / 60;
const STILL: MoveIntent = { strafe: 0, advance: 0, sprint: false };
const FLOOR = 100;
/** Height of the eyes above the feet when looking out of them. */
const EYES = 1.62;
/** The face of a wall 30 m high runs east to west 40 m north of the middle; it is 4 m thick. */
const WALL = { face: -40, top: FLOOR + 30 };
/** A tower 40 m high, far to the east. */
const TOWER = { x: 200, z: -40, top: FLOOR + 40 };

beforeAll(() => initialisePhysics());

interface Yard {
  physics: PhysicsManager;
  player: PlayerController;
  gear: GrappleGear;
  /** Where the view looks from: the player's eyes. */
  eye(): Vector3;
}

/**
 * Flat ground with the wall and the tower on it, and a player wearing the gear.
 * @param smooth a smooth pillar that hooks cannot hold on, like a Titan
 */
function createYard(
  start: Vector3,
  options: { inside?: boolean; smooth?: { x: number; z: number }; parapet?: 'plain' | 'on brackets' } = {},
): Yard {
  const physics = new PhysicsManager();
  physics.addStatic(RAPIER.ColliderDesc.cuboid(500, 5, 500).setTranslation(0, FLOOR - 5, 0), 'ground');
  physics.addStatic(RAPIER.ColliderDesc.cuboid(80, 15, 2).setTranslation(0, FLOOR + 15, WALL.face - 2), 'great wall');
  physics.addStatic(RAPIER.ColliderDesc.cuboid(3, 20, 3).setTranslation(TOWER.x, FLOOR + 20, TOWER.z), 'house');
  // A parapet 1 m high and 0.4 m thick along the near edge of the wall's top...
  if (options.parapet === 'plain') {
    physics.addStatic(RAPIER.ColliderDesc.cuboid(80, 0.5, 0.2).setTranslation(0, WALL.top + 0.5, WALL.face - 0.2), 'great wall');
  }
  // ...or one as on the great wall: 0.6 m thick, standing on brackets 0.55 m out from the face,
  // with its underside 0.3 m below the top.
  if (options.parapet === 'on brackets') {
    physics.addStatic(RAPIER.ColliderDesc.cuboid(80, 0.675, 0.3).setTranslation(0, WALL.top + 0.375, WALL.face + 0.25), 'great wall');
  }
  const player = new PlayerController(physics, start);
  physics.step(STEP);
  const { smooth } = options;
  const search = createHookSearch(() => ({
    physics,
    body: player.bodyCollider,
    smoothOnRay: smooth
      ? (origin, direction, reach) => {
          // An upright pillar 2 m wide and 15 m high.
          const flat = Math.hypot(direction.x, direction.z);
          const along = ((smooth.x - origin.x) * direction.x + (smooth.z - origin.z) * direction.z) / (flat * flat);
          const miss = Math.hypot(origin.x + direction.x * along - smooth.x, origin.z + direction.z * along - smooth.z);
          const y = origin.y + direction.y * along - FLOOR;
          return along > 0 && along < reach && miss < 1 && y > 0 && y < 15 ? { distance: along - 1 } : null;
        }
      : undefined,
  }));
  const gear = new GrappleGear(search, () => options.inside ?? false);
  return { physics, player, gear, eye: () => player.position.clone().setY(player.position.y + EYES) };
}

/** The direction from the eyes to a point. */
function lookAt(yard: Yard, x: number, y: number, z: number): Vector3 {
  return new Vector3(x, y, z).sub(yard.eye()).normalize();
}

/** Lets the yard run, with the same controls all along. */
function run(yard: Yard, seconds: number, controls: GearControls, look: Vector3, intent: MoveIntent = STILL, each?: () => void): void {
  for (let i = 0; i < Math.round(seconds / STEP); i += 1) {
    yard.gear.step(STEP, controls, yard.eye(), look, yard.player);
    yard.player.step(STEP, intent, 0, DEFAULT_SETTINGS, null, yard.gear);
    yard.physics.step(STEP);
    each?.();
  }
}

const reelsOf = (player: PlayerController): Vector3 => player.position.clone().setY(player.position.y + REEL_HEIGHT);
const LEFT: GearControls = { ...LET_GO, left: true };


describe('trace', () => {
  it('traces the climb', () => {
    const yard = createYard(new Vector3(0, FLOOR + 0.05, WALL.face + 12));
    run(yard, 0.3, LET_GO, new Vector3(0, 0, -1));
    const look = lookAt(yard, 0, WALL.top - 1, WALL.face);
    const [hook] = yard.gear.hooks;
    let i = 0;
    run(yard, 4, { left: true, right: false, reel: true, boost: false }, look, STILL, () => {
      i += 1;
      const { position: p, motion: v, grounded } = yard.player;
      if (p.y > WALL.top - 4 && i % 3 === 0) console.log(i, p.y.toFixed(2), p.z.toFixed(2), 'v', v.y.toFixed(2), v.z.toFixed(2), hook.state, hook.climbing, hook.climbed, grounded, yard.player.flying);
    });
  });
});
