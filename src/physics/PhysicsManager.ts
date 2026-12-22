import RAPIER from '@dimforge/rapier3d-compat';
import { Matrix4, Quaternion, Vector3 } from 'three';
import { ROCK_STRIDE, ROCK_VARIANTS } from '../world/RockPlacement';
import { HEIGHTMAP_SIZE } from '../world/TerrainGenerator';
import { REGION_SIZE } from '../world/WorldCoordinates';
import type { BuiltThing, Solid } from '../world/structures/Solids';

export const GRAVITY = 9.81;

const UPRIGHT = { x: 0, y: 0, z: 0, w: 1 };
/** How far above and below a given height the ground under a foot is searched for. */
const FOOT_ABOVE = 0.7;
const FOOT_BELOW = 0.9;
/** Surfaces steeper than this are the edge of something, not ground that a foot rests flat on. */
const FLAT_ENOUGH = 0.72;

/*
 * Collision groups. Rapier stores who belongs to which group in the upper 16 bits and whom
 * they meet in the lower 16 bits. Shapes meant only for feet, such as the steps drawn on top
 * of a ramp, belong to FOOTING and meet only FOOTING. Feet search with membership of FOOTING
 * and so find everything; every other search leaves FOOTING out.
 */
const FOOTING = 0x0002;
const FEET_ONLY_SHAPE = (FOOTING << 16) | FOOTING;
/** Searches for feet: they find all ground, including steps. */
const FEET_SEARCH = (FOOTING << 16) | 0xffff;
/** Searches for bodies, cameras and everything else: shapes meant only for feet are not there. */
export const SOLID_SEARCH = (0x0001 << 16) | (0xffff & ~FOOTING);

let initialised: Promise<void> | null = null;

/** Loads the physics engine. Safe to call more than once. */
export function initialisePhysics(): Promise<void> {
  initialised ??= RAPIER.init();
  return initialised;
}

export interface RockColliderSource {
  rocks: Float32Array;
  matrixOf: (rocks: Float32Array, index: number, out: Matrix4) => Matrix4;
  pointsOf: (variant: number) => Float32Array;
}

/** What a solid object is, for anything that asks what it has touched. */
export type SolidThing = 'ground' | 'rock' | 'tree' | 'person' | BuiltThing;

export interface RayHit {
  point: Vector3;
  /** Direction that the surface faces. */
  normal: Vector3;
  distance: number;
  thing: SolidThing;
}

/** The invisible solid world: everything that can be stood on and bumped into. */
export class PhysicsManager {
  readonly world: RAPIER.World;
  private ground: RAPIER.Collider | null = null;
  /** What each collider stands for, by its handle. */
  private readonly things = new Map<number, SolidThing>();
  private rockCount = 0;
  private builtCount = 0;
  /** Solid objects were added or removed since the physics engine last sorted them. */
  private changed = true;
  /** Slightly slimmer than a person, for testing whether one fits somewhere. */
  private readonly personShape = new RAPIER.Capsule(0.5, 0.32);
  private readonly balls = new Map<number, RAPIER.Ball>();
  /** The block that fills each house's ground floor, by house number. */
  private readonly groundFloors = new Map<number, RAPIER.Collider>();

  /** Call `initialisePhysics` first. */
  constructor() {
    this.world = new RAPIER.World({ x: 0, y: -GRAVITY, z: 0 });
  }

  get solidRocks(): number {
    return this.rockCount;
  }

  /** Number of solid pieces that walls, houses and other structures consist of. */
  get solidBuildingParts(): number {
    return this.builtCount;
  }

  /** Adds one solid object that never moves. */
  addStatic(description: RAPIER.ColliderDesc, thing: SolidThing): RAPIER.Collider {
    const collider = this.world.createCollider(description);
    this.things.set(collider.handle, thing);
    this.changed = true;
    return collider;
  }

  /** Puts a solid object that has no body of its own somewhere else. */
  move(collider: RAPIER.Collider, to: { x: number; y: number; z: number }): void {
    collider.setTranslation(to);
    this.changed = true;
  }

  remove(collider: RAPIER.Collider): void {
    this.things.delete(collider.handle);
    this.world.removeCollider(collider, false);
    this.changed = true;
  }

  /** Makes a solid object solid, or lets everything pass through it as if it were not there. */
  setSolid(collider: RAPIER.Collider, solid: boolean): void {
    if (collider.isEnabled() === solid) return;
    collider.setEnabled(solid);
    this.changed = true;
  }

