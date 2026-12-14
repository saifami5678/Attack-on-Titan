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
  Scene,
  Vector3,
  type Material,
  type PerspectiveCamera,
  type WebGLRenderer,
} from 'three';
import { Clouds } from '../rendering/Clouds';
import { GrassField } from '../rendering/GrassField';
import { Lighting } from '../rendering/Lighting';
import type { QualityPreset } from '../rendering/QualityPresets';
import { RockField, rockMatrix } from '../rendering/RockField';
import { Sky } from '../rendering/Sky';
import {
  createGroundTextures,
  createTerrainMaterial,
  type GroundTextures,
} from '../rendering/TerrainMaterial';
import { createWorldUniforms } from '../rendering/WorldShading';
import type { PhysicsManager } from '../physics/PhysicsManager';
import { moonDirection, moonIllumination, sunDirection } from '../simulation/Celestial';
import type { SimulationSystem } from '../simulation/SimulationManager';
import { SECONDS_PER_DAY, type SimulationClock } from '../simulation/SimulationClock';
import type { WorldData } from '../workers/protocol';
import { GROUND_LAYERS, classifyGround, type GroundKind } from './GroundRules';
import { NOISE_TEXTURE_SIZE } from './NoiseTexture';
import { createRockCollisionPoints } from './RockShapes';
import { HEIGHTMAP_SIZE, SAMPLE_SPACING, sampleHeight, sampleSlopeDegrees } from './TerrainGenerator';
import { TerrainMesh } from './TerrainMesh';
import { REGION_SIZE } from './WorldCoordinates';
import { WorldWorkerClient, loadGroundTextures } from './WorldWorkerClient';

/** Recalculate the sky when the sun has moved this far (about 0.4 degrees). */
const SUN_STEP_RADIANS = 0.007;
/** Metres per second that clouds drift, as simulated motion. */
const CLOUD_DRIFT = { x: 13, z: 8 };

export interface GroundReport {
  height: number;
  slopeDegrees: number;
  kind: GroundKind;
}

export interface StartingPlace {
  position: Vector3;
  yaw: number;
}

/**
 * Owns everything that makes up the visible world and keeps it in step with the
 * simulation clock.
 */
export class WorldManager implements SimulationSystem {
  readonly name = 'world';
  readonly scene = new Scene();
  readonly lighting: Lighting;
  private readonly uniforms = createWorldUniforms();
  private readonly clouds: Clouds;
  private readonly sky: Sky;
  private readonly worker = new WorldWorkerClient();

  private data: WorldData | null = null;
  private preset: QualityPreset | null = null;
  private textures: GroundTextures | null = null;
  private textureSize = 0;
  private terrain: TerrainMesh | null = null;
  private terrainMaterials: Material[] = [];
  private grass: GrassField | null = null;
  private rocks: RockField | null = null;
  private worldTextures: DataTexture[] = [];

  private readonly lastSun = new Vector3(0, 0, 0);
  private lastEnvironmentMilliseconds = 0;
  private motionSeconds = 0;

  constructor(
    private readonly clock: SimulationClock,
    private readonly onError: (error: unknown) => void,
  ) {
    this.lighting = new Lighting(this.uniforms);
    this.clouds = new Clouds(this.uniforms);
    this.sky = new Sky(this.uniforms, this.clouds);
    this.scene.add(this.lighting.group, this.sky.mesh);
  }

  get ready(): boolean {
    return this.data !== null && this.lighting.ready;
  }

  get seed(): string | null {
    return this.data?.seed ?? null;
  }

  get generationMilliseconds(): number {
    return this.data?.generationMilliseconds ?? 0;
  }

  get environmentMilliseconds(): number {
    return this.lastEnvironmentMilliseconds;
  }

  get terrainLevelCounts(): number[] {
    return this.terrain?.levelCounts ?? [];
  }

  get rockCounts(): { visible: number; total: number } {
    return { visible: this.rocks?.visible ?? 0, total: this.rocks?.total ?? 0 };
  }

  /** Simulated motion: wind and clouds only move while the simulation runs. */
  step(realSeconds: number): void {
    this.motionSeconds += realSeconds * Math.min(8, Math.max(1, this.clock.timeScale));
  }

