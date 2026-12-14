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

export type WorldRequest = GenerateRequest | EnvironmentRequest;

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
  milliseconds: number;
}

export type WorldResponse =
  | { type: 'progress'; fraction: number; stage: string }
  | { type: 'world'; data: WorldData }
  | { type: 'environment'; data: EnvironmentData }
  | { type: 'error'; message: string };

export interface TextureRequest {
  /** Folder that holds the textures. */
  baseUrl: string;
  names: string[];
  size: number;
}

/** A set of photographed materials packed into two layered images. */
export interface MaterialTextureData {
  size: number;
  layers: number;
  /** Red, green, blue = colour; alpha = height. */
  colour: Uint8Array<ArrayBuffer>;
  /** Red, green = bump direction; blue = roughness; alpha = crevice shading. */
  detail: Uint8Array<ArrayBuffer>;
  /** Average linear colour of each layer, three numbers per layer. */
  averages: number[];
}

export type TextureResponse =
  | { type: 'textures'; data: MaterialTextureData }
  | { type: 'error'; message: string };