  /** The block that fills a house's ground floor while nobody is near (see HouseRooms). */
  groundFloorOf(house: number): RAPIER.Collider | undefined {
    return this.groundFloors.get(house);
  }

  /**
   * Makes walls, houses, the bridge, street furniture and furniture solid.
   * @param lasting false for shapes that come and go, which are not counted as building parts
   */
  addStructures(solids: readonly Solid[], lasting = true): RAPIER.Collider[] {
    const added: RAPIER.Collider[] = [];
    for (const { thing, corners, onlyForFeet, house } of solids) {
      const description = RAPIER.ColliderDesc.convexHull(corners);
      if (!description) throw new Error(`Could not build a solid shape for a ${thing}`);
      if (onlyForFeet) description.setCollisionGroups(FEET_ONLY_SHAPE);
      const collider = this.addStatic(description.setFriction(0.8), thing);
      if (house !== undefined) this.groundFloors.set(house, collider);
      added.push(collider);
      if (lasting) this.builtCount += 1;
    }
    return added;
  }

  addTerrain(heights: Float32Array): void {
    if (this.ground) throw new Error('This physics world already has terrain');
    const size = HEIGHTMAP_SIZE;
    // Rapier lists heights column by column, while our map is stored row by row.
    const columns = new Float32Array(size * size);
    for (let row = 0; row < size; row += 1) {
      for (let column = 0; column < size; column += 1) {
        columns[column * size + row] = heights[row * size + column];
      }
    }
    const description = RAPIER.ColliderDesc.heightfield(size - 1, size - 1, columns, {
      x: REGION_SIZE,
      y: 1,
      z: REGION_SIZE,
    }).setFriction(0.9);
    this.ground = this.addStatic(description, 'ground');
  }

  addRocks(source: RockColliderSource): void {
    const { rocks } = source;
    const shapes = Array.from({ length: ROCK_VARIANTS }, (_, i) => this.outlineOf(source.pointsOf(i)));
    const matrix = new Matrix4();
    const position = new Vector3();
    const rotation = new Quaternion();
    const scale = new Vector3();
    for (let i = 0; i < rocks.length / ROCK_STRIDE; i += 1) {
      const size = rocks[i * ROCK_STRIDE + 3];
      // Pebbles below shin height would only make walking bumpy.
      if (size < 0.3) continue;
      source.matrixOf(rocks, i, matrix).decompose(position, rotation, scale);
      const { corners, triangles } = shapes[rocks[i * ROCK_STRIDE + 7]];
      const description = RAPIER.ColliderDesc.convexMesh(corners.map((value) => value * size), triangles);
      if (!description) throw new Error(`Could not build a solid shape for rock ${i}`);
      description
        .setTranslation(position.x, position.y, position.z)
        .setRotation({ x: rotation.x, y: rotation.y, z: rotation.z, w: rotation.w })
        .setFriction(0.8);
      this.addStatic(description, 'rock');
      this.rockCount += 1;
    }
  }

  /**
   * The smallest bulging shape around some points. Finding it takes a while, so thousands of
   * boulders share the few shapes there are, each in its own size.
   */
  private outlineOf(points: Float32Array): { corners: Float32Array; triangles: Uint32Array } {
    const description = RAPIER.ColliderDesc.convexHull(points);
    if (!description) throw new Error('Could not build a solid shape for a boulder');
    const collider = this.world.createCollider(description);
    const corners = collider.vertices();
    const triangles = collider.indices();
    this.world.removeCollider(collider, false);
    if (!triangles) throw new Error('The physics engine did not return the sides of a boulder');
    return { corners, triangles };
  }

  /**
   * Must run once after adding solid objects, and then once per fixed step. Thousands of
   * motionless walls would cost time on every step, so nothing happens until they change.
   * Walkers move themselves; once there are loose objects that fall and roll, this has to
   * run every time.
   */
  step(seconds: number): void {
    if (!this.changed) return;
    this.changed = false;
    const world = this.world;
    world.timestep = seconds;
    // The same as world.step(), without World.mapNewSoftBodies afterwards: that looks at every
    // one of the thousands of colliders, twice, for pieces that soft bodies tear off. There are
    // no soft bodies here, and colliders made and removed through Rapier's own calls are known
    // to it already. With townspeople moving nearby, it took nearly half of the processor's
    // time at the market square.
    world.physicsPipeline.step(
      world.gravity,
      world.integrationParameters,
      world.islands,
      world.broadPhase,
      world.narrowPhase,
      world.bodies,
      world.colliders,
      world.softBodies,
      world.impulseJoints,
      world.multibodyJoints,
      world.ccdSolver,
    );
  }

