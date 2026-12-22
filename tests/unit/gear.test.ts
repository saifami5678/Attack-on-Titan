import RAPIER from '@dimforge/rapier3d-compat';
import { Vector3 } from 'three';
import { beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '../../src/core/Configuration';
import { PhysicsManager, initialisePhysics } from '../../src/physics/PhysicsManager';
import { GrappleGear, LET_GO, REEL_HEIGHT, WIRE_LENGTH, type Carrier, type GearControls } from '../../src/player/GrappleGear';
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
/** A house 8 m square with walls 6 m high and a roof as steep as 60 degrees, far to the west. */
const HOUSE = { x: -150, z: 0, half: 4, eaves: FLOOR + 6 };

beforeAll(() => initialisePhysics());

interface Yard {
  physics: PhysicsManager;
  player: PlayerController;
  gear: GrappleGear;
  /** Where the view looks from: the player's eyes. */
  eye(): Vector3;
}

/** An upright pillar 2 m wide and 15 m high that walks about, as a Titan does, and takes hooks along. */
class Walker implements Carrier {
  holds = true;
  constructor(
    public x: number,
    public z: number,
  ) {}

  hold(point: Readonly<Vector3>): { where(out: Vector3): Vector3 } {
    const dx = point.x - this.x;
    const dz = point.z - this.z;
    const { y } = point;
    return { where: (out) => out.set(this.x + dx, y, this.z + dz) };
  }
}

/**
 * Flat ground with the wall and the tower on it, and a player wearing the gear.
 * @param walker something that moves about, as a Titan does
 */
function createYard(
  start: Vector3,
  options: { inside?: boolean; walker?: Walker; parapet?: 'plain' | 'on brackets'; leaning?: boolean } = {},
): Yard {
  const physics = new PhysicsManager();
  physics.addStatic(RAPIER.ColliderDesc.cuboid(500, 5, 500).setTranslation(0, FLOOR - 5, 0), 'ground');
  if (options.leaning) {
    // Like the great wall, whose foot is 1.2 m further out than its top on each side.
    const corners: number[] = [];
    for (const x of [-80, 80]) corners.push(x, FLOOR, WALL.face + 1.2, x, WALL.top, WALL.face, x, FLOOR, WALL.face - 4, x, WALL.top, WALL.face - 4);
    const hull = RAPIER.ColliderDesc.convexHull(new Float32Array(corners));
    if (!hull) throw new Error('The leaning wall has no shape');
    physics.addStatic(hull, 'great wall');
  } else {
    physics.addStatic(RAPIER.ColliderDesc.cuboid(80, 15, 2).setTranslation(0, FLOOR + 15, WALL.face - 2), 'great wall');
  }
  physics.addStatic(RAPIER.ColliderDesc.cuboid(3, 20, 3).setTranslation(TOWER.x, FLOOR + 20, TOWER.z), 'house');
  const { x, z, half, eaves } = HOUSE;
  physics.addStatic(RAPIER.ColliderDesc.cuboid(half, (eaves - FLOOR) / 2, half).setTranslation(x, (eaves + FLOOR) / 2, z), 'house');
  const ridge = eaves + half * Math.tan(Math.PI / 3);
  const roof = RAPIER.ColliderDesc.convexHull(new Float32Array([
    x - half, eaves, z - half, x + half, eaves, z - half, x - half, eaves, z + half, x + half, eaves, z + half,
    x - half, ridge, z, x + half, ridge, z,
  ]));
  if (!roof) throw new Error('The roof has no shape');
  physics.addStatic(roof, 'house');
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
  const { walker } = options;
  const search = createHookSearch(() => ({
    physics,
    body: player.bodyCollider,
    carrierOnRay: walker
      ? (origin: Vector3, direction: Vector3, reach: number) => {
          if (!walker.holds) return null;
          const flat = Math.hypot(direction.x, direction.z);
          const along = ((walker.x - origin.x) * direction.x + (walker.z - origin.z) * direction.z) / (flat * flat);
          const miss = Math.hypot(origin.x + direction.x * along - walker.x, origin.z + direction.z * along - walker.z);
          const y = origin.y + direction.y * (along - 1) - FLOOR;
          return along > 1 && along - 1 < reach && miss < 1 && y > 0 && y < 15 ? { distance: along - 1, carrier: walker } : null;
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

describe('the grapple gear', () => {
  it('fires a hook where the view points; it holds on a wall and comes back from the sky', () => {
    const yard = createYard(new Vector3(0, FLOOR + 0.05, 0));
    run(yard, 0.5, LET_GO, new Vector3(0, 0, -1));
    const look = lookAt(yard, 0, FLOOR + 20, WALL.face);
    const aim = yard.gear.aim(yard.eye(), look, yard.player.position);
    expect(aim.reaches && aim.grips).toBe(true);
    expect(aim.point.z).toBeCloseTo(WALL.face, 1);
    expect(aim.point.y).toBeCloseTo(FLOOR + 20, 0);

    const [hook] = yard.gear.hooks;
    let heldAfter = Infinity;
    let seconds = 0;
    run(yard, 0.5, LEFT, look, STILL, () => {
      seconds += STEP;
      if (hook.state === 'holding') heldAfter = Math.min(heldAfter, seconds);
    });
    // 44 m of wire at 190 m/s.
    expect(heldAfter).toBeGreaterThan(0.2);
    expect(heldAfter).toBeLessThan(0.3);
    expect(hook.target.distanceTo(aim.point)).toBeLessThan(0.5);

    run(yard, 0.6, LET_GO, look);
    expect(hook.state).toBe('stowed');
    const sky = new Vector3(0, 1, 1).normalize();
    expect(yard.gear.aim(yard.eye(), sky, yard.player.position).reaches).toBe(false);
    let held = false;
    run(yard, 0.4, LEFT, sky, STILL, () => (held ||= hook.state === 'holding'));
    expect(held).toBe(false);
    expect(hook.state).toBe('returning');
    run(yard, 0.6, LEFT, sky);
    expect(hook.state).toBe('stowed');
  });

  it('cannot reach further than its wire', () => {
    const yard = createYard(new Vector3(0, FLOOR + 0.05, 60));
    run(yard, 0.3, LET_GO, new Vector3(0, 0, -1));
    const look = lookAt(yard, 0, FLOOR + 10, WALL.face);
    const aim = yard.gear.aim(yard.eye(), look, yard.player.position);
    expect(WIRE_LENGTH).toBeLessThan(100);
    expect(aim.reaches).toBe(false);
    expect(aim.distance).toBe(WIRE_LENGTH);
  });

  it('holds on something that walks about, such as a Titan, goes along with it, and lets go once it falls', () => {
    const walker = new Walker(0, -20);
    const yard = createYard(new Vector3(0, FLOOR + 0.05, 0), { walker });
    run(yard, 0.3, LET_GO, new Vector3(0, 0, -1));
    const look = lookAt(yard, 0, FLOOR + 12, WALL.face);
    const aim = yard.gear.aim(yard.eye(), look, yard.player.position);
    expect(aim.reaches && aim.grips).toBe(true);
    expect(aim.carrier).toBe(walker);
    expect(aim.distance).toBeLessThan(25);
    const [hook] = yard.gear.hooks;
    run(yard, 0.4, LEFT, look);
    expect(hook.state).toBe('holding');
    const bite = hook.target.clone();
    // It walks east at 3 m/s; the hook goes with it, and the wire pulls the wearer up and along.
    let highest = 0;
    run(yard, 3, { ...LEFT, reel: true }, look, STILL, () => {
      walker.x += 3 * STEP;
      highest = Math.max(highest, yard.player.position.y - FLOOR);
      expect(hook.state).toBe('holding');
    });
    // The hook moves at the gear's step, before the walker takes its next one.
    expect(Math.abs(hook.target.x - bite.x - walker.x)).toBeLessThan(3 * STEP + 1e-9);
    expect(hook.target.y).toBeCloseTo(bite.y, 5);
    expect(highest).toBeGreaterThan(5);
    expect(yard.player.position.x).toBeGreaterThan(3);
    // It falls: the hook comes free, and the wearer drops.
    walker.holds = false;
    run(yard, 0.1, { ...LEFT, reel: true }, look);
    expect(hook.state === 'returning' || hook.state === 'stowed').toBe(true);
    expect(hook.carrier).toBeNull();
    expect(yard.gear.holding).toBe(false);
  });

  it('pulls the wearer up a wall 30 m high and over its edge onto the top', () => {
    const yard = createYard(new Vector3(0, FLOOR + 0.05, WALL.face + 12));
    run(yard, 0.3, LET_GO, new Vector3(0, 0, -1));
    // Seen from below, the top itself is hidden: the hook bites the face just under it.
    const look = lookAt(yard, 0, WALL.top - 1, WALL.face);
    const aim = yard.gear.aim(yard.eye(), look, yard.player.position);
    expect(aim.grips).toBe(true);
    expect(aim.ledge).toBeCloseTo(WALL.top, 1);

    const [hook] = yard.gear.hooks;
    let longest = 0;
    let topAfter = Infinity;
    let seconds = 0;
    run(yard, 9, { ...LEFT, reel: true }, look, STILL, () => {
      seconds += STEP;
      if (hook.state === 'holding' && !hook.climbing && !hook.climbed) {
        longest = Math.max(longest, reelsOf(yard.player).distanceTo(hook.target) - hook.length);
      }
      if (yard.player.grounded && yard.player.position.y > WALL.top - 0.2) topAfter = Math.min(topAfter, seconds);
    });
    const { position } = yard.player;
    expect(position.y).toBeCloseTo(WALL.top, 0);
    expect(position.z).toBeLessThan(WALL.face);
    expect(position.z).toBeGreaterThan(WALL.face - 4);
    expect(yard.player.grounded).toBe(true);
    expect(topAfter).toBeLessThan(6);
    // Up on top, the hook lets go by itself, or it would pull the wearer back down.
    expect(['returning', 'stowed']).toContain(hook.state);
    // The wire never got longer than the reel allowed.
    expect(longest).toBeLessThan(0.05);
    console.log(`On top of the 30 m wall after ${topAfter.toFixed(1)} s`);
  });

  it('climbs past a parapet on top of the wall, and the wire never pulls back over the edge', () => {
    const yard = createYard(new Vector3(0, FLOOR + 0.05, WALL.face + 12), { parapet: 'plain' });
    run(yard, 0.3, LET_GO, new Vector3(0, 0, -1));
    const look = lookAt(yard, 0, WALL.top - 1, WALL.face);
    expect(yard.gear.aim(yard.eye(), look, yard.player.position).ledge).toBeCloseTo(WALL.top, 1);
    let seconds = 0;
    let above = Infinity;
    let onWalkway = Infinity;
    let lowestAfter = Infinity;
    let innermost = Infinity;
    let retreat = 0;
    run(yard, 9, { ...LEFT, reel: true }, look, STILL, () => {
      seconds += STEP;
      const { position, grounded } = yard.player;
      if (position.y > WALL.top + 0.3) above = Math.min(above, seconds);
      if (seconds > above) {
        lowestAfter = Math.min(lowestAfter, position.y);
        // Once over the top, the body never goes back out towards the edge, apart from the
        // centimetre or two that the physics may push it off the parapet's face.
        innermost = Math.min(innermost, position.z);
        retreat = Math.max(retreat, position.z - innermost);
      }
      if (grounded && position.z < WALL.face - 0.4 && Math.abs(position.y - WALL.top) < 0.2) onWalkway = Math.min(onWalkway, seconds);
    });
    const { position } = yard.player;
    expect(yard.player.grounded).toBe(true);
    expect(position.y).toBeCloseTo(WALL.top, 0);
    // Behind the parapet, on the walkway.
    expect(position.z).toBeLessThan(WALL.face - 0.4);
    expect(onWalkway - above).toBeLessThan(1.5);
    expect(lowestAfter).toBeGreaterThan(WALL.top - 0.2);
    expect(retreat).toBeLessThan(0.05);
    console.log(`Over the parapet: above the top after ${above.toFixed(1)} s, on the walkway ${(onWalkway - above).toFixed(2)} s later`);
  });

  it('climbs out round a parapet that juts out on brackets, without catching the head under it', () => {
    const yard = createYard(new Vector3(0, FLOOR + 0.05, WALL.face + 12), { parapet: 'on brackets' });
    run(yard, 0.3, LET_GO, new Vector3(0, 0, -1));
    const look = lookAt(yard, 0, WALL.top - 1.5, WALL.face);
    const aim = yard.gear.aim(yard.eye(), look, yard.player.position);
    expect(aim.ledge).toBeCloseTo(WALL.top, 1);
    // Seen along the hook's flight, which slants a little, the parapet juts out about 0.55 m.
    expect(aim.front).toBeGreaterThan(0.5);
    expect(aim.front).toBeLessThan(0.75);
    run(yard, 9, { ...LEFT, reel: true }, look);
    const { position } = yard.player;
    expect(yard.player.grounded).toBe(true);
    expect(position.y).toBeCloseTo(WALL.top, 0);
    expect(position.z).toBeLessThan(WALL.face - 0.4);
    expect(['returning', 'stowed']).toContain(yard.gear.hooks[0].state);
  });

  it('climbs a leaning wall from a hook fired at a slant, without rubbing along the stone', () => {
    // Standing well off to one side, so that the hook flies at about 50 degrees to the face.
    const yard = createYard(new Vector3(-12, FLOOR + 0.05, WALL.face + 11), { leaning: true });
    run(yard, 0.3, LET_GO, new Vector3(0, 0, -1));
    const look = lookAt(yard, 0, WALL.top - 1.5, WALL.face + 0.05);
    const aim = yard.gear.aim(yard.eye(), look, yard.player.position);
    expect(aim.ledge).toBeCloseTo(WALL.top, 1);
    // Straight into the face, not along the slanting flight.
    expect(aim.inwards?.z).toBeCloseTo(-1, 2);
    let seconds = 0;
    let onWalkway = Infinity;
    run(yard, 9, { ...LEFT, reel: true }, look, STILL, () => {
      seconds += STEP;
      const { position, grounded } = yard.player;
      if (grounded && position.z < WALL.face - 0.4 && Math.abs(position.y - WALL.top) < 0.2) onWalkway = Math.min(onWalkway, seconds);
    });
    expect(yard.player.grounded).toBe(true);
    expect(yard.player.position.y).toBeCloseTo(WALL.top, 0);
    expect(onWalkway).toBeLessThan(5);
    console.log(`Up the leaning wall from a slant after ${onWalkway.toFixed(1)} s`);
  });

  it('finds the top 4 m above where the hook bit, and climbs up to it', () => {
    const yard = createYard(new Vector3(0, FLOOR + 0.05, WALL.face + 12), { parapet: 'on brackets' });
    run(yard, 0.3, LET_GO, new Vector3(0, 0, -1));
    const look = lookAt(yard, 0, WALL.top - 4, WALL.face);
    expect(yard.gear.aim(yard.eye(), look, yard.player.position).ledge).toBeCloseTo(WALL.top, 1);
    run(yard, 9, { ...LEFT, reel: true }, look);
    const { position } = yard.player;
    expect(yard.player.grounded).toBe(true);
    expect(position.y).toBeCloseTo(WALL.top, 0);
    expect(position.z).toBeLessThan(WALL.face - 0.4);
  });

  it('finds no top to climb onto under a steep roof', () => {
    const yard = createYard(new Vector3(HOUSE.x, FLOOR + 0.05, HOUSE.z + 14));
    run(yard, 0.3, LET_GO, new Vector3(0, 0, -1));
    const aim = yard.gear.aim(yard.eye(), lookAt(yard, HOUSE.x, HOUSE.eaves - 1, HOUSE.z + HOUSE.half), yard.player.position);
    expect(aim.grips).toBe(true);
    expect(aim.ledge).toBeNull();
  });

  it('finds no top far above where the hook bit, and the wearer hangs there', () => {
    const yard = createYard(new Vector3(0, FLOOR + 0.05, WALL.face + 12));
    run(yard, 0.3, LET_GO, new Vector3(0, 0, -1));
    const look = lookAt(yard, 0, WALL.top - 8, WALL.face);
    expect(yard.gear.aim(yard.eye(), look, yard.player.position).ledge).toBeNull();
    run(yard, 6, { ...LEFT, reel: true }, look);
    expect(yard.gear.hooks[0].state).toBe('holding');
    expect(yard.player.grounded).toBe(false);
    expect(yard.player.position.y).toBeGreaterThan(WALL.top - 11);
    expect(yard.player.position.y).toBeLessThan(WALL.top - 8);
  });

  it('carries the wearer fast, and the body keeps its speed after letting go', () => {
    const yard = createYard(new Vector3(TOWER.x - 6, FLOOR + 0.05, TOWER.z + 62));
    run(yard, 0.3, LET_GO, new Vector3(0, 0, -1));
    const look = lookAt(yard, TOWER.x, FLOOR + 36, TOWER.z + 3);
    run(yard, 1.6, LEFT, look);
    const { player } = yard;
    expect(player.flying).toBe(true);
    expect(player.grounded).toBe(false);
    const released = player.speed;
    expect(released).toBeGreaterThan(12);
    run(yard, 0.4, LET_GO, look);
    expect(player.grounded).toBe(false);
    // Air resistance takes a little; walking rules in the air would have taken about half.
    expect(player.speed).toBeGreaterThan(released * 0.9);
    console.log(`${released.toFixed(1)} m/s when letting go, ${player.speed.toFixed(1)} m/s 0.4 s later`);
    run(yard, 6, LET_GO, look);
    expect(player.grounded).toBe(true);
    expect(player.flying).toBe(false);
  });

  it('uses gas to reel in, and refills quickly only inside the walls', () => {
    for (const inside of [true, false]) {
      const yard = createYard(new Vector3(0, FLOOR + 0.05, WALL.face + 60), { inside });
      run(yard, 0.3, LET_GO, new Vector3(0, 0, -1));
      const look = lookAt(yard, 0, FLOOR + 25, WALL.face);
      run(yard, 2, { ...LEFT, reel: true }, look);
      const used = 1 - yard.gear.gas;
      expect(used).toBeGreaterThan(0.1);
      expect(used).toBeLessThan(0.16);
      // Back on the ground.
      run(yard, 8, LET_GO, look);
      expect(yard.player.grounded).toBe(true);
      yard.gear.gas = 0.5;
      run(yard, 1, LET_GO, look);
      const filled = yard.gear.gas - 0.5;
      if (inside) expect(filled).toBeCloseTo(0.25, 2);
      else expect(filled).toBeCloseTo(1 / 60, 2);
    }
  });

  it('gives no push of gas without gas, nor on an ordinary jump', () => {
    const yard = createYard(new Vector3(0, FLOOR + 0.05, 0));
    run(yard, 0.3, LET_GO, new Vector3(0, 0, -1));
    yard.player.pressJump();
    let highest = 0;
    run(yard, 1.2, { ...LET_GO, boost: true }, new Vector3(0, 1, 0), STILL, () => {
      highest = Math.max(highest, yard.player.position.y - FLOOR);
    });
    expect(highest).toBeLessThan(0.65);
    expect(yard.gear.gas).toBe(1);
    expect(yard.player.flying).toBe(false);

    yard.gear.gas = 0;
    const look = lookAt(yard, 0, FLOOR + 25, WALL.face);
    run(yard, 0.4, { ...LEFT, reel: true, boost: true }, look);
    expect(yard.gear.hiss).toBe(0);
    expect(yard.gear.gas).toBe(0);
  });

  it('pushes with gas in a burst at each press, but gas alone lifts nobody', () => {
    // Lifted high by a hook near the top of the tower, which is close by.
    const yard = createYard(new Vector3(TOWER.x - 6, FLOOR + 0.05, TOWER.z + 30));
    run(yard, 0.3, LET_GO, new Vector3(0, 0, -1));
    run(yard, 2.4, LEFT, lookAt(yard, TOWER.x, FLOOR + 36, TOWER.z + 3));
    const { player, gear } = yard;
    expect(player.position.y - FLOOR).toBeGreaterThan(15);

    // Let go and push level to the west: first the burst, then the steady push.
    const west = new Vector3(-1, 0, 0);
    const gained = (seconds: number): number => {
      const before = player.motion.x;
      run(yard, seconds, { ...LET_GO, boost: true }, west);
      return before - player.motion.x;
    };
    const burst = gained(0.3);
    const steady = gained(0.3);
    expect(player.grounded).toBe(false);
    expect(burst).toBeGreaterThan(9);
    expect(steady).toBeGreaterThan(3.5);
    expect(burst).toBeGreaterThan(steady * 2);
    // Let go of the push and press again: another burst.
    run(yard, 0.1, LET_GO, west);
    expect(gained(0.3)).toBeGreaterThan(9);

    // Pushing straight up only slows the fall: the body never gains speed upwards.
    const used = gear.gas;
    const before = player.motion.y;
    let previous = before;
    let rose = false;
    run(yard, 1.5, { ...LET_GO, boost: true }, new Vector3(0, 1, 0), STILL, () => {
      if (!player.grounded && player.motion.y > previous + 1e-6) rose = true;
      previous = player.motion.y;
    });
    expect(rose).toBe(false);
    expect(gear.gas).toBeLessThan(used);
    // Falling without gas loses 9.8 m/s of upward speed a second; with it, about 2.8.
    if (!player.grounded) expect(player.motion.y).toBeGreaterThan(before - 1.5 * 5);
    console.log(`burst ${burst.toFixed(1)} m/s, steady ${steady.toFixed(1)} m/s in 0.3 s; gas left ${(gear.gas * 100).toFixed(0)}%`);
  });

  it('lets go when the player stops playing, and is stowed at once when moved elsewhere', () => {
    const yard = createYard(new Vector3(0, FLOOR + 0.05, 0));
    run(yard, 0.3, LET_GO, new Vector3(0, 0, -1));
    const look = lookAt(yard, 0, FLOOR + 20, WALL.face);
    run(yard, 0.5, { left: true, right: true, reel: false, boost: false }, look);
    expect(yard.gear.hooks.map((hook) => hook.state)).toEqual(['holding', 'holding']);
    run(yard, 0.1, LET_GO, look);
    expect(yard.gear.hooks.map((hook) => hook.state)).toEqual(['returning', 'returning']);
    // Pressed again while still coming back, a hook flies out as soon as it is home.
    run(yard, 0.5, LEFT, look);
    expect(yard.gear.hooks[0].state).toBe('holding');
    yard.gear.stow();
    yard.player.teleport(new Vector3(30, FLOOR + 0.05, 30));
    expect(yard.gear.holding).toBe(false);
    expect(yard.player.flying).toBe(false);
  });
});
