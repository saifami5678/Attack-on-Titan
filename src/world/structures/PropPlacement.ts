import { SeededRandom } from '../WorldSeed';
import { HOUSE_TYPES } from '../landscape/HouseTypes';
import type { LandscapePlan } from '../landscape/Landscape';
import type { Placement } from '../landscape/TownPlan';
import { PROP } from './PropShapes';
import type { GroundAt } from './WallLayout';

export interface PlacedProp extends Placement {
  kind: number;
}

/** A spot given in a building's own coordinates, for example beside its door. */
function beside(house: Placement, x: number, z: number, turn: number, kind: number, groundAt: GroundAt): PlacedProp {
  const cos = Math.cos(house.yaw);
  const sin = Math.sin(house.yaw);
  const worldX = house.x + x * cos + z * sin;
  const worldZ = house.z - x * sin + z * cos;
  return { x: worldX, z: worldZ, y: groundAt(worldX, worldZ), yaw: house.yaw + turn, kind };
}

/**
 * Sets out lamps, the well, market stalls and everyday clutter. Everything follows from
 * the plan, so drawing and physics always agree on where things are.
 */
export function placeProps(plan: LandscapePlan, groundAt: GroundAt): PlacedProp[] {
  const { townPlan } = plan;
  const { plaza, hall } = townPlan;
  const props: PlacedProp[] = townPlan.lamps.map((lamp) => ({ ...lamp, kind: PROP.lamp }));
  props.push({ ...townPlan.well, kind: PROP.well });
  const random = new SeededRandom(Math.round(plaza.x * 13 + plaza.z * 7) + 5000);

  // Market stalls stand in a ring that leaves the streets and the hall's steps free.
  const stalls = 12;
  for (let i = 0; i < stalls; i += 1) {
    const angle = ((i + 0.5) / stalls) * Math.PI * 2;
    const x = plaza.x + Math.cos(angle) * 23.5;
    const z = plaza.z + Math.sin(angle) * 23.5;
    const blocksStreet = townPlan.streets.some(
      ({ points, closed }) =>
        !closed && points.some((point) => Math.hypot(point.x - x, point.z - z) < 5.5),
    );
    if (blocksStreet || Math.hypot(x - hall.x, z - hall.z) < 21) continue;
    // Goods face the middle of the square.
    const yaw = Math.atan2(plaza.x - x, plaza.z - z);
    props.push({ x, z, y: groundAt(x, z), yaw, kind: i % 2 === 0 ? PROP.stallA : PROP.stallB });
    if (random.next() < 0.6) {
      const side = random.next() < 0.5 ? -2.3 : 2.3;
      props.push(beside({ x, z, y: 0, yaw }, side, -0.4, random.next() * 3, random.next() < 0.5 ? PROP.crates : PROP.barrel, groundAt));
    }
  }

  const houses = [...townPlan.houses, ...plan.countryHouses];
  for (const house of houses) {
    const { width, depth } = HOUSE_TYPES[house.type];
    const roll = random.next();
    const spot = random.next();
    const turn = random.range(-0.15, 0.15);
    if (roll > 0.34) continue;
    // Beside the door, against the front wall, below the windows.
    const x = (spot < 0.5 ? -1 : 1) * (width / 2 - 1.1);
    const front = depth / 2;
    if (roll < 0.12) {
      props.push(beside(house, x, front + 0.4, turn * 8, PROP.barrel, groundAt));
      if (spot > 0.6) props.push(beside(house, x - Math.sign(x) * 0.72, front + 0.42, 1, PROP.barrel, groundAt));
    } else if (roll < 0.17) props.push(beside(house, x * 0.9, front + 0.45, turn, PROP.crates, groundAt));
    else if (roll < 0.27) props.push(beside(house, x * 0.85, front + 0.26, 0, PROP.bench, groundAt));
    else props.push(beside(house, x * 0.8, -depth / 2 - 0.4, Math.PI, PROP.woodpile, groundAt));
  }
  for (const house of plan.countryHouses) {
    if (random.next() < 0.35) {
      const { width, depth } = HOUSE_TYPES[house.type];
      props.push(beside(house, width / 2 + 1.6, depth * 0.2, random.range(-0.3, 0.3), PROP.cart, groundAt));
    }
  }
  return props;
}
