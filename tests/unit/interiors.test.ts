import RAPIER from '@dimforge/rapier3d-compat';
import { MeshBasicMaterial, Vector3 } from 'three';
import { beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '../../src/core/Configuration';
import { HouseRooms } from '../../src/physics/HouseRooms';
import { PhysicsManager, initialisePhysics } from '../../src/physics/PhysicsManager';
import { PlayerController, type MoveIntent } from '../../src/player/PlayerController';
import { DoorLeaves, OPEN_REACH, WIDE_OPEN } from '../../src/rendering/DoorLeaves';
import { HousePlaces } from '../../src/world/HousePlaces';
import {
  BARN,
  HOUSE_TYPES,
  HOUSE_WALL,
  INDOOR_CEILING,
  INDOOR_FLOOR,
  wallHeightOf,
} from '../../src/world/landscape/HouseTypes';
import {
  createInsideGeometry,
  doorLeaves,
  encloses,
  lightIndoors,
  overlaps,
  planInterior,
  type Area,
  type InteriorPlan,
} from '../../src/world/structures/HouseInteriors';
import { createHouseGeometry } from '../../src/world/structures/HouseShapes';
import { houseSolids, placementMatrix } from '../../src/world/structures/StructureSolids';

const STEP = 1 / 60;
/** The walking body's radius. */
const BODY = 0.34;

beforeAll(() => initialisePhysics());

/** Floor cells a standing body fits on, flooded from one cell: which cells it can walk to. */
function walkable(plan: InteriorPlan, spacing = 0.05): { at: (x: number, z: number) => boolean; reach: (x: number, z: number) => Set<number> } {
  const { inner, rooms, partitions, furniture } = plan;
  const columns = Math.ceil((inner.x1 - inner.x0) / spacing) + 1;
  const rows = Math.ceil((inner.z1 - inner.z0) / spacing) + 1;
  const shrunk = (a: Area): Area => ({ x0: a.x0 + BODY, z0: a.z0 + BODY, x1: a.x1 - BODY, z1: a.z1 - BODY });
  const inside = (a: Area, x: number, z: number): boolean => x >= a.x0 && x <= a.x1 && z >= a.z0 && z <= a.z1;
  const doorways: Area[] = partitions.map(({ along, at, doorway }) =>
    along === 'x'
      ? { x0: doorway.from + BODY, z0: at - 1, x1: doorway.to - BODY, z1: at + 1 }
      : { x0: at - 1, z0: doorway.from + BODY, x1: at + 1, z1: doorway.to - BODY },
  );
  const at = (x: number, z: number): boolean =>
    (rooms.some((r) => inside(shrunk(r), x, z)) || doorways.some((d) => inside(d, x, z) && inside(shrunk(inner), x, z))) &&
    !furniture.some(({ area }) => inside({ x0: area.x0 - BODY, z0: area.z0 - BODY, x1: area.x1 + BODY, z1: area.z1 + BODY }, x, z));
  const reach = (x: number, z: number): Set<number> => {
    const seen = new Set<number>();
    const cell = (c: number, r: number): number => r * columns + c;
    const start = { c: Math.round((x - inner.x0) / spacing), r: Math.round((z - inner.z0) / spacing) };
    const queue = [start];
    seen.add(cell(start.c, start.r));
    while (queue.length > 0) {
      const { c, r } = queue.pop() as { c: number; r: number };
      for (const [dc, dr] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nc = c + dc;
        const nr = r + dr;
        if (nc < 0 || nr < 0 || nc >= columns || nr >= rows || seen.has(cell(nc, nr))) continue;
        if (!at(inner.x0 + nc * spacing, inner.z0 + nr * spacing)) continue;
        seen.add(cell(nc, nr));
        queue.push({ c: nc, r: nr });
      }
    }
    return seen;
  };
  return { at, reach };
}

describe('rooms inside houses', () => {
  it('furnishes every room and keeps doorways and the ways between them free', () => {
    HOUSE_TYPES.forEach((type, index) => {
      const plan = planInterior(index);
      const kinds = plan.furniture.map(({ kind }) => kind);
      expect(plan.furniture.length, type.name).toBeGreaterThanOrEqual(plan.rooms.length * 2);
      for (const item of plan.furniture) {
        expect(plan.rooms.some((room) => encloses(room, item.area)), `${type.name}: ${item.kind} inside a room`).toBe(true);
        expect(plan.kept.some((k) => overlaps(k, item.area)), `${type.name}: ${item.kind} keeps the way free`).toBe(false);
        for (const other of plan.furniture) {
          if (other !== item) expect(overlaps(item.area, other.area), `${type.name}: ${item.kind} and ${other.kind}`).toBe(false);
        }
      }
      for (const room of plan.rooms) {
        const here = plan.furniture.filter(({ area }) => encloses(room, area)).map(({ kind }) => kind);
        if (room.role === 'kitchen' || room.role === 'cottage' || room.role === 'hall') expect(here, `${type.name} ${room.role}`).toContain('hearth');
        if (room.role === 'bedroom' || room.role === 'cottage') expect(here, `${type.name} ${room.role}`).toContain('bed');
        if (room.role === 'shop') expect(here, type.name).toContain('counter');
        if (room.role === 'workshop') expect(here, type.name).toContain('workbench');
      }
      if (type.floors > 1 || index === BARN) expect(kinds, `${type.name} has a stair up`).toContain('stair');
      if (index === BARN) expect(kinds).toEqual(expect.arrayContaining(['stalls', 'hay', 'cart']));
    });
  });

  it('lets a person walk from every outer door into every room and out by any other door', () => {
    HOUSE_TYPES.forEach((type, index) => {
      const plan = planInterior(index);
      const floor = walkable(plan);
      const doors = plan.gaps.filter(({ kind }) => kind !== 'window');
      expect(doors.length, `${type.name} has a front and a back door`).toBe(2);
      const starts = doors.map((g) => ({ x: g.x + g.inX * (BODY + 0.06), z: g.z + g.inZ * (BODY + 0.06) }));
      for (const start of starts) expect(floor.at(start.x, start.z), `${type.name}: room inside the door`).toBe(true);
      const reached = floor.reach(starts[0].x, starts[0].z);
      const spacing = 0.05;
      const cellOf = (x: number, z: number): number => {
        const columns = Math.ceil((plan.inner.x1 - plan.inner.x0) / spacing) + 1;
        return Math.round((z - plan.inner.z0) / spacing) * columns + Math.round((x - plan.inner.x0) / spacing);
      };
      expect(reached.has(cellOf(starts[1].x, starts[1].z)), `${type.name}: from the front door to the back door`).toBe(true);
      for (const room of plan.rooms) {
        let found = false;
        for (let x = room.x0; x <= room.x1 && !found; x += spacing) {
          for (let z = room.z0; z <= room.z1 && !found; z += spacing) found = reached.has(cellOf(x, z));
        }
        expect(found, `${type.name}: the ${room.role} can be reached`).toBe(true);
      }
    });
  });

  it('hangs every door in its doorway, opening inwards', () => {
    HOUSE_TYPES.forEach((type, index) => {
      const leaves = doorLeaves(index);
      expect(leaves.length, type.name).toBe(index === BARN ? 4 : 2);
      for (const leaf of leaves) {
        expect(leaf.y).toBeCloseTo(INDOOR_FLOOR, 5);
        // The hinge lies in the wall, within the house's outline.
        expect(Math.abs(leaf.x)).toBeLessThanOrEqual(type.width / 2);
        expect(Math.abs(leaf.z)).toBeLessThanOrEqual(type.depth / 2);
        expect(leaf.width).toBeGreaterThan(0.9);
        expect(leaf.height).toBeGreaterThan(2);
      }
    });
  });

  it('draws the inside without broken corners and at a modest cost', () => {
    HOUSE_TYPES.forEach((type, index) => {
      const inside = createInsideGeometry(index);
      const outside = createHouseGeometry(index, 0);
      const positions = inside.getAttribute('position').array;
      expect(Array.from(positions).every(Number.isFinite), type.name).toBe(true);
      const looks = inside.getAttribute('aLook').array;
      expect(Array.from(looks).every(Number.isFinite), type.name).toBe(true);
      expect(Array.from(inside.getAttribute('uv').array).every(Number.isFinite), type.name).toBe(true);
      const added = (inside.index?.count ?? 0) / 3 - (outside.index?.count ?? 0) / 3;
      expect(added, `${type.name}: triangles added inside`).toBeGreaterThan(400);
      expect(added, `${type.name}: triangles added inside`).toBeLessThan(9000);
      // Nothing of the inside pokes out through the roof or walls.
      for (let i = 0; i < positions.length; i += 3) {
        const indoors = looks[(i / 3) * 4 + 3] > 0.5 && looks[(i / 3) * 4] !== 5;
        if (!indoors) continue;
        expect(Math.abs(positions[i]), `${type.name}: inside the walls`).toBeLessThanOrEqual(type.width / 2 + 0.01);
        expect(Math.abs(positions[i + 2]), `${type.name}: inside the walls`).toBeLessThanOrEqual(type.depth / 2 + 0.01);
        expect(positions[i + 1], `${type.name}: below the ceiling`).toBeLessThanOrEqual(Math.min(INDOOR_CEILING, wallHeightOf(type)) + 0.01);
      }
    });
  });

  it('lights every room at night from its own fire or lantern, brightest close to it', () => {
    HOUSE_TYPES.forEach((type, index) => {
      const plan = planInterior(index);
      expect(plan.lights.map((l) => l.room), type.name).toEqual(plan.rooms);
      for (const light of plan.lights) {
        expect(encloses(light.room, { x0: light.x, z0: light.z, x1: light.x, z1: light.z }), type.name).toBe(true);
        // A lantern hangs above anybody's head.
        if (!light.fire) expect(light.y - 0.16, type.name).toBeGreaterThan(INDOOR_FLOOR + 1.95);
      }
      const inside = createInsideGeometry(index);
      const positions = inside.getAttribute('position').array;
      const looks = inside.getAttribute('aLook').array;
      for (const light of plan.lights) {
        let near = 0;
        let far = 2;
        for (let i = 0; i < positions.length / 3; i += 1) {
          const [surface, , , mark] = [looks[i * 4], looks[i * 4 + 1], looks[i * 4 + 2], looks[i * 4 + 3]];
          if (surface === 5 || mark < 0.5) continue;
          expect(mark, type.name).toBeLessThan(2);
          const x = positions[i * 3];
          const z = positions[i * 3 + 2];
          if (!encloses(light.room, { x0: x, z0: z, x1: x, z1: z }, 0.01)) continue;
          const distance = Math.hypot(x - light.x, positions[i * 3 + 1] - light.y, z - light.z);
          if (distance < 1) near = Math.max(near, mark);
          if (distance > 3.5) far = Math.min(far, mark);
        }
        expect(near - 1, `${type.name}: close to the ${light.fire ? 'fire' : 'lantern'}`).toBeGreaterThan(0.5);
        if (far < 2) expect(far - 1, `${type.name}: far from it`).toBeLessThan(0.35);
        // A body is lit as the walls are: more under the light than in the room's far corner.
        const under = lightIndoors(index, new Vector3(light.x, INDOOR_FLOOR + 1.2, light.z));
        const room = light.room;
        const corner = lightIndoors(index, new Vector3(room.x0 + 0.3, INDOOR_FLOOR + 1.2, room.z0 + 0.3));
        expect(under.lamp, type.name).toBeGreaterThan(corner.lamp);
        expect(under.daylight, type.name).toBeGreaterThanOrEqual(0.07 * 0.6);
        expect(under.daylight, type.name).toBeLessThanOrEqual(0.85);
      }
    });
  });
});

describe('walking into a house', () => {
  /** Flat land with one narrow town house on it, its door facing +Z, 8 m east of the middle. */
  function createStreet(type = 0): { physics: PhysicsManager; houses: HousePlaces; rooms: HouseRooms } {
    const physics = new PhysicsManager();
    physics.addStatic(RAPIER.ColliderDesc.cuboid(200, 5, 200).setTranslation(0, -5, 0), 'ground');
    const placement = { x: 8, y: 0, z: 0, yaw: 0, type };
    physics.addStructures(houseSolids(type, placementMatrix(placement), 0));
    const houses = new HousePlaces([placement]);
    const rooms = new HouseRooms(physics, houses);
    physics.step(STEP);
    return { physics, houses, rooms };
  }

  it('is a solid block from afar, and has a way in near the player', () => {
    const { physics, rooms } = createStreet();
    const plan = planInterior(0);
    const door = plan.gaps.find((g) => g.side === 0 && g.kind === 'door');
    if (!door) throw new Error('no front door');
    const from = new Vector3(8 + door.x, 1.2, 10);
    const toward = new Vector3(0, 0, -1);
    const front = HOUSE_TYPES[0].depth / 2;
    expect(physics.castRay(from, toward, 30)?.point.z).toBeCloseTo(front, 2);

    rooms.update(8, 40);
    expect(rooms.count).toBe(0);
    rooms.update(8, 12);
    physics.step(STEP);
    expect(rooms.count).toBe(1);
    const inside = physics.castRay(from, toward, 30);
    expect(inside, 'the ray meets something inside').not.toBeNull();
    expect(inside?.point.z ?? front).toBeLessThan(front - HOUSE_WALL - 0.5);
    // Beside the door the wall is still there.
    const beside = physics.castRay(new Vector3(8 + door.x + 1.5, 1.2, 10), toward, 30);
    expect(beside?.point.z).toBeCloseTo(front, 2);

    rooms.update(8, 60);
    physics.step(STEP);
    expect(rooms.count).toBe(0);
    expect(physics.castRay(from, toward, 30)?.point.z).toBeCloseTo(front, 2);
  });

  it('lets the player walk into every kind of house by either door', () => {
    HOUSE_TYPES.forEach((type, index) => {
      for (const door of planInterior(index).gaps.filter(({ kind }) => kind !== 'window')) {
        const { physics, houses, rooms } = createStreet(index);
        const outside = HOUSE_WALL + 2.5;
        const player = new PlayerController(physics, new Vector3(8 + door.x - door.inX * outside, 0.05, door.z - door.inZ * outside));
        const yaw = Math.atan2(-door.inX, -door.inZ);
        for (let i = 0; i < Math.round(3 / STEP); i += 1) {
          rooms.update(player.position.x, player.position.z);
          player.step(STEP, { strafe: 0, advance: 1, sprint: false }, yaw, DEFAULT_SETTINGS, null);
          physics.step(STEP);
        }
        const { x, y, z } = player.position;
        const where = `${type.name}, ${door.side === 0 ? 'front' : 'back'} ${door.kind}`;
        expect(houses.houseAround(x, y + 1, z)?.number, where).toBe(0);
        expect(y, where).toBeCloseTo(INDOOR_FLOOR, 1);
      }
    });
  });

  it('opens a door for somebody walking up to it, and shuts it after they leave', () => {
    const placement = { x: 30, y: 2, z: -12, yaw: 0.7, type: 0 };
    const houses = new HousePlaces([placement]);
    const doors = new DoorLeaves(houses, new MeshBasicMaterial());
    const front = doorLeaves(0)[0];
    const middle = new Vector3(front.middleX, INDOOR_FLOOR, front.middleZ).applyMatrix4(houses.list[0].matrix);
    const outward = new Vector3(Math.sin(0.7), 0, Math.cos(0.7));
    const walker = middle.clone().addScaledVector(outward, OPEN_REACH + 2);
    for (let i = 0; i < 60; i += 1) doors.step(STEP, walker);
    expect(doors.anglesOf(0)[0]).toBe(0);
    walker.copy(middle).addScaledVector(outward, OPEN_REACH - 0.5);
    let changed = false;
    for (let i = 0; i < 60; i += 1) changed = doors.step(STEP, walker) || changed;
    expect(changed).toBe(true);
    expect(doors.open.has(0)).toBe(true);
    expect(doors.anglesOf(0)[0]).toBeCloseTo(WIDE_OPEN, 5);
    // The back door stays shut.
    expect(doors.anglesOf(0)[1]).toBe(0);
    for (let i = 0; i < 180; i += 1) doors.step(STEP, null);
    expect(doors.anglesOf(0)[0]).toBe(0);
    expect(doors.open.has(0)).toBe(false);
  });

  it('lets the player walk in through the front door, onto the floor, and out again', () => {
    const { physics, houses, rooms } = createStreet();
    const plan = planInterior(0);
    const door = plan.gaps.find((g) => g.side === 0 && g.kind === 'door');
    if (!door) throw new Error('no front door');
    const front = HOUSE_TYPES[0].depth / 2;
    const player = new PlayerController(physics, new Vector3(8 + door.x, 0.05, front + 3));
    const walk = (seconds: number, yaw: number): void => {
      const intent: MoveIntent = { strafe: 0, advance: 1, sprint: false };
      for (let i = 0; i < Math.round(seconds / STEP); i += 1) {
        rooms.update(player.position.x, player.position.z);
        player.step(STEP, intent, yaw, DEFAULT_SETTINGS, null);
        physics.step(STEP);
      }
    };
    walk(4, 0);
    const { x, y, z } = player.position;
    expect(houses.houseAround(x, y + 1, z)?.number, 'inside the house').toBe(0);
    expect(y).toBeCloseTo(INDOOR_FLOOR, 1);
    walk(5, Math.PI);
    expect(player.position.z).toBeGreaterThan(front + 0.5);
    expect(houses.houseAround(player.position.x, player.position.y + 1, player.position.z)).toBeNull();
  });
});
