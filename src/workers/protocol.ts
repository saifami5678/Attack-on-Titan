import type { Direction } from '../simulation/Celestial';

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
  terrainShadow: Uint8Array<ArrayBuffer>;
  illuminance: number;
  milliseconds: number;
}

export type WorldResponse =
  | { type: 'progress'; fraction: number; stage: string }
  | { type: 'world'; data: WorldData }
  | { type: 'environment'; data: EnvironmentData }
  | { type: 'error'; message: string };

export interface TextureRequest {
  /** Folder that holds the ground textures. */
  baseUrl: string;
  names: string[];
  size: number;
}

export interface GroundTextureData {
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
  | { type: 'textures'; data: GroundTextureData }
  | { type: 'error'; message: string };
