import {
  Scene,
  Vector3,
  type DataArrayTexture,
  type Vector4,
  type DataTexture,
  type Material,
  type PerspectiveCamera,
  type WebGLRenderer,
} from 'three';
import { loadTownsfolk, type Townsfolk } from '../people/Figures';
import { Population } from '../people/town/Population';
import { FIGURES } from '../people/town/Residents';
import { planTownLife } from '../people/town/TownLife';
import { Clouds } from '../rendering/Clouds';
import { Crowd, createPoseTexture } from '../rendering/Crowd';
import { Forest } from '../rendering/Forest';
import { GrassField, ROOM_SLOTS } from '../rendering/GrassField';
import { Lighting } from '../rendering/Lighting';
import { MaterialLibrary, type DownloadProgress } from '../rendering/MaterialLibrary';
import type { QualityPreset } from '../rendering/QualityPresets';
import { RockField, rockMatrix } from '../rendering/RockField';
import { Sky } from '../rendering/Sky';
import { Structures } from '../rendering/Structures';
import { TitanDrawing } from '../rendering/TitanDrawing';
import { createTerrainMaterial, type MaterialTextures } from '../rendering/TerrainMaterial';
import { createWorldUniforms } from '../rendering/WorldShading';
import { loadTreeTexture } from '../rendering/TreeTextures';
import { WallHorizon } from '../rendering/WallHorizon';
import { Water } from '../rendering/Water';
import type { PhysicsManager } from '../physics/PhysicsManager';
import { TitanLand } from '../titans/TitanLand';
import { TitanSystem } from '../titans/TitanSystem';
import { moonDirection, moonIllumination, skyTurn, sunDirection } from '../simulation/Celestial';
import type { SimulationSystem } from '../simulation/SimulationManager';
import { SECONDS_PER_DAY, type SimulationClock } from '../simulation/SimulationClock';
import type { WorldStore } from '../storage/WorldStore';
import type { WorldData } from '../workers/protocol';
import { classifyGround, readSite, type GroundKind, type SiteDetails } from './GroundRules';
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
import { HousePlaces } from './HousePlaces';
import type { LandscapePlan } from './landscape/Landscape';
import { lightIndoors } from './structures/HouseInteriors';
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
  /** The figures of the townspeople and all their movements; loaded once. */
  private townsfolk: Promise<Townsfolk> | null = null;
  private poseTexture: DataTexture | null = null;
  private townspeople: Population | null = null;
  private crowd: Crowd | null = null;
  /** The figures of the Titans and their movements; loaded once. */
  private titanFolk: Promise<Townsfolk> | null = null;
  private titanPoses: DataTexture | null = null;
  private titanSystem: TitanSystem | null = null;
  private titanDrawing: TitanDrawing | null = null;
  private places: { plan: LandscapePlan; houses: HousePlaces } | null = null;
  private readonly roomPoint = new Vector3();
  /** Feet of the one for whom doors open, set by the engine; null opens none. */
  doorWalker: Vector3 | null = null;

  private readonly lastSun = new Vector3(0, 0, 0);
  /** The clock's count of jumps when the light last asked for, and the light shown, were calculated. */
  private askedJumps = -1;
  private shownJumps = -1;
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

  /** The people of the town, or null before there is a world. */
  get population(): Population | null {
    return this.townspeople;
  }

  get crowdCounts(): { drawn: number; detailed: number } {
    return this.crowd?.counts ?? { drawn: 0, detailed: 0 };
  }

  /** The Titans, or null before there is a world. */
  get titans(): TitanSystem | null {
    return this.titanSystem;
  }

  /** Where every house stands, or null before there is a world. */
  get houses(): HousePlaces | null {
    const plan = this.data?.plan;
    if (!plan) return null;
    if (this.places?.plan !== plan) {
      this.places = { plan, houses: new HousePlaces([...plan.townPlan.houses, ...plan.countryHouses]) };
    }
    return this.places.houses;
  }

  /** Houses drawn with their rooms and doors that open, by number. */
  get housesWithRooms(): readonly number[] {
    return this.structures?.housesWithRooms ?? [];
  }

  /** How far each door of a house is open, in radians. */
  doorAngles(house: number): readonly number[] {
    return this.structures?.doorAngles(house) ?? [];
  }

  /** Whether a point is inside the ground floor of a house. */
  isIndoors(x: number, y: number, z: number): boolean {
    return this.houses?.houseAround(x, y, z) != null;
  }

  /**
   * How a body at this point is lit, matching the walls around it: xyz the light of the
   * room's fire or lantern, w the share of the sky's light that gets in (1 outdoors).
   */
  roomLightOn(x: number, y: number, z: number, out: Vector4): Vector4 {
    out.set(0, 0, 0, 1);
    const houses = this.houses;
    const house = houses?.houseAround(x, y, z);
    if (!houses || !house) return out;
    const local = houses.toHouse(house, x, y, z);
    const { daylight, lamp } = lightIndoors(house.type, this.roomPoint.set(local.x, local.y, local.z));
    // The same as the structure shader's light indoors at night.
    const strength = this.uniforms.uLampPower.value * (0.35 + this.litWindows) * (0.02 + 1.2 * lamp * Math.sqrt(lamp));
    return out.set(0.04 * strength, 0.024 * strength, 0.011 * strength, daylight);
  }

  /** What a foot indoors stands on, for its sound; null outdoors. */
  floorAt(x: number, y: number, z: number): 'stone' | 'dirt' | null {
    return this.houses?.floorAt(x, y, z) ?? null;
  }

  /** Titans drawn in the last picture. */
  /** True inside the great wall, where the gear's gas bottle is filled quickly. */
  isInsideWalls(x: number, z: number): boolean {
    return this.titanSystem?.land.wall.isInside(x, z) ?? false;
  }

  get titansDrawn(): number {
    return this.titanDrawing?.count ?? 0;
  }

  /** Simulated motion: wind and clouds only move while the simulation runs, and so do people. */
  step(realSeconds: number, simulatedSeconds: number): void {
    this.motionSeconds += realSeconds * Math.min(8, Math.max(1, this.clock.timeScale));
    this.townspeople?.step(realSeconds, simulatedSeconds);
    this.titanSystem?.step(realSeconds, simulatedSeconds);
  }

  /** Generates a new world from a seed, replacing the current one. */
  async build(
    seed: string,
    preset: QualityPreset,
    onProgress: (fraction: number, stage: string) => void,
  ): Promise<void> {
    const now = { land: 0, stage: 'Opening your world', files: 1, download: '' };
    // Calculating how people move takes a few seconds; it goes on while the world opens.
    const townsfolk = (this.townsfolk ??= loadTownsfolk());
    townsfolk.catch(() => {
      this.townsfolk = null;
    });
    const titanFolk = (this.titanFolk ??= loadTownsfolk('titan'));
    titanFolk.catch(() => {
      this.titanFolk = null;
    });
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
    onProgress(0.97, 'Waking the townspeople');
    await this.settleTown(data, await townsfolk, preset);
    onProgress(0.98, 'Letting the Titans out');
    await this.releaseTitans(data, await titanFolk, preset);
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
    const folk = await this.townsfolk;
    if (folk && this.townspeople) await this.dressCrowd(folk, preset);
    const titanFolk = await this.titanFolk;
    if (titanFolk && this.titanSystem) await this.drawTitans(titanFolk, preset);
  }

  /** Plans where Titans can walk in this world, and puts the Titans of the day in the land. */
  private async releaseTitans(data: WorldData, folk: Townsfolk, preset: QualityPreset): Promise<void> {
    const land = new TitanLand(data, data.plan);
    const figures = folk.shapes.map(({ name, height, eyes, bones, elderly }, index) => {
      const neck = bones.find((bone) => bone.name === 'neck');
      if (!neck) throw new Error(`The Titan figure ${name} has no neck bone`);
      return { name, height, elderly, eyes: eyes.y, stride: folk.strides[index], neck: { y: neck.at.y, z: neck.at.z } };
    });
    const titans = new TitanSystem(land, figures, this.clock, data.seed);
    const people = this.townspeople;
    if (people) {
      people.dangerAt = (x, z) => titans.nearestTo(x, z);
      people.isSafe = (x, z) => land.wall.isInside(x, z);
      titans.bystanders = people.people;
    }
    this.titanSystem = titans;
    await this.drawTitans(folk, preset);
  }

  private async drawTitans(folk: Townsfolk, preset: QualityPreset): Promise<void> {
    this.titanPoses ??= createPoseTexture(folk.poses);
    const drawing = await TitanDrawing.create(folk.shapes, this.titanPoses, this.uniforms, preset);
    this.removeTitanDrawing();
    this.titanDrawing = drawing;
    this.scene.add(drawing.group);
  }

  private removeTitanDrawing(): void {
    if (!this.titanDrawing) return;
    this.scene.remove(this.titanDrawing.group);
    this.titanDrawing.dispose();
    this.titanDrawing = null;
  }

  /** Plans who lives in the town of this world, and puts everybody where the hour says. */
  private async settleTown(data: WorldData, folk: Townsfolk, preset: QualityPreset): Promise<void> {
    const life = planTownLife(data.plan, data, data.seed);
    const order = FIGURES.map((name) => folk.shapes.findIndex((shape) => shape.name === name));
    this.townspeople = new Population(life.residents, life.streets, this.groundAt, this.clock, (figure, running) =>
      (running ? folk.runStrides : folk.strides)[order[figure]],
    );
    await this.dressCrowd(folk, preset);
  }

  private async dressCrowd(folk: Townsfolk, preset: QualityPreset): Promise<void> {
    const people = this.townspeople?.people ?? [];
    const counts = FIGURES.map((_, figure) => people.filter(({ resident }) => resident.looks.figure === figure).length);
    this.poseTexture ??= createPoseTexture(folk.poses);
    const crowd = await Crowd.create(folk, this.poseTexture, this.uniforms, preset, counts);
    this.removeCrowd();
    this.crowd = crowd;
    this.scene.add(crowd.group);
  }

  private removeCrowd(): void {
    if (!this.crowd) return;
    this.scene.remove(this.crowd.group);
    this.crowd.dispose();
    this.crowd = null;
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
    const houses = this.houses;
    if (!houses) throw new Error('There are no houses to draw');
    this.structures = new Structures(this.uniforms, structureTextures, data.plan, this.groundAt, preset, houses);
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
    this.removeCrowd();
    this.townspeople = null;
    this.removeTitanDrawing();
    this.titanSystem = null;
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
    const jumps = this.clock.jumps;
    this.lastSun.set(state.sun.x, state.sun.y, state.sun.z);
    this.askedJumps = jumps;
    const result = await this.worker.updateEnvironment(state);
    this.lastEnvironmentMilliseconds = result.milliseconds;
    // When the clock was set meanwhile, this light is already old: show it briefly, and the
    // next frame asks for the right one.
    this.lighting.receive(result, this.clock.jumps === jumps ? blendSeconds : 0.2);
    this.shownJumps = jumps;
  }

  /**
   * False from the moment the clock is set by hand until light calculated for the new time
   * is shown. On a small computer that can take a few seconds.
   */
  get lightFollowsClock(): boolean {
    return this.shownJumps === this.clock.jumps;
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
    // After the clock was set by hand, the light does not wait for the last change to blend in.
    const setByHand = this.askedJumps !== this.clock.jumps;
    if (
      (moved > SUN_STEP_RADIANS || setByHand) &&
      (this.lighting.settled || setByHand) &&
      !this.worker.busyWithEnvironment
    ) {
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
    this.sky.update(
      sun.y,
      this.lighting.isMoonlit ? { r: 0, g: 0, b: 0 } : this.lighting.mainLight.color,
      skyTurn(this.clock.hourOfDay, this.clock.dayOfYear),
    );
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
    this.grass?.update(camera, viewer, pictureHeight, this.houses?.nearest(viewer.x, viewer.z, ROOM_SLOTS) ?? []);
    this.rocks?.update(camera, viewer, camera.fov);
    this.water?.update(this.clock.paused ? 0 : frameSeconds);
    this.forest?.update(camera, viewer, zoom, horizon);
    this.uniforms.uLampPower.value = this.lampPower;
    this.structures?.openDoors(this.clock.paused ? 0 : frameSeconds, this.doorWalker);
    this.structures?.update(camera, viewer, zoom, this.litWindows, this.clock.hourOfDay, horizon);
    if (this.townspeople) this.crowd?.update(this.townspeople.people, camera, viewer, horizon);
    if (this.titanSystem) this.titanDrawing?.update(this.titanSystem.titans, camera, viewer, horizon);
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
    return readSite(this.data?.siteMap, x, z);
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

  /** A place inside the walls, on the square in front of the hall, for somebody to wake up in. */
  findSafePlace(): { position: Vector3; yaw: number } | null {
    const plan = this.plan;
    if (!plan) return null;
    const { plaza, hall } = plan.townPlan;
    const away = Math.hypot(hall.x - plaza.x, hall.z - plaza.z) || 1;
    // Between the well and the market stalls.
    const x = plaza.x + ((hall.x - plaza.x) / away) * 10;
    const z = plaza.z + ((hall.z - plaza.z) / away) * 10;
    const ground = this.heightAt(x, z) ?? 0;
    // Looking across the square, past the well.
    return { position: new Vector3(x, ground + 0.05, z), yaw: Math.atan2(-(plaza.x - x), -(plaza.z - z)) };
  }

  findStartingPlace(): StartingPlace {
    if (!this.data) throw new Error('There is no world to start in yet');
    return chooseStartingPlace(this.data.heights, this.data.plan);
  }
}
