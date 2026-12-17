import { readSite } from '../../world/GroundRules';
import { sampleHeight, sampleSlopeDegrees } from '../../world/TerrainGenerator';
import { sampleWaterLevel } from '../../world/WaterGeometry';
import { WorldSeed } from '../../world/WorldSeed';
import type { LandscapePlan } from '../../world/landscape/Landscape';
import { placeProps } from '../../world/structures/PropPlacement';
import { Obstacles } from './Obstacles';
import { planResidents, type Countryside, type Resident } from './Residents';
import { StreetMap } from './StreetMap';

/** What the townspeople need to know about a world. */
export interface TownGround {
  heights: Float32Array;
  waterLevels: Float32Array;
  siteMap: Uint8Array;
}

export interface TownLife {
  streets: StreetMap;
  obstacles: Obstacles;
  residents: Resident[];
}

/** Steeper than this, in degrees, nobody works a field. */
const FIELD_SLOPE = 11;

export function countrysideOf({ heights, waterLevels, siteMap }: TownGround): Countryside {
  const groundAt = (x: number, z: number): number => sampleHeight(heights, x, z) ?? 0;
  return {
    groundAt,
    isOpenLand: (x, z) => {
      const slope = sampleSlopeDegrees(heights, x, z);
      if (slope === null || slope > FIELD_SLOPE) return false;
      const water = sampleWaterLevel(waterLevels, x, z);
      if (water !== null && water > groundAt(x, z) - 0.3) return false;
      const site = readSite(siteMap, x, z);
      return site.canopy < 0.08 && site.road < -1.5 && site.dry > 1;
    },
  };
}

/** Plans who lives in the town and where they go. The same world always gives the same people. */
export function planTownLife(plan: LandscapePlan, ground: TownGround, seed: string): TownLife {
  const land = countrysideOf(ground);
  const props = placeProps(plan, land.groundAt);
  const obstacles = new Obstacles(plan, props);
  const streets = new StreetMap(plan, obstacles);
  const residents = planResidents(plan, props, streets, obstacles, land, new WorldSeed(seed));
  return { streets, obstacles, residents };
}
