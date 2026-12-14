import RAPIER from '@dimforge/rapier3d-compat';
import { Matrix4, Quaternion, Vector3 } from 'three';
import { ROCK_STRIDE, ROCK_VARIANTS } from '../world/RockPlacement';
import { HEIGHTMAP_SIZE } from '../world/TerrainGenerator';
import { REGION_SIZE } from '../world/WorldCoordinates';

export const GRAVITY = 9.81;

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

export interface RayHit {
  point: Vector3;
  distance: number;
  /** True if the ray met the ground, false if it met a rock. */
  isGround: boolean;
}

/** The invisible solid world: ground and rocks that things can stand on and bump into. */
export class PhysicsManager {
  readonly world: RAPIER.World;
  private ground: RAPIER.Collider | null = null;
  private rockCount = 0;

  /** Call `initialisePhysics` first. */
  constructor() {
    this.world = new RAPIER.World({ x: 0, y: -GRAVITY, z: 0 });
  }

  get solidRocks(): number {
    return this.rockCount;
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
    this.ground = this.world.createCollider(description);
  }

  addRocks(source: RockColliderSource): void {
    const { rocks } = source;
    const shapes = Array.from({ length: ROCK_VARIANTS }, (_, i) => source.pointsOf(i));
    const matrix = new Matrix4();
    const position = new Vector3();
    const rotation = new Quaternion();
    const scale = new Vector3();
    for (let i = 0; i < rocks.length / ROCK_STRIDE; i += 1) {
      const size = rocks[i * ROCK_STRIDE + 3];
      // Pebbles below shin height would only make walking bumpy.
      if (size < 0.3) continue;
      source.matrixOf(rocks, i, matrix).decompose(position, rotation, scale);
      const points = shapes[rocks[i * ROCK_STRIDE + 7]].map((value) => value * size);
      const description = RAPIER.ColliderDesc.convexHull(points);
      if (!description) throw new Error(`Could not build a solid shape for rock ${i}`);
      description
        .setTranslation(position.x, position.y, position.z)
        .setRotation({ x: rotation.x, y: rotation.y, z: rotation.z, w: rotation.w })
        .setFriction(0.8);
      this.world.createCollider(description);
      this.rockCount += 1;
    }
  }

  /** Must run once after adding solid objects, and then once per fixed step. */
  step(seconds: number): void {
    this.world.timestep = seconds;
    this.world.step();
  }

  castRay(
    origin: Vector3,
    direction: Vector3,
    maxDistance: number,
    ignore?: RAPIER.Collider,
  ): RayHit | null {
    const ray = new RAPIER.Ray(origin, direction);
    const hit = this.world.castRay(ray, maxDistance, true, undefined, undefined, ignore);
    if (!hit) return null;
    return {
      point: origin.clone().addScaledVector(direction, hit.timeOfImpact),
      distance: hit.timeOfImpact,
      isGround: hit.collider.handle === this.ground?.handle,
    };
  }

  dispose(): void {
    this.world.free();
  }
}