  /** Generates a new world from a seed, replacing the current one. */
  async build(
    seed: string,
    preset: QualityPreset,
    onProgress: (fraction: number, stage: string) => void,
  ): Promise<void> {
    const [data] = await Promise.all([
      this.worker.generate(seed, (fraction, stage) => onProgress(fraction * 0.95, stage)),
      this.loadTextures(preset),
    ]);
    onProgress(0.96, 'Assembling the landscape');
    this.removeWorld();
    this.data = data;
    this.createWorldTextures(data);
    this.applyQuality(preset);
    this.lastSun.set(0, 0, 0);
    await this.refreshEnvironment(0.01);
    onProgress(1, 'Ready');
  }

  private async loadTextures(preset: QualityPreset): Promise<void> {
    if (this.textures && this.textureSize === preset.groundTextureSize) return;
    const packed = await loadGroundTextures({
      baseUrl: new URL('assets/textures/ground/', document.baseURI).href,
      names: [...GROUND_LAYERS],
      size: preset.groundTextureSize,
    });
    this.textures?.colour.dispose();
    this.textures?.detail.dispose();
    this.textures = createGroundTextures(packed, preset.anisotropy);
    this.textureSize = preset.groundTextureSize;
  }

  private createWorldTextures(data: WorldData): void {
    const surface = new DataTexture(
      data.surfaceMap,
      HEIGHTMAP_SIZE,
      HEIGHTMAP_SIZE,
      RGBAFormat,
      HalfFloatType,
    );
    surface.magFilter = LinearFilter;
    surface.minFilter = LinearMipmapLinearFilter;
    surface.generateMipmaps = true;

    const heights = new DataTexture(
      data.heights,
      HEIGHTMAP_SIZE,
      HEIGHTMAP_SIZE,
      RedFormat,
      FloatType,
    );
    heights.magFilter = NearestFilter;
    heights.minFilter = NearestFilter;

    const noise = new DataTexture(
      data.noise,
      NOISE_TEXTURE_SIZE,
      NOISE_TEXTURE_SIZE,
      RGBAFormat,
    );
    noise.wrapS = RepeatWrapping;
    noise.wrapT = RepeatWrapping;
    noise.magFilter = LinearFilter;
    noise.minFilter = LinearMipmapLinearFilter;
    noise.generateMipmaps = true;

    for (const texture of [surface, heights, noise]) texture.needsUpdate = true;
    this.worldTextures = [surface, heights, noise];
    this.uniforms.uSurface.value = surface;
    this.uniforms.uHeights.value = heights;
    this.uniforms.uNoise.value = noise;
    this.clouds.setVolume(data.cloudVolume);
  }

  /** Switches graphics quality while keeping the same world. */
  async changeQuality(preset: QualityPreset): Promise<void> {
    await this.loadTextures(preset);
    this.applyQuality(preset);
  }

  private applyQuality(preset: QualityPreset): void {
    const { data, textures } = this;
    if (!data || !textures) return;
    this.preset = preset;
    this.lighting.applyQuality(preset);
    this.clouds.setResolution(preset.cloudResolution);

    const oldMaterials = this.terrainMaterials;
    const near = createTerrainMaterial(this.uniforms, textures, {
      rich: preset.richGround,
      distant: false,
    });
    const distant = createTerrainMaterial(this.uniforms, textures, {
      rich: preset.richGround,
      distant: true,
    });
    this.terrainMaterials = [near, distant];
    if (this.terrain) {
      this.terrain.setMaterials(near, distant);
    } else {
      this.terrain = new TerrainMesh(data, near, distant);
      this.scene.add(this.terrain.group);
    }
    for (const material of oldMaterials) material.dispose();

    this.removeGroundCover();
    this.grass = new GrassField(this.uniforms, data.heights, preset);
    this.rocks = new RockField(this.uniforms, textures, data.rocks, preset);
    this.scene.add(this.grass.group, this.rocks.group);
  }

