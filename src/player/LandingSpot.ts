import { Vector3 } from 'three';
import { findWater, type Surroundings } from '../core/Inspector';
import { SWIMMING_DEPTH } from '../people/Swimming';
import type { PhysicsManager } from '../physics/PhysicsManager';
import { REGION_SIZE } from '../world/WorldCoordinates';

const DOWN = new Vector3(0, -1, 0);
/** As far as one can point. Beyond this, the spot directly below is used. */
const REACH = 4000;
/** Surfaces steeper than this are walls: nobody can stand on them. */
const STANDABLE = 0.62;
/** Distance to keep from a wall that was pointed at. */
const FROM_WALL = 0.75;
const LIMIT = REGION_SIZE / 2 - 20;

const inside = (value: number): number => Math.min(LIMIT, Math.max(-LIMIT, value));

/**
 * Turns a line of sight into a place for somebody's feet: on the ground, on a roof, at the
 * foot of a wall or floating in water. Returns null only where there is no land at all.
 */
export function findLandingSpot(
  world: Surroundings,
  physics: PhysicsManager,
  eye: Vector3,
  direction: Vector3,
  ignore?: Parameters<PhysicsManager['castRay']>[3],
): Vector3 | null {
  const hit = physics.castRay(eye, direction, REACH, ignore);
  const water = findWater(world, eye, direction, hit?.distance ?? REACH);
  if (water !== null) {
    const spot = eye.clone().addScaledVector(direction, water);
    return settle(world, physics, spot.x, spot.y + 1, spot.z, ignore);
  }
  if (!hit) return settle(world, physics, eye.x, eye.y, eye.z, ignore);
  const { point, normal } = hit;
  if (normal.y >= STANDABLE) return settle(world, physics, point.x, point.y + 0.5, point.z, ignore);
  const steepness = Math.hypot(normal.x, normal.z) || 1;
  const x = point.x + (normal.x / steepness) * FROM_WALL;
  const z = point.z + (normal.z / steepness) * FROM_WALL;
  return settle(world, physics, x, point.y + 0.3, z, ignore);
}

/** Drops straight down from a point until something carries the feet. */
function settle(
  world: Surroundings,
  physics: PhysicsManager,
  aboutX: number,
  from: number,
  aboutZ: number,
  ignore?: Parameters<PhysicsManager['castRay']>[3],
): Vector3 | null {
  const x = inside(aboutX);
  const z = inside(aboutZ);
  const land = world.heightAt(x, z);
  if (land === null) return null;
  const start = new Vector3(x, Math.max(from, land + 0.5), z);
  const hit = physics.castRay(start, DOWN, 5000, ignore);
  const ground = Math.max(land, hit?.point.y ?? land);
  const level = world.waterLevelAt(x, z);
  const floating = level === null ? ground : level - SWIMMING_DEPTH;
  return new Vector3(x, Math.max(ground, floating) + 0.04, z);
}

export type { Surroundings };
