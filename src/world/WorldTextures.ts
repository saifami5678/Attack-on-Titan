import {
  DataTexture,
  FloatType,
  HalfFloatType,
  LinearFilter,
  LinearMipmapLinearFilter,
  NearestFilter,
  RGBAFormat,
  RedFormat,
  RepeatWrapping,
} from 'three';
import type { WorldUniforms } from '../rendering/WorldShading';
import type { WorldData } from '../workers/protocol';
import { NOISE_TEXTURE_SIZE } from './NoiseTexture';
import { HEIGHTMAP_SIZE } from './TerrainGenerator';
import { SHADOW_MAP_SIZE } from './TerrainShadow';
import { LAMP_MAP_REACH, LAMP_MAP_SIZE } from './landscape/LampLight';

/** The maps that tell every shader what the land looks like at any spot. */
export class WorldTextures {
  private readonly textures: DataTexture[];

  constructor(data: WorldData, uniforms: WorldUniforms) {
    const size = HEIGHTMAP_SIZE;
    const surface = new DataTexture(data.surfaceMap, size, size, RGBAFormat, HalfFloatType);
    this.smooth(surface);

    const heights = new DataTexture(data.heights, size, size, RedFormat, FloatType);
    heights.magFilter = NearestFilter;
    heights.minFilter = NearestFilter;

    const site = new DataTexture(data.siteMap, size, size, RGBAFormat);
    site.magFilter = LinearFilter;
    site.minFilter = LinearFilter;

    const tops = new DataTexture(data.tops, SHADOW_MAP_SIZE, SHADOW_MAP_SIZE, RedFormat);
    tops.magFilter = LinearFilter;
    tops.minFilter = LinearFilter;
    tops.unpackAlignment = 1;

    const { levels, centreX, centreZ } = data.lampLight;
    const lamps = new DataTexture(levels, LAMP_MAP_SIZE, LAMP_MAP_SIZE, RedFormat);
    lamps.magFilter = LinearFilter;
    lamps.minFilter = LinearFilter;
    uniforms.uLampArea.value.set(centreX, centreZ, LAMP_MAP_REACH);

    const noise = new DataTexture(data.noise, NOISE_TEXTURE_SIZE, NOISE_TEXTURE_SIZE, RGBAFormat);
    noise.wrapS = RepeatWrapping;
    noise.wrapT = RepeatWrapping;
    this.smooth(noise);

    this.textures = [surface, heights, site, tops, lamps, noise];
    for (const texture of this.textures) texture.needsUpdate = true;
    uniforms.uSurface.value = surface;
    uniforms.uHeights.value = heights;
    uniforms.uSite.value = site;
    uniforms.uTops.value = tops;
    uniforms.uLampMap.value = lamps;
    uniforms.uNoise.value = noise;
  }

  private smooth(texture: DataTexture): void {
    texture.magFilter = LinearFilter;
    texture.minFilter = LinearMipmapLinearFilter;
    texture.generateMipmaps = true;
  }

  dispose(): void {
    for (const texture of this.textures) texture.dispose();
  }
}
