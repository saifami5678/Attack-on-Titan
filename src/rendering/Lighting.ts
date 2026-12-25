import {
  Color,
  DataTexture,
  DirectionalLight,
  FloatType,
  Group,
  LightProbe,
  LinearFilter,
  Matrix4,
  RGBAFormat,
  Vector3,
} from 'three';
import type { Direction } from '../simulation/Celestial';
import type { EnvironmentData } from '../workers/protocol';
import { SHADOW_MAP_SIZE } from '../world/TerrainShadow';
import { REGION_SIZE } from '../world/WorldCoordinates';
import { MOON_ILLUMINANCE, MOON_TINT, SKY_TABLE_HEIGHT, SKY_TABLE_WIDTH, moonShare } from './Atmosphere';
import type { QualityPreset } from './QualityPresets';
import type { WorldUniforms } from './WorldShading';

/** Distance from the viewer to the imaginary point where the light sits. */
const LIGHT_DISTANCE = 220;

/** Exposure at dusk, where it stops following the light so closely; see Lighting.exposure. */
const DUSK_EXPOSURE = 42;
/** Natural logarithm of the light on open ground (illuminance) at which DUSK_EXPOSURE is reached. */
const DUSK_LIGHT = Math.log(DUSK_EXPOSURE / 2.75) / -0.72;
/**
 * In dimmer light the exposure still opens, but less: each halving of the light opens it by
 * a quarter (2 to the power 0.36), so the land fades slowly through dusk into night.
 */
const NIGHT_ADAPTATION = 0.36;
/** The darkest night, lit only by stars and the glow of the air, is not lifted further. */
const NIGHT_EXPOSURE = 120;

/**
 * Camera exposure for the natural logarithm of the light that the eyes take in: it opens as
 * the light fades, but never compensates fully, so night still looks like night. Below the
 * light of dusk it opens more slowly, as eyes do that get used to the dark: the land fades
 * gradually instead of turning black within minutes of sunset.
 */
export function adaptedExposure(seen: number): number {
  if (seen >= DUSK_LIGHT) return 2.75 * Math.exp(seen * -0.72);
  return Math.min(NIGHT_EXPOSURE, DUSK_EXPOSURE * Math.exp(NIGHT_ADAPTATION * (DUSK_LIGHT - seen)));
}

/**
 * Applies the sky, sunlight, soft ambient light and mountain shadows calculated by
 * the background worker. Each new result is blended in smoothly, so the sun appears
 * to move continuously even though it is recalculated only every second or so.
 */
export class Lighting {
  readonly group = new Group();
  readonly mainLight = new DirectionalLight(0xffffff, 1);
  private readonly ambient = new LightProbe();

  private readonly skyTexture: DataTexture;
  private readonly shadowTexture: DataTexture;
  private readonly skyFrom: Float32Array;
  private readonly skyTo: Float32Array;
  private readonly ambientFrom = new Float32Array(27);
  private readonly ambientTo = new Float32Array(27);
  private readonly lightFrom = new Color(0, 0, 0);
  private readonly lightTo = new Color(0, 0, 0);
  private readonly lightNow = new Color(0, 0, 0);
  /** Sunlight and moonlight where the clouds are: before, after and now. */
  private readonly cloudFrom = [new Color(), new Color()];
  private readonly cloudTo = [new Color(), new Color()];
  private logIlluminanceFrom = 0;
  private logIlluminanceTo = 0;
  private logIlluminance = 0;
  /** How much of the light on open ground comes directly from the sun or moon, 0 to 1. */
  private directShare = 0;
  /** How deeply the viewer stands in the shadow of the land, 0 to 1. Changes gradually. */
  private viewerShade = 0;
  private lightIsMoon = false;
  private received = false;
  private blend = 1;
  private blendSeconds = 0.5;

  private readonly lightDirection = new Vector3(0, 1, 0);
  private readonly shadowCentre = new Vector3();
  private readonly lightView = new Matrix4();
  private shadowRange = 50;

  constructor(private readonly uniforms: WorldUniforms) {
    const texels = SKY_TABLE_WIDTH * SKY_TABLE_HEIGHT * 2 * 4;
    this.skyFrom = new Float32Array(texels);
    this.skyTo = new Float32Array(texels);
    this.skyTexture = new DataTexture(
      new Float32Array(texels),
      SKY_TABLE_WIDTH,
      SKY_TABLE_HEIGHT * 2,
      RGBAFormat,
      FloatType,
    );
    this.skyTexture.magFilter = LinearFilter;
    this.skyTexture.minFilter = LinearFilter;
    this.skyTexture.needsUpdate = true;

    this.shadowTexture = new DataTexture(
      new Uint8Array(SHADOW_MAP_SIZE * SHADOW_MAP_SIZE * 4).fill(255),
      SHADOW_MAP_SIZE,
      SHADOW_MAP_SIZE,
      RGBAFormat,
    );
    this.shadowTexture.magFilter = LinearFilter;
    this.shadowTexture.minFilter = LinearFilter;
    this.shadowTexture.needsUpdate = true;

    uniforms.uSkyTable.value = this.skyTexture;
    uniforms.uTerrainShadow.value = this.shadowTexture;

    this.mainLight.castShadow = true;
    this.group.add(this.mainLight, this.mainLight.target, this.ambient);
  }

