/// <reference lib="webworker" />
import {
  Atmosphere,
  MOON_ILLUMINANCE,
  MOON_TINT,
  SUN_ILLUMINANCE,
  groundIlluminance,
  skyToAmbient,
} from '../rendering/Atmosphere';
import { buildCloudVolume } from '../world/CloudNoise';
import { buildNoiseTexture } from '../world/NoiseTexture';
import { placeRocks } from '../world/RockPlacement';
import { TerrainShape, generateTerrain, DEFAULT_GENERATION } from '../world/TerrainGenerator';
import { buildChunks, buildDistantLand, buildSurfaceMap } from '../world/TerrainGeometry';
import { computeTerrainShadow } from '../world/TerrainShadow';
import { buildWaterSurface } from '../world/WaterGeometry';
import { buildWaveTexture } from '../world/WaveTexture';
import { WorldSeed } from '../world/WorldSeed';
import { settleLand } from '../world/landscape/Landscape';
import type {
  EnvironmentData,
  EnvironmentRequest,
  WorldData,
  WorldRequest,
  WorldResponse,
} from './protocol';

/**
 * Runs on a separate processor thread so the picture never freezes while land is
 * being generated or the sky is being recalculated.
 */
declare const self: DedicatedWorkerGlobalScope;

let heights: Float32Array | null = null;
let obstacles: Float32Array | null = null;
let atmosphere: Atmosphere | null = null;

function reply(message: WorldResponse, transfer: Transferable[] = []): void {
  self.postMessage(message, transfer);
}

function generate(seed: string): void {
  const started = performance.now();
  const progress = (fraction: number, stage: string): void =>
    reply({ type: 'progress', fraction, stage });

  const fields = generateTerrain(seed, DEFAULT_GENERATION, (fraction, stage) =>
    progress(fraction * 0.55, stage),
  );
  const landscape = settleLand(seed, fields, (fraction, stage) =>
    progress(0.55 + fraction * 0.27, stage),
  );
  progress(0.83, 'Building the surface');
  const surfaceMap = buildSurfaceMap(fields);
  const chunks = buildChunks(fields.heights);
  progress(0.89, 'Placing boulders');
  const rocks = placeRocks(seed, fields, landscape);
  const water = buildWaterSurface(fields.heights, landscape.waterLevels, landscape.currents);
  progress(0.91, 'Raising distant mountains');
  const distant = buildDistantLand(new TerrainShape(new WorldSeed(seed)));
  progress(0.96, 'Preparing clouds and wind');
  const noise = buildNoiseTexture();
  const cloudVolume = buildCloudVolume();
  const waves = buildWaveTexture();

  // This worker keeps its own copy of the heights for mountain shadows.
  heights = fields.heights;
  obstacles = landscape.obstacles;
  const data: WorldData = {
    seed,
    heights: Float32Array.from(fields.heights),
    chunkPositions: chunks.positions,
    chunkBounds: chunks.bounds,
    surfaceMap,
    noise,
    cloudVolume,
    rocks,
    distantPositions: distant.positions,
    distantNormals: distant.normals,
    distantIndices: distant.indices,
    plan: landscape.plan,
    water,
    waves,
    waterLevels: landscape.waterLevels,
    siteMap: landscape.siteMap,
    tops: landscape.tops,
    obstacles: Float32Array.from(landscape.obstacles),
    trees: landscape.trees,
    lampLight: landscape.lampLight,
    generationMilliseconds: performance.now() - started,
  };
  reply({ type: 'world', data }, [
    data.heights.buffer,
    data.chunkPositions.buffer,
    data.chunkBounds.buffer,
    data.surfaceMap.buffer,
    data.noise.buffer,
    data.cloudVolume.buffer,
    data.rocks.buffer,
    data.distantPositions.buffer,
    data.distantNormals.buffer,
    ...data.distantIndices.map((list) => list.buffer),
    ...water.flatMap((piece) => [piece.positions.buffer, piece.currents.buffer, piece.indices.buffer]),
    data.waves.buffer,
    data.waterLevels.buffer,
    data.siteMap.buffer,
    data.tops.buffer,
    data.obstacles.buffer,
    data.trees.buffer,
    data.lampLight.levels.buffer,
  ]);
}

function smooth(edge0: number, edge1: number, value: number): number {
  const t = Math.min(1, Math.max(0, (value - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function updateEnvironment(request: EnvironmentRequest): void {
  if (!heights || !obstacles) throw new Error('The environment was requested before any land existed');
  const started = performance.now();
  atmosphere ??= new Atmosphere();
  const { sun, moon, moonLit } = request;

  const table = atmosphere.buildSkyTable(sun, moon, moonLit);
  const sunlight = atmosphere.sunlightAtGround(sun.y);
  const directIsMoon = sun.y < -0.022;
  let directLight: [number, number, number];
  if (directIsMoon) {
    const moonlight = atmosphere.sunlightAtGround(moon.y);
    // Moonlight takes over gradually once the sun is well below the horizon.
    const strength = MOON_ILLUMINANCE * moonLit * smooth(0.022, 0.16, -sun.y);
    directLight = [
      moonlight[0] * strength * MOON_TINT[0],
      moonlight[1] * strength * MOON_TINT[1],
      moonlight[2] * strength * MOON_TINT[2],
    ];
  } else {
    directLight = [
      sunlight[0] * SUN_ILLUMINANCE,
      sunlight[1] * SUN_ILLUMINANCE,
      sunlight[2] * SUN_ILLUMINANCE,
    ];
  }

  const light = directIsMoon ? moon : sun;
  const ambient = skyToAmbient(table, sun, directLight) as Float32Array<ArrayBuffer>;

  const data: EnvironmentData = {
    sky: table.data as Float32Array<ArrayBuffer>,
    ambient,
    directLight,
    directIsMoon,
    groundShadow: computeTerrainShadow(heights, light, obstacles),
    skylineShadow: computeTerrainShadow(heights, light),
    illuminance: groundIlluminance(ambient, directLight, light.y),
    milliseconds: performance.now() - started,
  };
  reply({ type: 'environment', data }, [
    data.sky.buffer,
    data.ambient.buffer,
    data.groundShadow.buffer,
    data.skylineShadow.buffer,
  ]);
}

self.onmessage = (event: MessageEvent<WorldRequest>): void => {
  try {
    if (event.data.type === 'generate') generate(event.data.seed);
    else if (event.data.type === 'restore') ({ heights, obstacles } = event.data);
    else updateEnvironment(event.data);
  } catch (error) {
    reply({ type: 'error', message: error instanceof Error ? error.message : String(error) });
  }
};
