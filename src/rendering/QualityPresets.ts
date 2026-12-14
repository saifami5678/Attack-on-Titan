import type { QualityLevel } from '../core/Configuration';

/** Everything that differs between the three graphics settings, in one place. */
export interface QualityPreset {
  label: string;
  description: string;
  /** Fraction of the screen's real resolution that is drawn. */
  renderScale: number;
  /** Edge smoothing samples per pixel; 0 turns it off. */
  multisampling: number;
  /** Pixels per side of the close-range shadow map. */
  shadowMapSize: number;
  /** Metres around the viewer covered by close-range shadows. */
  shadowRange: number;
  grassCastsShadows: boolean;
  grassRadius: number;
  /** Blades per square metre close to the viewer. */
  grassDensity: number;
  /** Pixels per side of the picture that the clouds are painted on. */
  cloudResolution: number;
  /** Larger keeps detailed land further away. */
  terrainDetail: number;
  rockDistance: number;
  /** Sharpness of ground textures seen at a shallow angle. */
  anisotropy: number;
  groundTextureSize: number;
  /** Blend two texture sizes for a less repetitive ground. */
  richGround: boolean;
  bloom: boolean;
  contactShading: boolean;
}

export const QUALITY_PRESETS: Readonly<Record<QualityLevel, QualityPreset>> = {
  performance: {
    label: 'Performance',
    description: 'For tablets and laptops with built-in graphics',
    renderScale: 0.62,
    multisampling: 0,
    shadowMapSize: 1024,
    shadowRange: 45,
    grassCastsShadows: false,
    grassRadius: 40,
    grassDensity: 95,
    cloudResolution: 1024,
    terrainDetail: 0.8,
    rockDistance: 420,
    anisotropy: 2,
    groundTextureSize: 512,
    richGround: false,
    bloom: false,
    contactShading: false,
  },
  balanced: {
    label: 'Balanced',
    description: 'For mid-range PCs',
    renderScale: 0.85,
    multisampling: 4,
    shadowMapSize: 2048,
    shadowRange: 70,
    grassCastsShadows: false,
    grassRadius: 62,
    grassDensity: 140,
    cloudResolution: 1536,
    terrainDetail: 1.2,
    rockDistance: 800,
    anisotropy: 4,
    groundTextureSize: 1024,
    richGround: true,
    bloom: true,
    contactShading: false,
  },
  high: {
    label: 'High Quality',
    description: 'For PCs with a dedicated graphics card',
    renderScale: 1,
    multisampling: 4,
    shadowMapSize: 4096,
    shadowRange: 90,
    grassCastsShadows: true,
    grassRadius: 96,
    grassDensity: 200,
    cloudResolution: 2048,
    terrainDetail: 1.8,
    rockDistance: 1600,
    anisotropy: 8,
    groundTextureSize: 1024,
    richGround: true,
    bloom: true,
    contactShading: true,
  },
};