  /** True once the first sky has arrived and the world can be shown. */
  get ready(): boolean {
    return this.received;
  }

  /** True when the previous update has finished blending in. */
  get settled(): boolean {
    return this.blend >= 1;
  }

  /** Camera exposure, like a pupil: opens at night and in the shade, closes in sunshine. */
  get exposure(): number {
    const shade = this.viewerShade * this.directShare * 0.75;
    return adaptedExposure(this.logIlluminance + Math.log(Math.max(0.05, 1 - shade)));
  }

  /** How much brighter the sky is than the shaded ground around the viewer, 0 to 1. */
  get relief(): number {
    return this.viewerShade * this.directShare;
  }

  get isMoonlit(): boolean {
    return this.lightIsMoon;
  }

  applyQuality(preset: QualityPreset): void {
    this.shadowRange = preset.shadowRange;
    const shadow = this.mainLight.shadow;
    shadow.mapSize.set(preset.shadowMapSize, preset.shadowMapSize);
    const camera = shadow.camera;
    camera.left = -preset.shadowRange;
    camera.right = preset.shadowRange;
    camera.top = preset.shadowRange;
    camera.bottom = -preset.shadowRange;
    camera.near = 1;
    camera.far = LIGHT_DISTANCE * 2;
    camera.updateProjectionMatrix();
    shadow.radius = 1.6;
    shadow.bias = -0.0004;
    shadow.normalBias = 0.05;
    // The old map has the wrong size; Three.js creates a new one on the next frame.
    shadow.map?.dispose();
    shadow.map = null;
  }

  /** @param blendSeconds how long the change should take to appear */
  receive(data: EnvironmentData, blendSeconds: number): void {
    if (this.received) {
      this.skyFrom.set(this.skyTexture.image.data as Float32Array);
      this.ambientFrom.set(this.currentAmbient());
      this.lightFrom.copy(this.lightNow);
      this.logIlluminanceFrom = this.logIlluminance;
      this.cloudFrom[0].copy(this.uniforms.uCloudSunlight.value);
      this.cloudFrom[1].copy(this.uniforms.uCloudMoonlight.value);
    } else {
      this.cloudFrom[0].setRGB(...data.cloudSunlight);
      this.cloudFrom[1].setRGB(...data.cloudMoonlight);
    }
    this.cloudTo[0].setRGB(...data.cloudSunlight);
    this.cloudTo[1].setRGB(...data.cloudMoonlight);
    this.skyTo.set(data.sky);
    this.ambientTo.set(data.ambient);
    this.lightTo.setRGB(...data.directLight);
    this.logIlluminanceTo = Math.log(Math.max(1e-4, data.illuminance));

    // Red and green hold the previous and new light at ground level, blue and alpha the
    // same for rooftops and treetops, which only mountains can shade.
    const texels = this.shadowTexture.image.data as Uint8Array;
    const { groundShadow, skylineShadow } = data;
    const lightChanged = data.directIsMoon !== this.lightIsMoon;
    const restart = lightChanged || !this.received;
    for (let i = 0; i < groundShadow.length; i += 1) {
      const o = i * 4;
      texels[o] = restart ? groundShadow[i] : texels[o + 1];
      texels[o + 1] = groundShadow[i];
      texels[o + 2] = restart ? skylineShadow[i] : texels[o + 3];
      texels[o + 3] = skylineShadow[i];
    }
    this.shadowTexture.needsUpdate = true;

    if (lightChanged) this.lightFrom.setRGB(0, 0, 0);
    this.lightIsMoon = data.directIsMoon;
    this.blendSeconds = Math.max(0.01, blendSeconds);
    this.blend = this.received ? 0 : 1;
    this.received = true;
    this.applyBlend();
  }

  private currentAmbient(): number[] {
    return this.ambient.sh.coefficients.flatMap((c) => [c.x, c.y, c.z]);
  }

