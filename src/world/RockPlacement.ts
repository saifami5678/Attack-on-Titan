import { HEIGHTMAP_SIZE, SAMPLE_SPACING, sampleHeight, sampleSlopeDegrees } from './TerrainGenerator';
import type { TerrainFields } from './TerrainGenerator';
import { REGION_SIZE } from './WorldCoordinates';
import type { Landscape } from './landscape/Landscape';
import { WorldSeed } from './WorldSeed';

export const ROCK_VARIANTS = 4;

/** Numbers stored per rock: x, y, z, size, yaw, tiltX, tiltZ, variant. */
export const ROCK_STRIDE = 8;

/** No rocks this close to the player's starting point. */
const CLEARING_RADIUS = 9;

/**
 * Decides where boulders lie. The same seed always gives the same boulders.
 * @param landscape if given, boulders keep off roads and out of buildings
 */
export function placeRocks(
  seedText: string,
  fields: TerrainFields,
  landscape?: Pick<Landscape, 'clearance' | 'siteMap'>,
): Float32Array<ArrayBuffer> {
  const random = new WorldSeed(seedText).stream('rocks');
  const { heights, flow } = fields;
  const placed: number[] = [];
  const reach = REGION_SIZE / 2 - 40;

  const isBlocked = (x: number, z: number, size: number): boolean => {
    if (!landscape) return false;
    const column = Math.round((x + REGION_SIZE / 2) / SAMPLE_SPACING);
    const row = Math.round((z + REGION_SIZE / 2) / SAMPLE_SPACING);
    const index = row * HEIGHTMAP_SIZE + column;
    if (landscape.clearance[index] > size + 1) return false;
    // Boulders may lie in shallow water, but never on a road, paving or a building.
    const [wet, road, paving] = landscape.siteMap.subarray(index * 4, index * 4 + 3);
    return !(wet > 80 && wet < 140 && road === 0 && paving === 0);
  };

  const tryPlace = (x: number, z: number, size: number): void => {
    if (isBlocked(x, z, size)) return;
    if (Math.hypot(x, z) < CLEARING_RADIUS + size) return;
    const ground = sampleHeight(heights, x, z);
    const slope = sampleSlopeDegrees(heights, x, z);
    if (ground === null || slope === null || slope > 42) return;
    placed.push(
      x,
      // Sunk into the soil, more so on slopes, so rocks never look placed on top.
      ground - size * (0.22 + slope * 0.006),
      z,
      size,
      random.next() * Math.PI * 2,
      random.range(-0.35, 0.35),
      random.range(-0.35, 0.35),
      random.integer(ROCK_VARIANTS),
    );
  };

  // Rocks gather at the foot of steep ground and along stream beds, as rockfall and
  // floods would leave them, with smaller stones scattered around each big one.
  for (let attempt = 0; attempt < 5200; attempt += 1) {
    // Squaring the random distance places more rocks near the centre, where you start.
    const angle = random.next() * Math.PI * 2;
    const distance = reach * Math.pow(random.next(), 0.8);
    const x = Math.cos(angle) * distance;
    const z = Math.sin(angle) * distance;
    const slope = sampleSlopeDegrees(heights, x, z) ?? 90;
    const column = Math.round((x + REGION_SIZE / 2) / SAMPLE_SPACING);
    const row = Math.round((z + REGION_SIZE / 2) / SAMPLE_SPACING);
    const water = flow[row * HEIGHTMAP_SIZE + column];
    const slopeChance = slope < 6 ? 0.03 : slope < 14 ? 0.14 : slope < 38 ? 0.42 : 0;
    if (random.next() > slopeChance + water * 0.25) continue;

    const t = random.next();
    const size = 0.35 + t * t * t * 3.4;
    tryPlace(x, z, size);
    const companions = size > 1 ? random.integer(5) : random.integer(2);
    for (let i = 0; i < companions; i += 1) {
      const around = random.next() * Math.PI * 2;
      const away = size * random.range(1.1, 3.2);
      tryPlace(
        x + Math.cos(around) * away,
        z + Math.sin(around) * away,
        size * random.range(0.15, 0.45),
      );
    }
  }
  return Float32Array.from(placed);
}