  private removeGroundCover(): void {
    if (this.grass) this.scene.remove(this.grass.group);
    if (this.rocks) this.scene.remove(this.rocks.group);
    this.grass?.dispose();
    this.rocks?.dispose();
    this.grass = null;
    this.rocks = null;
  }

  private removeWorld(): void {
    this.removeGroundCover();
    if (this.terrain) this.scene.remove(this.terrain.group);
    this.terrain?.dispose();
    this.terrain = null;
    for (const material of this.terrainMaterials) material.dispose();
    this.terrainMaterials = [];
    for (const texture of this.worldTextures) texture.dispose();
    this.worldTextures = [];
    this.data = null;
  }

  /** Makes the ground and rocks solid. */
  addToPhysics(physics: PhysicsManager): void {
    if (!this.data) throw new Error('There is no world to add to physics yet');
    physics.addTerrain(this.data.heights);
    physics.addRocks({
      rocks: this.data.rocks,
      matrixOf: rockMatrix,
      pointsOf: createRockCollisionPoints,
    });
  }

  private skyState(): {
    sun: ReturnType<typeof sunDirection>;
    moon: ReturnType<typeof moonDirection>;
    moonLit: number;
  } {
    const days = this.clock.elapsedSeconds / SECONDS_PER_DAY;
    return {
      sun: sunDirection(this.clock.hourOfDay, this.clock.dayOfYear),
      moon: moonDirection(this.clock.hourOfDay, this.clock.dayOfYear, days),
      moonLit: moonIllumination(days),
    };
  }

  private async refreshEnvironment(blendSeconds: number): Promise<void> {
    const state = this.skyState();
    this.lastSun.set(state.sun.x, state.sun.y, state.sun.z);
    const result = await this.worker.updateEnvironment(state);
    this.lastEnvironmentMilliseconds = result.milliseconds;
    this.lighting.receive(result, blendSeconds);
  }

  /** Paints a small part of the clouds. Call just before drawing each frame. */
  paintClouds(renderer: WebGLRenderer, viewer: Vector3, frameSeconds: number): void {
    this.clouds.paint(renderer, viewer, frameSeconds);
  }

  /**
   * Once per drawn frame: follow the viewer and the clock.
   * @param pictureHeight height of the drawn picture in pixels
   */
  update(
    frameSeconds: number,
    camera: PerspectiveCamera,
    viewer: Vector3,
    viewDirection: Vector3,
    pictureHeight: number,
  ): void {
    if (!this.data || !this.preset) return;
    const { sun, moon, moonLit } = this.skyState();

    const moved = this.lastSun.angleTo(new Vector3(sun.x, sun.y, sun.z));
    if (moved > SUN_STEP_RADIANS && this.lighting.settled && !this.worker.busyWithEnvironment) {
      // Blend for as long as the sun will need to reach its next step.
      const sunSpeed = this.clock.paused ? 0 : (this.clock.rate / SECONDS_PER_DAY) * 2 * Math.PI;
      const blend = sunSpeed > 0 ? SUN_STEP_RADIANS / sunSpeed : 0.25;
      const jumped = moved > SUN_STEP_RADIANS * 12;
      this.refreshEnvironment(jumped ? 0.2 : Math.min(1.6, Math.max(0.04, blend))).catch(
        this.onError,
      );
    }

    this.lighting.update(frameSeconds, sun, moon, moonLit, viewer, viewDirection);
    this.sky.update(sun.y, this.lighting.isMoonlit ? { r: 0, g: 0, b: 0 } : this.lighting.mainLight.color);
    this.uniforms.uMotionTime.value = this.motionSeconds;
    this.uniforms.uCloudOffset.value.set(
      this.motionSeconds * CLOUD_DRIFT.x,
      this.motionSeconds * CLOUD_DRIFT.z,
    );

    const zoom = Math.tan((camera.fov * Math.PI) / 360) / Math.tan((70 * Math.PI) / 360);
    this.terrain?.update(viewer, this.preset.terrainDetail, Math.min(1, zoom));
    this.grass?.update(camera, viewer, pictureHeight);
    this.rocks?.update(camera, viewer, camera.fov);
  }

