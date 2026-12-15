import { sampleHeight, type TerrainFields } from '../TerrainGenerator';
import { WorldSeed } from '../WorldSeed';
import { buildForestCover, placeTrees } from './ForestPlacement';
import { placeHamlets, type CountryHouse } from './Hamlets';
import { PlanningGrid } from './PlanningGrid';
import { carveRoads, planRoads, type Bridge, type Road } from './Roads';
import { buildLampLight, type LampLight } from './LampLight';
import { buildClearance, buildObstacles, buildSiteMap, buildTops } from './SiteMaps';
import { planTown, type TownPlan } from './TownPlan';
import { chooseTownSite, levelTownGround, type TownSite } from './TownSite';
import { createStreams, fordStreams } from './Streams';
import { NO_WATER, createWaterways, type Lake, type RiverPoint } from './Waterways';

/** Everything about the settled land that is small enough to describe in a list. */
export interface LandscapePlan {
  town: TownSite;
  townPlan: TownPlan;
  countryHouses: CountryHouse[];
  roads: Road[];
  bridge: Bridge;
  lake: Lake;
  river: RiverPoint[];
  /** Small streams that run down the hills into the river or the lake. */
  streams: RiverPoint[][];
}

export interface Landscape {
  plan: LandscapePlan;
  waterLevels: Float32Array<ArrayBuffer>;
  currents: Float32Array<ArrayBuffer>;
  siteMap: Uint8Array<ArrayBuffer>;
  obstacles: Float32Array<ArrayBuffer>;
  tops: Uint8Array<ArrayBuffer>;
  trees: Float32Array<ArrayBuffer>;
  lampLight: LampLight;
  /** Metres from each height sample to the nearest road, building or water, up to 40. */
  clearance: Float32Array;
}

/**
 * Settles the land: finds room for a town, runs a river past it into a lake, connects
 * them with roads, then plants forests in between. The heights in `fields` are
 * reshaped in place, so this must run before the land is turned into triangles.
 */
export function settleLand(
  seedText: string,
  fields: TerrainFields,
  onProgress: (fraction: number, stage: string) => void = () => {},
): Landscape {
  const seed = new WorldSeed(seedText);
  const { heights, flow } = fields;

  onProgress(0, 'Choosing a place for the town');
  const grid = new PlanningGrid(heights);
  const town = chooseTownSite(grid);
  levelTownGround(heights, flow, town);
  grid.refresh(heights);

  onProgress(0.15, 'Letting the river find its way');
  const water = createWaterways(heights, flow, grid, town, seed);
  onProgress(0.4, 'Letting streams run down the hills');
  const streams = createStreams(heights, flow, grid, town, water, seed);

  onProgress(0.5, 'Laying roads');
  const network = planRoads(heights, grid, town, water);
  carveRoads(heights, network, water.river);
  fordStreams(heights, streams);
  const countryHouses = placeHamlets(heights, network, town, water, seed);

  onProgress(0.6, 'Building the town');
  const townPlan = planTown(heights, town, network.gates, seed);

  onProgress(0.8, 'Planting forests');
  const clearance = buildClearance(heights, town, water, network.roads, countryHouses, streams);
  const free = (index: number): number => clearance[index];
  const cover = buildForestCover(seed, heights, free);
  // A tree can stand between two height samples, below the water level of the nearer one
  // where a bank is steep, so its own spot is measured too.
  const room = (index: number, x: number, z: number): number => {
    const level = water.levels[index];
    if (level === NO_WATER) return clearance[index];
    return Math.min(clearance[index], ((sampleHeight(heights, x, z) ?? level) - level - 0.35) * 9);
  };
  const { trees } = placeTrees(seed, heights, cover, room, townPlan.yardTrees);

  onProgress(0.93, 'Planting forests');
  const siteMap = buildSiteMap(heights, water, town, townPlan, network.roads, cover);
  const obstacles = buildObstacles(townPlan, countryHouses);
  onProgress(1, 'Planting forests');
  return {
    plan: {
      town,
      townPlan,
      countryHouses,
      roads: network.roads,
      bridge: network.bridge,
      lake: water.lake,
      river: water.river,
      streams,
    },
    waterLevels: water.levels,
    currents: water.currents,
    siteMap,
    obstacles,
    tops: buildTops(heights, obstacles, cover),
    trees,
    lampLight: buildLampLight(townPlan),
    clearance,
  };
}
