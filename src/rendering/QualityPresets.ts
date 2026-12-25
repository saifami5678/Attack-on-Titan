import type { FrameLimit, QualityLevel } from '../core/Configuration';

/** Everything that differs between the three graphics settings, in one place. */
export interface QualityPreset {
  label: string;
  description: string;
  /** Pictures per second to draw at most, unless the player chooses otherwise. */
  frameLimit: FrameLimit;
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
  /** Metres within which trees show every branch. */
  detailedTreeDistance: number;
  /** Metres within which trees are solid shapes; beyond it they are flat pictures. */
  solidTreeDistance: number;
  /** Metres beyond which trees are only a colour on the ground. */
  treeDistance: number;
  /** Pixels per side of each flat picture of a tree. */
  treePictureSize: number;
  /** Metres within which houses show every beam and window frame. */
  detailedHouseDistance: number;
  /** Metres within which houses still show timber and shutters. */
  plainHouseDistance: number;
  /** Metres within which the great wall, the hall and the bridge show every stone bracket and step. */
  landmarkDistance: number;
  /** Metres beyond which lamps, barrels and market stalls are not drawn. */
  propDistance: number;
  /** Sharpness of ground textures seen at a shallow angle. */
  anisotropy: number;
  /**
   * How much the final picture is sharpened: 0 not at all, otherwise lightly (near 0) to
   * strongly (1). It takes away the slight softness that edge smoothing leaves; without
   * multisampling, FXAA smooths the edges instead and this does nothing.
   */
  sharpening: number;
  groundTextureSize: number;
  /** Pixels per side of the picture that a person's skin and clothes are read from. */
  personTextureSize: number;
  /** Which shape shows the player: 0 has every triangle (about 30,000), 1 about a third of them. */
  personDetail: number;
  /**
   * Townspeople: how many may be drawn in detail and how many in a simpler shape (the rest
   * as rough figures), how far away anybody is drawn, and the size of their pictures.
   */
  crowd: { detailed: number; simple: number; distance: number; textureSize: number };
  /** Blend two texture sizes for a less repetitive ground. */
  richGround: boolean;
  bloom: boolean;
  contactShading: boolean;
  /** How carefully water looks for the hills and walls it reflects. */
  mirrorSteps: number;
  /**
   * Leaves are lit once per corner of each leaf card instead of once per pixel, and look once
   * into the shadow map instead of five times. Among trees that saves a sixth or more of the
   * graphics chip's time; the edges of shadows on leaves are a little harder.
   */
  simpleLeaves: boolean;
}

export const QUALITY_PRESETS: Readonly<Record<QualityLevel, QualityPreset>> = {
  // For old or very weak computers: fewer pixels, smaller pictures, nearer details and a
  // simpler lake, but the same world. Houses keep Performance's distances, so that fewer
  // change shape while flying past.
  lowest: {
    label: 'Lowest',
    description: 'For old or very weak computers: plainer, but smoother',
    frameLimit: 30,
    renderScale: 0.5,
    multisampling: 0,
    shadowMapSize: 512,
    shadowRange: 28,
    grassCastsShadows: false,
    grassRadius: 24,
    grassDensity: 55,
    cloudResolution: 512,
    terrainDetail: 0.6,
    rockDistance: 260,
    detailedTreeDistance: 8,
    solidTreeDistance: 28,
    treeDistance: 900,
    treePictureSize: 64,
    detailedHouseDistance: 22,
    plainHouseDistance: 95,
    landmarkDistance: 18,
    propDistance: 60,
    anisotropy: 1,
    sharpening: 0,
    groundTextureSize: 512,
    personTextureSize: 512,
    personDetail: 1,
    crowd: { detailed: 4, simple: 24, distance: 160, textureSize: 256 },
    richGround: false,
    bloom: false,
    contactShading: false,
    mirrorSteps: 6,
    simpleLeaves: true,
  },
  performance: {
    label: 'Performance',
    description: 'For tablets and laptops with built-in graphics',
    // A tablet without a fan overheats at 60 and then becomes far slower than 30.
    frameLimit: 30,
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
    detailedTreeDistance: 14,
    solidTreeDistance: 42,
    treeDistance: 1300,
    treePictureSize: 96,
    detailedHouseDistance: 22,
    plainHouseDistance: 95,
    landmarkDistance: 25,
    propDistance: 90,
    anisotropy: 2,
    sharpening: 0,
    groundTextureSize: 512,
    personTextureSize: 1024,
    personDetail: 1,
    crowd: { detailed: 8, simple: 40, distance: 220, textureSize: 512 },
    richGround: false,
    bloom: false,
    contactShading: false,
    mirrorSteps: 11,
    simpleLeaves: true,
  },
  balanced: {
    label: 'Balanced',
    description: 'For mid-range PCs',
    frameLimit: 60,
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
    detailedTreeDistance: 45,
    solidTreeDistance: 115,
    treeDistance: 2400,
    treePictureSize: 128,
    detailedHouseDistance: 50,
    plainHouseDistance: 200,
    landmarkDistance: 90,
    propDistance: 220,
    anisotropy: 8,
    sharpening: 0.35,
    groundTextureSize: 1024,
    personTextureSize: 2048,
    personDetail: 0,
    crowd: { detailed: 14, simple: 70, distance: 320, textureSize: 512 },
    richGround: true,
    bloom: true,
    contactShading: false,
    mirrorSteps: 22,
    simpleLeaves: false,
  },
  high: {
    label: 'High Quality',
    description: 'For PCs with a dedicated graphics card',
    frameLimit: 60,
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
    detailedTreeDistance: 80,
    solidTreeDistance: 190,
    treeDistance: 4200,
    treePictureSize: 192,
    detailedHouseDistance: 85,
    plainHouseDistance: 340,
    landmarkDistance: 180,
    propDistance: 420,
    anisotropy: 16,
    sharpening: 0.45,
    groundTextureSize: 1024,
    personTextureSize: 2048,
    personDetail: 0,
    crowd: { detailed: 20, simple: 100, distance: 450, textureSize: 1024 },
    richGround: true,
    bloom: true,
    contactShading: true,
    mirrorSteps: 34,
    simpleLeaves: false,
  },
};