  /** 0 in daylight, 1 in deep night. */
  get nightAmount(): number {
    const height = this.uniforms.uSunDirection.value.y;
    const t = Math.min(1, Math.max(0, (-height - 0.05) / 0.2));
    return t * t * (3 - 2 * t);
  }

  heightAt(x: number, z: number): number | null {
    return this.data ? sampleHeight(this.data.heights, x, z) : null;
  }

  describeGround(x: number, z: number): GroundReport | null {
    if (!this.data) return null;
    const height = sampleHeight(this.data.heights, x, z);
    const slopeDegrees = sampleSlopeDegrees(this.data.heights, x, z);
    if (height === null || slopeDegrees === null) return null;
    // What covers the ground depends on the whole hillside, as it does in the ground shader.
    const hillside = sampleSlopeDegrees(this.data.heights, x, z, 14) ?? slopeDegrees;
    return { height, slopeDegrees, kind: classifyGround(height, hillside, this.flowAt(x, z)) };
  }

  /** Water flow at a spot, unpacked from the 16-bit surface map. */
  private flowAt(x: number, z: number): number {
    const column = Math.round((x + REGION_SIZE / 2) / SAMPLE_SPACING);
    const row = Math.round((z + REGION_SIZE / 2) / SAMPLE_SPACING);
    const bits = this.data?.surfaceMap[(row * HEIGHTMAP_SIZE + column) * 4 + 2] ?? 0;
    const exponent = (bits >> 10) & 31;
    const fraction = bits & 1023;
    return exponent === 0
      ? fraction / 16_777_216
      : Math.pow(2, exponent - 15) * (1 + fraction / 1024);
  }

  /** A fairly level spot near the centre, facing a high mountain that the sun lights from the side. */
  findStartingPlace(): StartingPlace {
    if (!this.data) throw new Error('There is no world to start in yet');
    const { heights } = this.data;
    let best = new Vector3(0, sampleHeight(heights, 0, 0) ?? 0, 0);
    let bestScore = Infinity;
    for (let ring = 0; ring <= 16; ring += 1) {
      for (let spoke = 0; spoke < 12; spoke += 1) {
        const angle = (spoke / 12) * Math.PI * 2;
        const x = Math.cos(angle) * ring * 16;
        const z = Math.sin(angle) * ring * 16;
        const height = sampleHeight(heights, x, z);
        const slope = sampleSlopeDegrees(heights, x, z);
        if (height === null || slope === null) continue;
        // Prefer gentle ground on a small rise, where the view opens up.
        const around =
          ((sampleHeight(heights, x + 60, z) ?? height) +
            (sampleHeight(heights, x - 60, z) ?? height) +
            (sampleHeight(heights, x, z + 60) ?? height) +
            (sampleHeight(heights, x, z - 60) ?? height)) /
          4;
        const stream = this.flowAt(x, z) > 0.55 ? 25 : 0;
        const score = slope * 1.4 + ring * 0.5 - Math.min(6, height - around) * 1.5 + stream;
        if (score < bestScore) {
          bestScore = score;
          best = new Vector3(x, height, z);
        }
      }
    }

    const { sun } = this.skyState();
    const sunAngle = Math.atan2(sun.z, sun.x);
    let peakAngle = 0;
    let peakRise = -Infinity;
    for (let spoke = 0; spoke < 48; spoke += 1) {
      const angle = (spoke / 48) * Math.PI * 2;
      for (let distance = 500; distance <= 1900; distance += 100) {
        const height = sampleHeight(
          heights,
          best.x + Math.cos(angle) * distance,
          best.z + Math.sin(angle) * distance,
        );
        if (height === null) continue;
        // Light from the side brings out ridges and gullies; light from behind the viewer flattens them.
        const sideLight = 1 - 0.55 * Math.cos(angle - sunAngle) ** 2;
        const rise = ((height - best.y) / distance) * sideLight;
        if (rise > peakRise) {
          peakRise = rise;
          peakAngle = angle;
        }
      }
    }
    return {
      position: best,
      yaw: Math.atan2(-Math.cos(peakAngle), -Math.sin(peakAngle)),
    };
  }
}
