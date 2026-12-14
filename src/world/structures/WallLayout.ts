import { Matrix4, Vector3 } from 'three';
import { WALL, type TownWall, type WallCorner } from '../landscape/TownPlan';

/** Height of the ground at a spot. */
export type GroundAt = (x: number, z: number) => number;

/** Distance from a tower's middle to where the straight wall begins. */
export const TOWER_JOINT = 5.4;
/** The outer parapet stands on small stone brackets, this far proud of the wall. */
export const PARAPET_REACH = 0.55;
export const PARAPET_THICKNESS = 0.6;
/** Solid part of the outer parapet, and the top of its raised teeth. */
export const PARAPET_LOW = 1.05;
export const PARAPET_HIGH = 2.05;
export const TOOTH_PITCH = 2.4;
export const TOOTH_WIDTH = 1.5;
/** The wall continues this far below ground. */
export const WALL_ROOTS = 4;

export const GATEHOUSE = {
  halfWidth: 8.5,
  halfDepth: 6.8,
  /** Height where the arch begins to curve. */
  springing: WALL.gateHeight - WALL.gateWidth / 2,
} as const;

/** Distance from the middle of the wall to the outer face of the stairs' side wall. */
export const STAIR_OUTER = 7.6;
export const STAIR_RAIL = 0.36;
export const STAIR_RAIL_HEIGHT = 0.95;
const STEP_HEIGHT = 0.185;
const LANDING_LENGTH = 3.2;

export interface StairLayout {
  /** The landing lies between these, level with the walkway; the steps go down from `to`. */
  landingFrom: number;
  landingTo: number;
  landingTop: number;
  /** Where the lowest step meets the street, and how high that is. */
  footX: number;
  footY: number;
  steps: number;
}

/**
 * One straight piece of the great wall between two towers, in its own coordinates:
 * X along the wall, Y = height above sea level, +Z away from the town.
 */
export interface WallSection {
  index: number;
  length: number;
  /** Half the length of the straight part between the towers. */
  half: number;
  matrix: Matrix4;
  /** Lowest ground along the section. */
  lowestGround: number;
  topAt: (x: number) => number;
  groundAt: (x: number, z: number) => number;
  gateName: string | null;
  stairs: StairLayout | null;
}

/** Half the thickness of the wall at some depth below the walkway. */
export function halfThickness(belowTop: number): number {
  const spread = (WALL.footThickness - WALL.thickness) / 2;
  return WALL.thickness / 2 + (spread * belowTop) / WALL.height;
}

function planStairs(half: number, topAt: (x: number) => number, groundAt: GroundAt): StairLayout {
  const landingFrom = half - 2.4;
  const landingTo = landingFrom - LANDING_LENGTH;
  const landingTop = topAt((landingFrom + landingTo) / 2);
  // The street is not level, so find where the steps reach it by trying twice.
  let footX = landingTo - WALL.height * WALL.stairRun;
  let footY = 0;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    footY = groundAt(footX, -(STAIR_OUTER + WALL.footThickness / 2) / 2);
    footX = landingTo - (landingTop - footY) * WALL.stairRun;
  }
  return { landingFrom, landingTo, landingTop, footX, footY, steps: Math.round((landingTop - footY) / STEP_HEIGHT) };
}

export function planSections(wall: TownWall, centre: { x: number; z: number }, groundAt: GroundAt): WallSection[] {
  const { corners, gates, stairSections } = wall;
  return corners.map((a, index) => {
    const b = corners[(index + 1) % corners.length];
    const length = Math.hypot(b.x - a.x, b.z - a.z);
    const middle = new Vector3((a.x + b.x) / 2, 0, (a.z + b.z) / 2);
    const outward = new Vector3(-(b.z - a.z) / length, 0, (b.x - a.x) / length);
    if (outward.x * (middle.x - centre.x) + outward.z * (middle.z - centre.z) < 0) outward.negate();
    const up = new Vector3(0, 1, 0);
    const along = up.clone().cross(outward);
    const matrix = new Matrix4().makeBasis(along, up, outward).setPosition(middle);
    const half = length / 2 - TOWER_JOINT;
    // Which corner lies towards +X depends on the direction around the town.
    const aIsAhead = along.x * (a.x - middle.x) + along.z * (a.z - middle.z) > 0;
    const [ahead, behind] = aIsAhead ? [a, b] : [b, a];
    const topAt = (x: number): number => {
      const t = Math.min(1, Math.max(0, (x + half) / (half * 2)));
      return behind.top + (ahead.top - behind.top) * t;
    };
    const localGround = (x: number, z: number): number => {
      const point = new Vector3(x, 0, z).applyMatrix4(matrix);
      return groundAt(point.x, point.z);
    };
    let lowestGround = Infinity;
    for (let i = 0; i <= 12; i += 1) {
      for (const z of [-5, 5]) lowestGround = Math.min(lowestGround, localGround((i / 6 - 1) * half, z));
    }
    return {
      index,
      length,
      half,
      matrix,
      lowestGround,
      topAt,
      groundAt: localGround,
      gateName: gates.find(({ section }) => section === index)?.name ?? null,
      stairs: stairSections.includes(index) ? planStairs(half, topAt, localGround) : null,
    };
  });
}

/** Angles around a tower, measured like `ShapeBuilder.turned`, at which the walkway enters it. */
export function walkwayAngles(wall: TownWall, corner: number): [number, number] {
  const { corners } = wall;
  const here: WallCorner = corners[corner];
  const towards = (other: WallCorner): number => Math.atan2(other.x - here.x, other.z - here.z);
  return [
    towards(corners[(corner + corners.length - 1) % corners.length]),
    towards(corners[(corner + 1) % corners.length]),
  ];
}

/** Height of the gate's arch at a distance from the middle of the opening, above the ground. */
export function archHeight(x: number): number {
  const radius = WALL.gateWidth / 2;
  return GATEHOUSE.springing + Math.sqrt(Math.max(0, radius * radius - x * x));
}
