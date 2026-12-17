import {
  Scene,
  Vector3,
  type DataArrayTexture,
  type Material,
  type PerspectiveCamera,
  type WebGLRenderer,
} from 'three';
import { Clouds } from '../rendering/Clouds';
import { Forest } from '../rendering/Forest';
import { GrassField } from '../rendering/GrassField';
import { Lighting } from '../rendering/Lighting';
import { MaterialLibrary, type DownloadProgress } from '../rendering/MaterialLibrary';
import type { QualityPreset } from '../rendering/QualityPresets';
import { RockField, rockMatrix } from '../rendering/RockField';
import { Sky } from '../rendering/Sky';
import { Structures } from '../rendering/Structures';
import { createTerrainMaterial, type MaterialTextures } from '../rendering/TerrainMaterial';
import { createWorldUniforms } from '../rendering/WorldShading';
import { loadTreeTexture } from '../rendering/TreeTextures';
import { WallHorizon } from '../rendering/WallHorizon';
import { Water } from '../rendering/Water';
import type { PhysicsManager } from '../physics/PhysicsManager';
import { moonDirection, moonIllumination, sunDirection } from '../simulation/Celestial';
import type { SimulationSystem } from '../simulation/SimulationManager';
import { SECONDS_PER_DAY, type SimulationClock } from '../simulation/SimulationClock';
import type { WorldStore } from '../storage/WorldStore';
import type { WorldData } from '../workers/protocol';
import { classifyGround, type GroundKind, type SiteDetails } from './GroundRules';
import { smoothstep } from './Noise';
import { createRockCollisionPoints } from './RockShapes';
import { chooseStartingPlace, type StartingPlace } from './StartingPlace';
import { HEIGHTMAP_SIZE, SAMPLE_SPACING, sampleHeight, sampleSlopeDegrees } from './TerrainGenerator';
import { TerrainMesh } from './TerrainMesh';
import { TreeIndex } from './TreeIndex';
import { sampleWaterLevel } from './WaterGeometry';
import { REGION_SIZE } from './WorldCoordinates';
import { WorldTextures } from './WorldTextures';
import { WorldWorkerClient } from './WorldWorkerClient';
import type { LandscapePlan } from './landscape/Landscape';
import { EDGE_RANGE, WET_RANGE } from './landscape/SiteMaps';
import { collectSolids } from './structures/StructureSolids';

/** Recalculate the sky when the sun has moved this far (about 0.4 degrees). */
const SUN_STEP_RADIANS = 0.007;
/** Metres per second that clouds drift, as simulated motion. */
const CLOUD_DRIFT = { x: 13, z: 8 };

export interface GroundReport {
  height: number;
  slopeDegrees: number;
  kind: GroundKind;
  /** Metres of water above the ground; zero on dry land. */
  waterDepth: number;
}

/**
 * Owns everything that makes up the visible world and keeps it in step with the
 * simulation clock.
 */
export class WorldManager implements SimulationSystem {
  readonly name = 'world';
  readonly scene = new Scene();
  readonly lighting: Lighting;
  /** Light, weather and land as every material sees them. */
  readonly uniforms = createWorldUniforms();
  private readonly clouds: Clouds;
  private readonly sky: Sky;
  private readonly worker = new WorldWorkerClient();

  /** Set once the graphics chip is known; see MaterialLibrary. */
  chipReadsPackedPictures = false;
  private readonly materials = new MaterialLibrary(() => this.chipReadsPackedPictures);

  private data: WorldData | null = null;
  private preset: QualityPreset | null = null;
  private textures: MaterialTextures | null = null;
  private structureTextures: MaterialTextures | null = null;
  private textureSize = 0;
  private terrain: TerrainMesh | null = null;
  private terrainMaterials: Material[] = [];
  private grass: GrassField | null = null;
  private rocks: RockField | null = null;
  private water: Water | null = null;
  private forest: Forest | null = null;
  private structures: Structures | null = null;
  private trees: TreeIndex | null = null;
  private treeTexture: DataArrayTexture | null = null;
  private worldTextures: WorldTextures | null = null;
  private horizon: WallHorizon | null = null;
  /** New land or water has not been checked against the horizon yet. */
  private freshParts = true;

