/**
 * Where the world's water can be heard from: the calm river along its banks, rushing water
 * wherever a stream or the river runs steeply downhill, and small waves along the lake shore.
 * Worked out once for each world from the plan of the land.
 */
import type { LandscapePlan } from '../world/landscape/Landscape';
import type { RiverPoint } from '../world/landscape/Waterways';
import type { SoundPoint } from './SoundMath';

export interface WaterSoundMap {
  /** The calm river: lapping along the banks. */
  river: SoundPoint[];
  /** Rushing, babbling water: streams, and the steep stretches of the river. */
  rush: SoundPoint[];
  /** Small waves where the lake meets the land. */
  shore: SoundPoint[];
}

/** Directions in which the lake's shore is looked for, from its middle. */
const SHORE_RAYS = 180;
const SHORE_STEP = 3;

/** How steeply the water surface falls around point `i`, in metres per metre. */
function fallAt(line: readonly RiverPoint[], i: number): number {
  const before = line[Math.max(0, i - 2)];
  const after = line[Math.min(line.length - 1, i + 2)];
  const along = Math.hypot(after.x - before.x, after.z - before.z);
  return along > 0.1 ? Math.max(0, (before.level - after.level) / along) : 0;
}

function spacing(line: readonly RiverPoint[], i: number): number {
  const before = line[Math.max(0, i - 1)];
  const after = line[Math.min(line.length - 1, i + 1)];
  return Math.hypot(after.x - before.x, after.z - before.z) / (i > 0 && i < line.length - 1 ? 2 : 1);
}

export function planWaterSounds(
  plan: LandscapePlan,
  heightAt: (x: number, z: number) => number | null,
  waterLevelAt: (x: number, z: number) => number | null,
): WaterSoundMap {
  const river: SoundPoint[] = [];
  const rush: SoundPoint[] = [];

  plan.river.forEach((point, i, line) => {
    const length = spacing(line, i);
    river.push({ x: point.x, y: point.level, z: point.z, strength: 1, length, radius: point.halfWidth });
    // A river falling more than about 1 m in 100 m starts to rush over stones.
    const rapids = Math.min(3, Math.max(0, fallAt(line, i) - 0.008) * 120);
    if (rapids > 0.05) {
      rush.push({ x: point.x, y: point.level, z: point.z, strength: rapids, length, radius: point.halfWidth });
    }
  });

  for (const stream of plan.streams) {
    stream.forEach((point, i, line) => {
      // Streams always babble a little, and loudly where they run down a slope.
      const strength = 0.12 + Math.min(1.6, fallAt(line, i) * 12);
      rush.push({ x: point.x, y: point.level, z: point.z, strength, length: spacing(line, i), radius: 1 });
    });
  }

  return { river, rush, shore: findShore(plan, heightAt, waterLevelAt) };
}

/** Walks out from the middle of the lake in every direction until the land begins. */
function findShore(
  { lake }: LandscapePlan,
  heightAt: (x: number, z: number) => number | null,
  waterLevelAt: (x: number, z: number) => number | null,
): SoundPoint[] {
  const shore: SoundPoint[] = [];
  const reach = Math.max(lake.longRadius, lake.wideRadius) * 1.8 + 40;
  const isLake = (x: number, z: number): boolean => {
    const level = waterLevelAt(x, z);
    const ground = heightAt(x, z);
    return level !== null && ground !== null && Math.abs(level - lake.level) < 0.4 && ground < level;
  };
  for (let ray = 0; ray < SHORE_RAYS; ray += 1) {
    const angle = (ray / SHORE_RAYS) * Math.PI * 2;
    const dx = Math.cos(angle);
    const dz = Math.sin(angle);
    let last: number | null = null;
    for (let along = 0; along < reach; along += SHORE_STEP) {
      if (isLake(lake.x + dx * along, lake.z + dz * along)) last = along;
      else if (last !== null) break;
    }
    if (last === null) continue;
    const length = (last * Math.PI * 2) / SHORE_RAYS;
    shore.push({
      x: lake.x + dx * last,
      y: lake.level,
      z: lake.z + dz * last,
      strength: 1,
      length: Math.max(SHORE_STEP, length),
      radius: 0,
    });
  }
  return shore;
}
