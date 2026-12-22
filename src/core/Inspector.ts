import { Vector3 } from 'three';
import type { PhysicsManager, SolidThing } from '../physics/PhysicsManager';
import { regionAddressAt, type RegionAddress } from '../world/WorldCoordinates';
import type { WorldManager } from '../world/WorldManager';

/** How far the observer's inspection tool can reach. */
const RANGE = 6000;

/** What somebody is pointing at, in words ready to be shown. */
export interface InspectionReport {
  name: string;
  thing: SolidThing | 'water' | 'titan';
  x: number;
  z: number;
  /** Metres above sea level at the spot that was hit. */
  height: number;
  distance: number;
  slopeDegrees: number | null;
  address: RegionAddress;
  /** Facts that only apply to this kind of thing, such as the height of a tree. */
  details: [string, string][];
}

/** The shape of the land and its waters. */
export type Surroundings = Pick<WorldManager, 'heightAt' | 'waterLevelAt'>;

const NAMES: Readonly<Partial<Record<SolidThing, string>>> = {
  rock: 'Boulder',
  person: 'Townsperson',
  'town gate': 'Town gate',
  'great wall': 'Great wall',
  'wall tower': 'Wall tower',
  'wall staircase': 'Wall staircase',
  'town hall': 'Town hall',
  'stone bridge': 'Stone bridge',
  'street lamp': 'Street lamp',
  'market stall': 'Market stall',
  'street furniture': 'Street furniture',
  furniture: 'Furniture',
  house: 'House',
  well: 'Well',
};

/** Distance at which a ray first dips below a water surface, or null. */
export function findWater(world: Surroundings, origin: Vector3, direction: Vector3, reach: number): number | null {
  let previous = 0;
  let distance = 0;
  while (distance < reach) {
    // Fine steps nearby and coarse ones far away, where a metre no longer matters.
    distance = Math.min(reach, distance + 0.5 + distance * 0.006);
    const x = origin.x + direction.x * distance;
    const z = origin.z + direction.z * distance;
    const level = world.waterLevelAt(x, z);
    const ground = world.heightAt(x, z);
    if (level !== null && ground !== null && level > ground && origin.y + direction.y * distance < level) {
      return (previous + distance) / 2;
    }
    previous = distance;
  }
  return null;
}

/**
 * Finds the first thing along a line of sight. Solid objects come from the physics
 * engine; water is not solid, and far-away trees are kept out of physics to save
 * time, so both of those are looked up separately.
 */
export function inspectAlong(
  world: WorldManager,
  physics: PhysicsManager,
  origin: Vector3,
  direction: Vector3,
  ignore?: Parameters<PhysicsManager['castRay']>[3],
): InspectionReport | null {
  const hit = physics.castRay(origin, direction, RANGE, ignore);
  const reach = hit?.distance ?? RANGE;
  const tree = world.treeOnRay(origin, direction, reach);
  const water = findWater(world, origin, direction, tree?.distance ?? reach);
  // People near the player are solid; the others are found by their place in the town.
  const person = world.population?.firstOnRay(origin, direction, Math.min(reach + 0.4, water ?? Infinity, tree?.distance ?? Infinity));
  // Titans are never solid.
  const titan = world.titans?.firstOnRay(origin, direction, Math.min(reach + 0.4, water ?? Infinity, tree?.distance ?? Infinity, person?.distance ?? Infinity));
  if (!hit && !tree && water === null && !person && !titan) return null;

  const distance = titan?.distance ?? person?.distance ?? water ?? tree?.distance ?? reach;
  const point = origin.clone().addScaledVector(direction, distance);
  const ground = world.describeGround(point.x, point.z);
  const report: InspectionReport = {
    name: 'Land',
    thing: 'ground',
    x: point.x,
    z: point.z,
    height: point.y,
    distance,
    slopeDegrees: null,
    address: regionAddressAt(point.x, point.z),
    details: [],
  };
  if (titan) {
    report.name = 'Titan';
    report.thing = 'titan';
    report.details.push(['Height', `${titan.titan.height.toFixed(0)} m`], ['Doing', titan.description]);
  } else if (person) {
    report.name = person.role;
    report.thing = 'person';
    report.details.push(['Doing', person.activity]);
  } else if (water !== null) {
    report.name = world.nameOfWater(point.x, point.z);
    report.thing = 'water';
    if (ground) report.details.push(['Depth', `${ground.waterDepth.toFixed(1)} m`]);
  } else if (tree) {
    report.name = tree.name;
    report.thing = 'tree';
    report.details.push(['Tree height', `${tree.height.toFixed(0)} m`]);
  } else if (hit && hit.thing !== 'ground') {
    report.name = NAMES[hit.thing] ?? 'Object';
    report.thing = hit.thing;
    if (hit.thing === 'town gate') report.name = world.nearestGateName(point.x, point.z) ?? report.name;
    if (ground) report.details.push(['Above ground', `${Math.max(0, point.y - ground.height).toFixed(1)} m`]);
  } else {
    report.name = ground?.kind ?? 'Land';
    report.slopeDegrees = ground?.slopeDegrees ?? null;
  }
  return report;
}