  private readonly lastSun = new Vector3(0, 0, 0);
  private lastEnvironmentMilliseconds = 0;
  private motionSeconds = 0;

  constructor(
    private readonly clock: SimulationClock,
    private readonly onError: (error: unknown) => void,
    /** Keeps the last world for the next visit. */
    private readonly store: WorldStore | null = null,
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

  /** Where the town, roads and waterways are. */
  get plan(): LandscapePlan | null {
    return this.data?.plan ?? null;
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

  get treeCounts(): { solid: number; total: number } {
    return this.forest?.counts ?? { solid: 0, total: 0 };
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
    const now = { land: 0, stage: 'Opening your world', files: 1, download: '' };
    const report = (): void =>
      onProgress(now.land * 0.75 + now.files * 0.2, now.land >= 1 && now.files < 1 ? now.download : now.stage);
    const [data] = await Promise.all([
      this.openWorld(seed, (fraction, stage) => {
        now.land = fraction;
        now.stage = stage;
        report();
      }),
      this.loadTextures(preset, (received, total) => {
        now.files = received / total;
        now.download = `Downloading materials: ${Math.round(received / 1e6)} of ${Math.round(total / 1e6)} MB`;
        report();
      }),
    ]);
    onProgress(0.96, 'Assembling the landscape');
    this.removeWorld();
    this.data = data;
    this.trees = new TreeIndex(data.trees);
    this.horizon = new WallHorizon(data.plan.townPlan.wall);
    this.worldTextures = new WorldTextures(data, this.uniforms);
    this.clouds.setVolume(data.cloudVolume);
    this.applyQuality(preset);
    this.lastSun.set(0, 0, 0);
    await this.refreshEnvironment(0.01);
    onProgress(1, 'Ready');
  }

  /** Opens the world kept from the last visit, or creates it and keeps it for the next one. */
  private async openWorld(seed: string, onProgress: (fraction: number, stage: string) => void): Promise<WorldData> {
    const kept = await this.store?.load(seed);
    if (kept) {
      this.worker.restore(kept);
      onProgress(1, 'Opening your world');
      return kept;
    }
    const data = await this.worker.generate(seed, onProgress);
    onProgress(1, 'Keeping this world for next time');
    await this.store?.save(data);
    return data;
  }

  private async loadTextures(preset: QualityPreset, onProgress?: DownloadProgress): Promise<void> {
    this.treeTexture ??= await loadTreeTexture(2);
    if (this.textures && this.textureSize === preset.groundTextureSize) return;
    const { ground, structures } = await this.materials.load(preset.groundTextureSize, preset.anisotropy, onProgress);
    for (const old of [this.textures, this.structureTextures]) {
      old?.colour.dispose();
      old?.detail.dispose();
    }
    this.textures = ground;
    this.structureTextures = structures;
    this.textureSize = preset.groundTextureSize;
  }

  /** Switches graphics quality while keeping the same world. */
  async changeQuality(preset: QualityPreset): Promise<void> {
    await this.loadTextures(preset);
    this.applyQuality(preset);
  }

  private applyQuality(preset: QualityPreset): void {
    const { data, textures, structureTextures, trees, treeTexture } = this;
    if (!data || !textures || !structureTextures || !trees || !treeTexture) return;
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
    this.water = new Water(this.uniforms, this.clouds, data.water, data.waves, preset);
    this.forest = new Forest(this.uniforms, treeTexture, trees, preset);
    this.structures = new Structures(this.uniforms, structureTextures, data.plan, this.groundAt, preset);
    this.freshParts = true;
    this.scene.add(
      this.grass.group,
      this.rocks.group,
      this.water.group,
      this.forest.group,
      this.structures.group,
    );
  }

  private removeGroundCover(): void {
    for (const part of [this.grass, this.rocks, this.water, this.forest, this.structures]) {
      if (!part) continue;
      this.scene.remove(part.group);
      part.dispose();
    }
    this.grass = null;
    this.rocks = null;
    this.water = null;
    this.forest = null;
    this.structures = null;
  }

  private removeWorld(): void {
    this.removeGroundCover();
    if (this.terrain) this.scene.remove(this.terrain.group);
    this.terrain?.dispose();
    this.terrain = null;
    for (const material of this.terrainMaterials) material.dispose();
    this.terrainMaterials = [];
    this.worldTextures?.dispose();
    this.worldTextures = null;
    this.trees = null;
    this.horizon = null;
    this.data = null;
  }

  /** Finds trees near a spot, for anything that has to bump into them. */
  get treeIndex(): TreeIndex {
    if (!this.trees) throw new Error('There is no world with trees yet');
    return this.trees;
  }

  treeOnRay(
    origin: Vector3,
    direction: Vector3,
    reach: number,
  ): { name: string; height: number; distance: number } | null {
    const found = this.trees?.firstOnRay(origin, direction, reach);
    if (!found || !this.trees) return null;
    const { tree, distance } = found;
    return { name: this.trees.nameOf(tree), height: this.trees.heightOf(tree), distance };
  }

  nameOfWater(x: number, z: number): string {
    const lake = this.data?.plan.lake;
    if (!lake) return 'Water';
    const dx = x - lake.x;
    const dz = z - lake.z;
    const long = (dx * Math.cos(lake.turn) + dz * Math.sin(lake.turn)) / lake.longRadius;
    const wide = (dz * Math.cos(lake.turn) - dx * Math.sin(lake.turn)) / lake.wideRadius;
    return Math.hypot(long, wide) < 1.25 ? 'Lake' : 'River';
  }

  nearestGateName(x: number, z: number): string | null {
    const wall = this.data?.plan.townPlan.wall;
    if (!wall) return null;
    let best: { name: string; distance: number } | null = null;
    for (const gate of wall.gates) {
      const a = wall.corners[gate.section];
      const b = wall.corners[(gate.section + 1) % wall.corners.length];
      const distance = Math.hypot((a.x + b.x) / 2 - x, (a.z + b.z) / 2 - z);
      if (!best || distance < best.distance) best = { name: gate.name, distance };
    }
    return best?.name ?? null;
  }

  /** Makes the ground, rocks and everything that people built solid. */
  addToPhysics(physics: PhysicsManager): void {
    if (!this.data) throw new Error('There is no world to add to physics yet');
    physics.addTerrain(this.data.heights);
    physics.addRocks({
      rocks: this.data.rocks,
      matrixOf: rockMatrix,
      pointsOf: createRockCollisionPoints,
    });
    physics.addStructures(collectSolids(this.data.plan, this.groundAt));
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

  /** Drawing that must happen before the picture itself: some clouds, and once the tree pictures. */
  prepare(renderer: WebGLRenderer, viewer: Vector3, frameSeconds: number): void {
    this.forest?.prepare(renderer);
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
    const { horizon } = this;
    if (!this.data || !this.preset || !horizon) return;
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

    const ground = this.heightAt(viewer.x, viewer.z);
    const height = ground === null ? Infinity : viewer.y - ground;
    const canopy = height < 8 ? this.siteAt(viewer.x, viewer.z).canopy : 0;
    this.lighting.update(frameSeconds, sun, moon, moonLit, viewer, height, viewDirection, canopy);
    this.sky.update(sun.y, this.lighting.isMoonlit ? { r: 0, g: 0, b: 0 } : this.lighting.mainLight.color);
    this.uniforms.uMotionTime.value = this.motionSeconds;
    this.uniforms.uCloudOffset.value.set(
      this.motionSeconds * CLOUD_DRIFT.x,
      this.motionSeconds * CLOUD_DRIFT.z,
    );

    const zoom = Math.tan((camera.fov * Math.PI) / 360) / Math.tan((70 * Math.PI) / 360);
    if (horizon.look(viewer) || this.freshParts) {
      this.terrain?.hideBehind(horizon);
      this.water?.hideBehind(horizon);
      this.freshParts = false;
    }
    this.terrain?.update(viewer, this.preset.terrainDetail, Math.min(1, zoom));
    this.grass?.update(camera, viewer, pictureHeight);
    this.rocks?.update(camera, viewer, camera.fov);
    this.water?.update(this.clock.paused ? 0 : frameSeconds);
    this.forest?.update(camera, viewer, zoom, horizon);
    this.uniforms.uLampPower.value = this.lampPower;
    this.structures?.update(camera, viewer, zoom, this.litWindows, this.clock.hourOfDay, horizon);
  }

  /** Street lamps are lit at dusk and put out after sunrise: 0 off, 1 fully lit. */
  private get lampPower(): number {
    const height = this.uniforms.uSunDirection.value.y;
    const t = Math.min(1, Math.max(0, (0.05 - height) / 0.12));
    return t * t * (3 - 2 * t);
  }

  /** Share of windows with a light behind them. Most people go to bed before midnight. */
  private get litWindows(): number {
    const hour = this.clock.hourOfDay;
    const awake =
      hour > 12 ? 1 - 0.93 * smoothstep(21.2, 24.6, hour) : hour < 3 ? 0.07 : 0.07 + 0.4 * smoothstep(4.5, 6.5, hour);
    return 0.68 * awake * this.lampPower;
  }

  /** 0 in daylight, 1 in deep night. */
  get nightAmount(): number {
    const t = Math.min(1, Math.max(0, (-this.sunHeight - 0.05) / 0.2));
    return t * t * (3 - 2 * t);
  }

  /** Height of the sun above the horizon: 1 straight overhead, negative below the horizon. */
  get sunHeight(): number {
    return this.uniforms.uSunDirection.value.y;
  }

  /** How densely trees cover a spot: 0 in the open, 1 in thick forest. */
  canopyAt(x: number, z: number): number {
    return this.siteAt(x, z).canopy;
  }

  heightAt(x: number, z: number): number | null {
    return this.data ? sampleHeight(this.data.heights, x, z) : null;
  }

  /** For placing buildings, which always stand inside the region. */
  private readonly groundAt = (x: number, z: number): number => this.heightAt(x, z) ?? 0;

  describeGround(x: number, z: number): GroundReport | null {
    if (!this.data) return null;
    const height = sampleHeight(this.data.heights, x, z);
    const slopeDegrees = sampleSlopeDegrees(this.data.heights, x, z);
    if (height === null || slopeDegrees === null) return null;
    // What covers the ground depends on the whole hillside, as it does in the ground shader.
    const hillside = sampleSlopeDegrees(this.data.heights, x, z, 14) ?? slopeDegrees;
    const site = this.siteAt(x, z);
    const waterDepth = Math.max(0, (this.waterLevelAt(x, z) ?? height) - height);
    site.dry = waterDepth > 0 ? -waterDepth : Math.max(0, site.dry);
    return {
      height,
      slopeDegrees,
      kind: classifyGround(height, hillside, this.flowAt(x, z), site),
      waterDepth,
    };
  }

  /** Height of the water surface at a spot, or null where there is no water. */
  waterLevelAt(x: number, z: number): number | null {
    return this.data ? sampleWaterLevel(this.data.waterLevels, x, z) : null;
  }

  /** Starts a ring on the water, as from a step or a swimming stroke. */
  disturbWater(x: number, z: number, strength: number): void {
    this.water?.addRipple(x, z, strength);
  }

  private siteAt(x: number, z: number): SiteDetails {
    const column = Math.round((x + REGION_SIZE / 2) / SAMPLE_SPACING);
    const row = Math.round((z + REGION_SIZE / 2) / SAMPLE_SPACING);
    const map = this.data?.siteMap;
    const o = (row * HEIGHTMAP_SIZE + column) * 4;
    if (!map || map[o] === undefined) return { dry: 100, road: -100, paving: -100, canopy: 0 };
    return {
      dry: map[o] === 255 ? 100 : (map[o] / 255 - 0.5) * WET_RANGE,
      road: (map[o + 1] / 255 - 0.5) * EDGE_RANGE,
      paving: (map[o + 2] / 255 - 0.5) * EDGE_RANGE,
      canopy: map[o + 3] / 255,
    };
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

  findStartingPlace(): StartingPlace {
    if (!this.data) throw new Error('There is no world to start in yet');
    return chooseStartingPlace(this.data.heights, this.data.plan);
  }
}
