import type { FigureBody } from '../people/CrowdPoses';
import type { Direction } from '../simulation/Celestial';
import type { WaterPiece } from '../world/WaterGeometry';
import type { LampLight } from '../world/landscape/LampLight';
import type { LandscapePlan } from '../world/landscape/Landscape';

/** The messages exchanged between the app and its background workers. */

export interface GenerateRequest {
  type: 'generate';
  seed: string;
}

export interface EnvironmentRequest {
  type: 'environment';
  sun: Direction;
  moon: Direction;
  /** 0 to 1 */
  moonLit: number;
}

/** Gives the worker the land of a world that was kept from an earlier visit. */
export interface RestoreRequest {
  type: 'restore';
  heights: Float32Array<ArrayBuffer>;
  obstacles: Float32Array<ArrayBuffer>;
}

export type WorldRequest = GenerateRequest | RestoreRequest | EnvironmentRequest;

export interface WorldData {
  seed: string;
  heights: Float32Array<ArrayBuffer>;
  chunkPositions: Float32Array<ArrayBuffer>;
  chunkBounds: Float32Array<ArrayBuffer>;
  surfaceMap: Uint16Array<ArrayBuffer>;
  noise: Uint8Array<ArrayBuffer>;
  /** See CloudNoise.ts. */
  cloudVolume: Uint8Array<ArrayBuffer>;
  rocks: Float32Array<ArrayBuffer>;
  distantPositions: Float32Array<ArrayBuffer>;
  distantNormals: Float32Array<ArrayBuffer>;
  distantIndices: Uint32Array<ArrayBuffer>[];
  /** Where the town, roads and waterways are. */
  plan: LandscapePlan;
  water: WaterPiece[];
  /** See WaveTexture.ts. */
  waves: Uint8Array<ArrayBuffer>;
  /** Height of the water surface per height sample; see Waterways.ts. */
  waterLevels: Float32Array<ArrayBuffer>;
  /** What people and water did to the ground; see SiteMaps.ts. */
  siteMap: Uint8Array<ArrayBuffer>;
  /** Heights of walls, houses and treetops above the ground; see SiteMaps.ts. */
  tops: Uint8Array<ArrayBuffer>;
  /** Heights that throw shadows: land, walls and houses; see SiteMaps.ts. */
  obstacles: Float32Array<ArrayBuffer>;
  /** TREE_STRIDE numbers per tree; see ForestPlacement.ts. */
  trees: Float32Array<ArrayBuffer>;
  /** How brightly street lamps light each spot of the town; see LampLight.ts. */
  lampLight: LampLight;
  generationMilliseconds: number;
}

export interface EnvironmentData {
  /** RGBA floats; see Atmosphere.buildSkyTable for the layout. */
  sky: Float32Array<ArrayBuffer>;
  /** Nine RGB values describing soft light from all directions. */
  ambient: Float32Array<ArrayBuffer>;
  /** Colour and strength of the main light (sun by day, moon by night). */
  directLight: [number, number, number];
  directIsMoon: boolean;
  /** Light reaching the ground, where walls and houses also throw shadows. */
  groundShadow: Uint8Array<ArrayBuffer>;
  /** Light reaching things high above the ground, shaded by mountains only. */
  skylineShadow: Uint8Array<ArrayBuffer>;
  illuminance: number;
  /**
   * Sunlight and moonlight where the clouds are, about 3 km up. The sun sets later there,
   * so clouds still glow red after it has set on the ground.
   */
  cloudSunlight: [number, number, number];
  cloudMoonlight: [number, number, number];
  milliseconds: number;
}

export type WorldResponse =
  | { type: 'progress'; fraction: number; stage: string }
  | { type: 'world'; data: WorldData }
  | { type: 'environment'; data: EnvironmentData }
  | { type: 'error'; message: string };

/** Asks for packed pictures (see Bc7.ts) to be unpacked: several of the same size, one after another. */
export interface UnpackRequest {
  bytes: Uint8Array<ArrayBuffer>;
  /** Pixels per side. */
  size: number;
  layers: number;
}

export type UnpackResponse =
  | { type: 'unpacked'; pixels: Uint8Array<ArrayBuffer> }
  | { type: 'error'; message: string };

/** Asks for the movements of townspeople or Titans to be calculated (see CrowdPoses.ts). */
export interface PosesRequest {
  figures: FigureBody[];
}

export type PosesResponse =
  | { type: 'baked'; rows: Float32Array<ArrayBuffer>; strides: number[]; runStrides: number[] }
  | { type: 'error'; message: string };