  private applyBlend(): void {
    const t = this.blend;
    const s = 1 - t;
    const sky = this.skyTexture.image.data as Float32Array;
    for (let i = 0; i < sky.length; i += 1) sky[i] = this.skyFrom[i] * s + this.skyTo[i] * t;
    this.skyTexture.needsUpdate = true;
    this.ambient.sh.coefficients.forEach((c, i) => {
      c.set(
        this.ambientFrom[i * 3] * s + this.ambientTo[i * 3] * t,
        this.ambientFrom[i * 3 + 1] * s + this.ambientTo[i * 3 + 1] * t,
        this.ambientFrom[i * 3 + 2] * s + this.ambientTo[i * 3 + 2] * t,
      );
    });
    this.lightNow.copy(this.lightFrom).lerp(this.lightTo, t);
    this.logIlluminance = this.logIlluminanceFrom * s + this.logIlluminanceTo * t;
    this.uniforms.uCloudSunlight.value.copy(this.cloudFrom[0]).lerp(this.cloudTo[0], t);
    this.uniforms.uCloudMoonlight.value.copy(this.cloudFrom[1]).lerp(this.cloudTo[1], t);

    const average = this.ambient.sh.coefficients[0];
    this.uniforms.uAmbientColour.value.setRGB(
      average.x * 0.282095 * 1.6,
      average.y * 0.282095 * 1.6,
      average.z * 0.282095 * 1.6,
    );
    this.uniforms.uLightColour.value.copy(this.lightNow);
    this.uniforms.uTerrainShadowBlend.value = t;
    this.mainLight.color.copy(this.lightNow);
  }

  /**
   * Reads the shadow map where the viewer is.
   * @param height metres above the ground; high up, only mountains can shade the viewer
   */
  private shadeAt(x: number, z: number, height: number): number {
    const limit = SHADOW_MAP_SIZE - 1;
    const column = Math.round((x / REGION_SIZE + 0.5) * limit);
    const row = Math.round((z / REGION_SIZE + 0.5) * limit);
    if (column < 0 || row < 0 || column > limit || row > limit) return 0;
    const texels = this.shadowTexture.image.data as Uint8Array;
    const index = (row * SHADOW_MAP_SIZE + column) * 4;
    const up = Math.min(1, Math.max(0, (height - 6) / 12));
    return 1 - (texels[index + 1] * (1 - up) + texels[index + 3] * up) / 255;
  }

  update(
    frameSeconds: number,
    sun: Direction,
    moon: Direction,
    moonLit: number,
    viewer: Vector3,
    /** How far the viewer is above the ground, in metres. */
    height: number,
    viewDirection: Vector3,
    /** How much of the sky trees hide from the viewer, 0 to 1. */
    canopy: number,
  ): void {
    if (this.received && this.blend < 1) {
      this.blend = Math.min(1, this.blend + frameSeconds / this.blendSeconds);
      this.applyBlend();
    }

    const shade = Math.max(this.shadeAt(viewer.x, viewer.z, height), canopy * 0.97);
    this.viewerShade += (shade - this.viewerShade) * (1 - Math.exp(-1.6 * frameSeconds));
    const light = this.lightIsMoon ? moon : sun;
    const { r, g, b } = this.lightNow;
    const direct = (r * 0.2126 + g * 0.7152 + b * 0.0722) * Math.max(0, light.y);
    this.directShare = Math.min(1, direct / Math.max(1e-6, Math.exp(this.logIlluminance)));

    const u = this.uniforms;
    u.uSunDirection.value.set(sun.x, sun.y, sun.z);
    u.uMoonDirection.value.set(moon.x, moon.y, moon.z);
    const flat = Math.hypot(sun.x, sun.z) || 1;
    u.uSunAzimuth.value.set(sun.x / flat, sun.z / flat);
    this.lightDirection.set(light.x, Math.max(light.y, 0.01), light.z).normalize();
    u.uLightDirection.value.copy(this.lightDirection);

    const glow =
      MOON_ILLUMINANCE *
      moonLit *
      0.02 *
      Math.min(1, Math.max(0, moon.y * 6 + 0.3)) *
      moonShare(sun.y);
    u.uMoonGlow.value.setRGB(glow * MOON_TINT[0], glow * MOON_TINT[1], glow * MOON_TINT[2]);

    this.placeShadowCamera(viewer, viewDirection);
  }

  /** Keeps close-range shadows around the viewer, moving in whole shadow pixels so edges never crawl. */
  private placeShadowCamera(viewer: Vector3, viewDirection: Vector3): void {
    this.shadowCentre.copy(viewer).addScaledVector(viewDirection, this.shadowRange * 0.6);
    const pixel = (this.shadowRange * 2) / this.mainLight.shadow.mapSize.x;
    this.lightView.lookAt(this.lightDirection, new Vector3(0, 0, 0), new Vector3(0, 1, 0));
    const inverse = this.lightView.clone().transpose();
    this.shadowCentre.applyMatrix4(inverse);
    this.shadowCentre.x = Math.round(this.shadowCentre.x / pixel) * pixel;
    this.shadowCentre.y = Math.round(this.shadowCentre.y / pixel) * pixel;
    this.shadowCentre.applyMatrix4(this.lightView);
    this.mainLight.target.position.copy(this.shadowCentre);
    this.mainLight.position
      .copy(this.shadowCentre)
      .addScaledVector(this.lightDirection, LIGHT_DISTANCE);
  }
}
