/**
 * Which material covers the ground where. The numbers live here once and are used
 * by the ground shader, the grass shader and the observer's inspection tool, so
 * what you see and what the inspector reports cannot drift apart.
 */
export const GROUND_LAYERS = [
  'leafy_grass',
  'aerial_grass_rock',
  'rocky_trail',
  'marble_cliff_05',
  'snow_02',
  'cobblestone_floor_08',
  'stony_dirt_path',
  'leaves_forest_ground',
  'ganges_river_pebbles',
] as const;

/** Steepness is measured as 1 - (upward part of the surface normal): 0 = flat, 1 = vertical. */
export const GROUND_LIMITS = {
  rockStart: 0.155,
  rockFull: 0.29,
  screeStart: 0.085,
  screeFull: 0.17,
  snowStart: 830,
  snowFull: 990,
  snowSlopeStart: 0.24,
  snowSlopeFull: 0.42,
  /** Grass thins out between these heights. */
  alpineStart: 560,
  alpineFull: 820,
} as const;

export type GroundKind =
  | 'Meadow'
  | 'Mossy hillside'
  | 'Loose stones'
  | 'Bare rock'
  | 'Snow'
  | 'Cobbled street'
  | 'Dirt road'
  | 'Forest floor'
  | 'Under water';

function ramp(from: number, to: number, value: number): number {
  const t = Math.min(1, Math.max(0, (value - from) / (to - from)));
  return t * t * (3 - 2 * t);
}

/** What people and water did to a spot. Distances are metres inside an edge, negative outside. */
export interface SiteDetails {
  /** Metres above the water. */
  dry: number;
  road: number;
  paving: number;
  /** Tree cover, 0 to 1. */
  canopy: number;
}

/** The main ground material at a spot, ignoring the shader's small random variation. */
export function classifyGround(
  height: number,
  slopeDegrees: number,
  flow: number,
  site: SiteDetails,
): GroundKind {
  if (site.dry < 0) return 'Under water';
  if (site.paving > 0) return 'Cobbled street';
  if (site.road > -0.3) return 'Dirt road';
  const steepness = 1 - Math.cos((slopeDegrees * Math.PI) / 180);
  const g = GROUND_LIMITS;
  const snow =
    ramp(g.snowStart, g.snowFull, height) *
    (1 - ramp(g.snowSlopeStart, g.snowSlopeFull, steepness));
  if (snow > 0.5) return 'Snow';
  if (ramp(g.rockStart, g.rockFull, steepness) > 0.5) return 'Bare rock';
  const scree = Math.max(
    ramp(g.screeStart, g.screeFull, steepness),
    ramp(0.72, 0.92, flow),
  );
  if (scree > 0.5) return 'Loose stones';
  if (site.canopy > 0.5) return 'Forest floor';
  const alpine = ramp(g.alpineStart, g.alpineFull, height);
  return steepness > 0.04 || alpine > 0.4 ? 'Mossy hillside' : 'Meadow';
}
