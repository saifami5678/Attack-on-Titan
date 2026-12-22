/**
 * The kinds of building in the world. The town planner uses their sizes to fit them
 * along streets, the shape builder draws them, and physics makes them solid, so all
 * three always agree.
 *
 * In its own coordinates a building faces +Z, its width runs along X, and Y = 0 is
 * the ground in front of the door.
 */
export interface HouseType {
  name: string;
  /** Metres along the street. */
  width: number;
  depth: number;
  /** Storeys below the roof, including the stone ground floor. */
  floors: number;
  /** True if the triangular end of the roof faces the street. */
  gableFront: boolean;
  /** Metres by which the upper floors reach out over the street. */
  overhang: number;
  /** Roof height divided by half its span. */
  roofSlope: number;
  dormers: number;
  /** How much of the upper walls shows a timber frame: 0 none, 1 plain, 2 with braces. */
  timber: 0 | 1 | 2;
}

export const GROUND_FLOOR_HEIGHT = 3.1;
export const UPPER_FLOOR_HEIGHT = 2.75;
/** The walls continue this far below the door, so buildings never float on uneven ground. */
export const FOUNDATION_DEPTH = 2.2;
/**
 * The floor inside, above the ground in front of the door. The ground inside a house rises
 * at most 0.19 m above that (measured over every house of the default world), so it never
 * shows through.
 */
export const INDOOR_FLOOR = 0.22;
/** Underside of the boards between the ground floor and the one above. */
export const INDOOR_CEILING = 2.9;
/** Thickness of the outer walls of the ground floor. */
export const HOUSE_WALL = 0.36;

export const HOUSE_TYPES: readonly HouseType[] = [
  { name: 'Narrow town house', width: 6.6, depth: 10.5, floors: 3, gableFront: true, overhang: 0.35, roofSlope: 1.35, dormers: 0, timber: 2 },
  { name: 'Corner town house', width: 8.2, depth: 10, floors: 3, gableFront: true, overhang: 0.45, roofSlope: 1.2, dormers: 0, timber: 1 },
  { name: 'Broad town house', width: 11, depth: 9.4, floors: 3, gableFront: false, overhang: 0.3, roofSlope: 1.15, dormers: 2, timber: 2 },
  { name: 'Merchant house', width: 12.6, depth: 10.6, floors: 3, gableFront: false, overhang: 0, roofSlope: 1.1, dormers: 3, timber: 0 },
  { name: 'Craft house', width: 9.2, depth: 9, floors: 2, gableFront: false, overhang: 0.4, roofSlope: 1.25, dormers: 1, timber: 2 },
  { name: 'Small house', width: 7.4, depth: 8.2, floors: 2, gableFront: true, overhang: 0, roofSlope: 1.3, dormers: 0, timber: 1 },
  { name: 'Cottage', width: 10, depth: 7.4, floors: 1, gableFront: false, overhang: 0, roofSlope: 1.3, dormers: 1, timber: 0 },
  { name: 'Farmhouse', width: 14, depth: 9, floors: 2, gableFront: false, overhang: 0, roofSlope: 1.2, dormers: 2, timber: 1 },
  { name: 'Barn', width: 15, depth: 10, floors: 1, gableFront: false, overhang: 0, roofSlope: 1.35, dormers: 0, timber: 2 },
  { name: 'Tall town house', width: 7, depth: 11, floors: 4, gableFront: true, overhang: 0.4, roofSlope: 1.45, dormers: 0, timber: 2 },
  { name: 'Guild house', width: 10.4, depth: 12, floors: 5, gableFront: true, overhang: 0, roofSlope: 1.35, dormers: 0, timber: 0 },
  { name: 'Row house', width: 12.4, depth: 10.2, floors: 4, gableFront: false, overhang: 0.35, roofSlope: 1.1, dormers: 3, timber: 1 },
] as const;

/**
 * Which types suit which part of the town. Repeated entries are more common. Land is dear
 * near the market, so houses there rise four and five storeys; towards the wall they are
 * lower.
 */
export const TOWN_CENTRE_TYPES = [10, 10, 9, 9, 9, 11, 11, 3, 0] as const;
export const TOWN_MIDDLE_TYPES = [9, 9, 11, 0, 0, 1, 2, 2, 3] as const;
export const TOWN_EDGE_TYPES = [0, 0, 1, 2, 9, 4, 5] as const;
export const COUNTRY_TYPES = [6, 6, 7, 8] as const;

/** Number of the barn, which has a gateway instead of a door. */
export const BARN = 8;

/** How the front of a house is divided into equal bays, and which of them holds the door. */
export function frontBays(index: number): { bays: number; doorBay: number; doorX: number } {
  const { width } = HOUSE_TYPES[index];
  const bays = Math.max(1, Math.round(width / (index === BARN ? 5 : 2.35)));
  const doorBay = Math.floor(bays / 2);
  return { bays, doorBay, doorX: ((doorBay + 0.5) / bays - 0.5) * width };
}

export function wallHeightOf(type: HouseType): number {
  return GROUND_FLOOR_HEIGHT + (type.floors - 1) * UPPER_FLOOR_HEIGHT;
}

/** Height of the roof above the top of the walls. */
export function roofHeightOf(type: HouseType): number {
  const span = type.gableFront ? type.width : type.depth;
  return (span / 2) * type.roofSlope;
}

/** Numbers stored per building: x, y, z, yaw, type, variety (0 to 1). */
export const BUILDING_STRIDE = 6;

/** The town hall with its bell tower is a single special building. */
export const HALL = {
  width: 25,
  depth: 14,
  wallHeight: 9.5,
  roofHeight: 8.5,
  towerSize: 7.4,
  towerHeight: 30,
  spireHeight: 12,
} as const;