  /** @param accepts leaves out the kinds of things for which it returns false */
  castRay(
    origin: Vector3,
    direction: Vector3,
    maxDistance: number,
    ignore?: RAPIER.Collider,
    accepts?: (thing: SolidThing) => boolean,
  ): RayHit | null {
    const ray = new RAPIER.Ray(origin, direction);
    const filter = accepts && ((collider: RAPIER.Collider) => accepts(this.things.get(collider.handle) ?? 'ground'));
    const hit = this.world.castRayAndGetNormal(ray, maxDistance, true, undefined, SOLID_SEARCH, ignore, undefined, filter);
    if (!hit) return null;
    return {
      point: origin.clone().addScaledVector(direction, hit.timeOfImpact),
      normal: new Vector3(hit.normal.x, hit.normal.y, hit.normal.z),
      distance: hit.timeOfImpact,
      thing: this.things.get(hit.collider.handle) ?? 'ground',
    };
  }

  /**
   * The ground at x, z, close to a given height.
   * @param forFeet true for where a foot rests, which includes steps that only feet stand on
   */
  groundBelow(
    x: number,
    z: number,
    near: number,
    ignore?: RAPIER.Collider,
    forFeet = false,
  ): { height: number; normal: Vector3 } | null {
    const ray = new RAPIER.Ray({ x, y: near + FOOT_ABOVE, z }, { x: 0, y: -1, z: 0 });
    const reach = FOOT_ABOVE + FOOT_BELOW;
    const groups = forFeet ? FEET_SEARCH : SOLID_SEARCH;
    const hit = this.world.castRayAndGetNormal(ray, reach, true, undefined, groups, ignore);
    // A ray that starts inside something solid says nothing about the ground.
    if (!hit || hit.timeOfImpact <= 0) return null;
    const { x: nx, y: ny, z: nz } = hit.normal;
    const normal = ny > FLAT_ENOUGH ? new Vector3(nx, ny, nz) : new Vector3(0, 1, 0);
    return { height: near + FOOT_ABOVE - hit.timeOfImpact, normal };
  }

  /** How far a ball can travel before it touches something solid, up to `reach`. */
  freeDistance(
    from: Vector3,
    direction: Vector3,
    reach: number,
    radius: number,
    ignore?: RAPIER.Collider,
  ): number {
    let ball = this.balls.get(radius);
    if (!ball) this.balls.set(radius, (ball = new RAPIER.Ball(radius)));
    const hit = this.world.castShape(
      from, UPRIGHT, direction, ball, 0, reach, true, undefined, SOLID_SEARCH, ignore,
    );
    // Stay a little away, or the next cast along the same wall would start by touching it.
    return hit ? Math.max(0, hit.time_of_impact - 0.02) : reach;
  }

  /** Whether a standing person fits at a spot without touching anything. */
  hasRoom(feet: Vector3, ignore?: RAPIER.Collider): boolean {
    // Raised a little, because the round bottom of the body touches sloping ground early.
    const middle = { x: feet.x, y: feet.y + 1.04, z: feet.z };
    return !this.world.intersectionWithShape(
      middle, UPRIGHT, this.personShape, undefined, SOLID_SEARCH, ignore,
    );
  }

  /** The closest place around a spot where a person fits, or the spot itself if there is none. */
  findRoom(feet: Vector3, ignore?: RAPIER.Collider): Vector3 {
    if (this.hasRoom(feet, ignore)) return feet;
    for (const radius of [0.5, 1, 1.6, 2.4, 3.4]) {
      for (let i = 0; i < 12; i += 1) {
        const angle = (i / 12) * Math.PI * 2;
        const x = feet.x + Math.cos(angle) * radius;
        const z = feet.z + Math.sin(angle) * radius;
        const ground = this.groundBelow(x, z, feet.y, ignore);
        if (!ground) continue;
        const candidate = new Vector3(x, ground.height + 0.04, z);
        if (this.hasRoom(candidate, ignore)) return candidate;
      }
    }
    return feet;
  }

  dispose(): void {
    this.world.free();
  }
}
