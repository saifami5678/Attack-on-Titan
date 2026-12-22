import type { Matrix4 } from 'three';
import { BARN, HOUSE_TYPES, HOUSE_WALL, INDOOR_CEILING, INDOOR_FLOOR } from './landscape/HouseTypes';
import type { Placement } from './landscape/TownPlan';
import { doorLeaves } from './structures/HouseInteriors';
import { placementMatrix } from './structures/StructureSolids';

/** One house, numbered as everywhere else: the town's houses first, then the country houses. */
export interface PlacedHouse {
  number: number;
  type: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
  matrix: Matrix4;
  /** Half the diagonal of its ground plan. */
  radius: number;
}

/** Where a point lies in a house's own coordinates: the door faces +Z. */
export interface HousePoint {
  x: number;
  y: number;
  z: number;
}

/** The middle of a doorway at floor level, and the way out of it, in the world. */
export interface Doorway {
  x: number;
  y: number;
  z: number;
  outX: number;
  outZ: number;
}

const CELL = 64;

/** Finds houses by place, and whether a point is inside one. */
export class HousePlaces {
  readonly list: readonly PlacedHouse[];
  private readonly cells = new Map<string, PlacedHouse[]>();

  constructor(houses: readonly (Placement & { type: number })[]) {
    this.list = houses.map((house, number) => {
      const { width, depth } = HOUSE_TYPES[house.type];
      return {
        number,
        type: house.type,
        x: house.x,
        y: house.y,
        z: house.z,
        yaw: house.yaw,
        matrix: placementMatrix(house),
        radius: Math.hypot(width, depth) / 2,
      };
    });
    for (const house of this.list) {
      const reach = house.radius;
      for (let cx = Math.floor((house.x - reach) / CELL); cx <= Math.floor((house.x + reach) / CELL); cx += 1) {
        for (let cz = Math.floor((house.z - reach) / CELL); cz <= Math.floor((house.z + reach) / CELL); cz += 1) {
          const key = `${cx},${cz}`;
          const cell = this.cells.get(key);
          if (cell) cell.push(house);
          else this.cells.set(key, [house]);
        }
      }
    }
  }

  /** Calls `visit` once for every house whose ground plan may come within `reach` of x, z. */
  forEachNear(x: number, z: number, reach: number, visit: (house: PlacedHouse) => void): void {
    const seen = new Set<number>();
    for (let cx = Math.floor((x - reach) / CELL); cx <= Math.floor((x + reach) / CELL); cx += 1) {
      for (let cz = Math.floor((z - reach) / CELL); cz <= Math.floor((z + reach) / CELL); cz += 1) {
        for (const house of this.cells.get(`${cx},${cz}`) ?? []) {
          if (seen.has(house.number)) continue;
          seen.add(house.number);
          if (Math.hypot(house.x - x, house.z - z) <= reach + house.radius) visit(house);
        }
      }
    }
  }

  /** The houses nearest to a point, nearest first. */
  nearest(x: number, z: number, count: number, reach = 40): PlacedHouse[] {
    const found: { house: PlacedHouse; away: number }[] = [];
    this.forEachNear(x, z, reach, (house) => found.push({ house, away: Math.hypot(house.x - x, house.z - z) - house.radius }));
    found.sort((a, b) => a.away - b.away);
    return found.slice(0, count).map(({ house }) => house);
  }

  /** The doorways of a house's ground floor, front door first. */
  doorwaysOf(house: PlacedHouse): Doorway[] {
    const cos = Math.cos(house.yaw);
    const sin = Math.sin(house.yaw);
    const seen = new Set<string>();
    const doorways: Doorway[] = [];
    for (const leaf of doorLeaves(house.type)) {
      const key = `${leaf.middleX},${leaf.middleZ}`;
      if (seen.has(key)) continue;
      seen.add(key);
      doorways.push({
        x: house.x + cos * leaf.middleX + sin * leaf.middleZ,
        y: house.y + leaf.y,
        z: house.z - sin * leaf.middleX + cos * leaf.middleZ,
        outX: Math.sin(house.yaw + leaf.turn),
        outZ: Math.cos(house.yaw + leaf.turn),
      });
    }
    return doorways;
  }

  /** A point in the house's own coordinates. */
  toHouse(house: PlacedHouse, x: number, y: number, z: number): HousePoint {
    const cos = Math.cos(house.yaw);
    const sin = Math.sin(house.yaw);
    const dx = x - house.x;
    const dz = z - house.z;
    return { x: cos * dx - sin * dz, y: y - house.y, z: sin * dx + cos * dz };
  }

  /** The house whose ground floor a point is in, between its inner walls, floor and ceiling. */
  houseAround(x: number, y: number, z: number): PlacedHouse | null {
    let found: PlacedHouse | null = null;
    this.forEachNear(x, z, 0, (house) => {
      if (found) return;
      const { width, depth } = HOUSE_TYPES[house.type];
      const local = this.toHouse(house, x, y, z);
      const inside =
        Math.abs(local.x) < width / 2 - HOUSE_WALL + 0.05 &&
        Math.abs(local.z) < depth / 2 - HOUSE_WALL + 0.05 &&
        local.y > INDOOR_FLOOR - 0.6 &&
        local.y < INDOOR_CEILING + 0.05;
      if (inside) found = house;
    });
    return found;
  }

  /** What a foot sounds like indoors: stone flags in houses, boards in a barn; null outdoors. */
  floorAt(x: number, y: number, z: number): 'stone' | 'dirt' | null {
    const house = this.houseAround(x, y + 0.3, z);
    if (!house) return null;
    return house.type === BARN ? 'dirt' : 'stone';
  }
}
