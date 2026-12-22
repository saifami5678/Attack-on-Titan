import { Matrix4, Quaternion, Vector3 } from 'three';
import {
  FOUNDATION_DEPTH,
  GROUND_FLOOR_HEIGHT,
  HOUSE_TYPES,
  INDOOR_CEILING,
  wallHeightOf,
} from '../landscape/HouseTypes';
import type { LandscapePlan } from '../landscape/Landscape';
import type { Placement } from '../landscape/TownPlan';
import { bridgeSolids } from './BridgeShape';
import { hallSolids } from './HallShape';
import { EAVES, roofShapeOf } from './HouseShapes';
import { placeProps } from './PropPlacement';
import { PROP_KINDS } from './PropShapes';
import { boxSolid, solidFrom, type Corner, type Solid } from './Solids';
import { planSections, type GroundAt } from './WallLayout';
import { sectionSolids, towerSolids } from './WallSolids';

const UP = new Vector3(0, 1, 0);

/** The exact placement of a building or prop, used for drawing and physics alike. */
export function placementMatrix({ x, y, z, yaw }: Placement): Matrix4 {
  return new Matrix4().compose(
    new Vector3(x, y, z),
    new Quaternion().setFromAxisAngle(UP, yaw),
    new Vector3(1, 1, 1),
  );
}

/**
 * A house as a few solid blocks. The ground floor is a block of its own, numbered `house`,
 * which gives way to rooms near the player (HouseRooms, interiorSolids).
 */
export function houseSolids(index: number, matrix: Matrix4, house: number): Solid[] {
  const type = HOUSE_TYPES[index];
  const roof = roofShapeOf(type);
  const half = type.width / 2;
  const back = -type.depth / 2;
  const front = type.depth / 2;
  const top = wallHeightOf(type);
  const thing = 'house';
  const solids: Solid[] = [];
  solids.push({ ...boxSolid(thing, matrix, [-half, -FOUNDATION_DEPTH, back], [half, INDOOR_CEILING, front]), house });
  if (type.overhang > 0) {
    solids.push(boxSolid(thing, matrix, [-half, INDOOR_CEILING, back], [half, GROUND_FLOOR_HEIGHT, front]));
    solids.push(boxSolid(thing, matrix, [-half, GROUND_FLOOR_HEIGHT, back], [half, top, front + type.overhang]));
  } else {
    solids.push(boxSolid(thing, matrix, [-half, INDOOR_CEILING, back], [half, top, front]));
  }
  const reach = roof.halfSpan + EAVES;
  // Never below the ceiling of a single storey, whose room reaches up to it.
  const low = Math.max(INDOOR_CEILING, top - EAVES * 0.5);
  const corners: Corner[] = [];
  for (const end of [-roof.halfLength - 0.3, roof.halfLength + 0.3]) {
    for (const [across, y] of [[-reach, low], [reach, low], [0, top + roof.height]]) {
      corners.push(type.gableFront ? [across, y, roof.forward + end] : [end, y, roof.forward + across]);
    }
  }
  solids.push(solidFrom(thing, matrix, corners));
  return solids;
}

/** Solid shapes of everything that people built, in world coordinates. */
export function collectSolids(plan: LandscapePlan, groundAt: GroundAt): Solid[] {
  const { townPlan } = plan;
  const { wall } = townPlan;
  const solids: Solid[] = [];
  [...townPlan.houses, ...plan.countryHouses].forEach((house, number) => {
    solids.push(...houseSolids(house.type, placementMatrix(house), number));
  });
  solids.push(...hallSolids(placementMatrix(townPlan.hall)));
  for (const section of planSections(wall, plan.town, groundAt)) solids.push(...sectionSolids(section));
  for (let corner = 0; corner < wall.corners.length; corner += 1) {
    solids.push(...towerSolids(wall, corner, groundAt));
  }
  solids.push(...bridgeSolids(plan.bridge));
  for (const prop of placeProps(plan, groundAt)) {
    solids.push(...PROP_KINDS[prop.kind].solids(placementMatrix(prop)));
  }
  return solids;
}
