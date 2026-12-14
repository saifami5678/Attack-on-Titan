import { Vector3 } from 'three';
import { InputManager, type TapAction } from '../input/InputManager';
import { PhysicsManager, initialisePhysics } from '../physics/PhysicsManager';
import { ObserverController } from '../player/ObserverController';
import { EYE_HEIGHT, PlayerController } from '../player/PlayerController';
import { AdaptiveResolution } from '../rendering/AdaptiveResolution';
import { CameraRig } from '../rendering/Camera';
import { QUALITY_PRESETS, type QualityPreset } from '../rendering/QualityPresets';
import { Renderer, type RenderStatistics } from '../rendering/Renderer';
import { SimulationClock } from '../simulation/SimulationClock';
import { SimulationManager } from '../simulation/SimulationManager';
import type { GroundKind } from '../world/GroundRules';
import { REGION_SIZE, regionAddressAt, type RegionAddress } from '../world/WorldCoordinates';
import { WorldManager } from '../world/WorldManager';
import {
  TIME_SCALE_STEPS,
  type Configuration,
  type GameSettings,
} from './Configuration';
import { EventBus } from './EventBus';
import { GameLoop } from './GameLoop';

export type AppMode = 'menu' | 'play' | 'observe';

export interface InspectionReport {
  object: 'ground' | 'rock';
  x: number;
  z: number;
  height: number;
  distance: number;
  slopeDegrees: number | null;
  kind: GroundKind | null;
  address: RegionAddress;
}

export interface EngineEvents {
  modeChanged: { mode: AppMode; hasSession: boolean };
  buildProgress: { fraction: number; stage: string };
  worldReady: { seed: string };
  captureChanged: boolean;
  inspected: InspectionReport | null;
  toggleInterface: undefined;
  notice: string;
  failed: string;
}

export interface EngineStatus {
  mode: AppMode;
  framesPerSecond: number;
  frameMilliseconds: number;
  cpuMilliseconds: number;
  physicsMilliseconds: number;
  render: RenderStatistics;
  graphicsChip: string;
  terrainLevels: number[];
  rocks: { visible: number; total: number };
  solidRocks: number;
  generationMilliseconds: number;
  environmentMilliseconds: number;
  simulationSteps: number;
  position: { x: number; y: number; z: number };
  /** Height above the ground, or null outside the region. */
  clearance: number | null;
  address: RegionAddress;
  headingDegrees: number;
  speed: number;
  grounded: boolean;
  exposure: number;
}

/** Simulated start: a late-spring morning. */
const START_HOUR = 9.25;
const START_DAY_OF_YEAR = 52;
/** How far the observer's inspection tool can reach. */
const INSPECT_RANGE = 6000;

/** Connects every system and decides what happens on each step and each frame. */
export class Engine {
  readonly events = new EventBus<EngineEvents>();
  readonly clock: SimulationClock;
  readonly simulation: SimulationManager;
  readonly rig = new CameraRig();
  private readonly world: WorldManager;
  private readonly renderer: Renderer;
  private readonly input: InputManager;
  private readonly loop: GameLoop;
  private readonly observer = new ObserverController();
  private readonly sharpness = new AdaptiveResolution();
  private physics: PhysicsManager | null = null;
  private player: PlayerController | null = null;

  private currentMode: AppMode = 'menu';
  private hasSession = false;
  private building = false;
  private qualityChange: Promise<void> = Promise.resolve();

  private readonly eye = new Vector3(0, 300, 0);
  private menuSeconds = 0;
  private menuAnchor = new Vector3();
  private menuYaw = 0;

  private smoothedFrame = 1 / 60;
  private cpuMilliseconds = 0;
  private physicsMilliseconds = 0;
  private readonly chipName: string;

  constructor(
    canvas: HTMLCanvasElement,
    private readonly configuration: Configuration,
  ) {
    const { settings } = configuration;
    this.clock = new SimulationClock({
      startHour: START_HOUR,
      startDayOfYear: START_DAY_OF_YEAR,
      realSecondsPerDay: settings.dayLengthMinutes * 60,
      timeScale: settings.timeScale,
    });
    this.simulation = new SimulationManager(this.clock);
    this.world = new WorldManager(this.clock, (error) => this.fail(error));
    this.simulation.addSystem(this.world);

    this.renderer = new Renderer(canvas, () =>
      this.fail(new Error('The graphics chip was reset. Please reload the page.')),
    );
    this.chipName = this.renderer.graphicsChip;
    this.applyRenderSize();

    this.input = new InputManager(
      canvas,
      (action) => this.handleTap(action),
      (captured) => this.events.emit('captureChanged', captured),
    );
    this.loop = new GameLoop({
      fixedUpdate: (seconds) => this.fixedUpdate(seconds),
      frameUpdate: (seconds, blend) => this.frameUpdate(seconds, blend),
      onError: (error) => this.fail(error),
    });

    configuration.onChange((next, changed) => this.applySettings(next, changed));
    window.addEventListener('resize', () => {
      this.renderer.resize();
      this.rig.setAspect(this.renderer.aspect);
    });
  }

  get mode(): AppMode {
    return this.currentMode;
  }

  private get preset(): QualityPreset {
    return QUALITY_PRESETS[this.configuration.settings.quality];
  }

  private applyRenderSize(): void {
    const { renderScale } = this.configuration.settings;
    const scale = (renderScale ?? this.preset.renderScale) * this.sharpness.factor;
    this.renderer.applyQuality(this.preset, scale);
    this.rig.setAspect(this.renderer.aspect);
  }

  async start(): Promise<void> {
    await initialisePhysics();
    await this.buildWorld();
    this.loop.start();
  }

  /** Generates the world for the current seed and resets positions. */
  async buildWorld(): Promise<void> {
    if (this.building) return;
    this.building = true;
    this.loop.stop();
    const seed = this.configuration.settings.worldSeed;
    try {
      await this.world.build(seed, this.preset, (fraction, stage) =>
        this.events.emit('buildProgress', { fraction, stage }),
      );
      this.player?.dispose();
      this.physics?.dispose();
      this.physics = new PhysicsManager();
      this.world.addToPhysics(this.physics);

      const start = this.world.findStartingPlace();
      this.player = new PlayerController(this.physics, start.position);
      // The first step registers all solid objects so nothing can be fallen through.
      this.physics.step(1 / 60);
      this.rig.yaw = start.yaw;
      this.rig.pitch = 0.03;
      this.observer.teleport(start.position.clone().add(new Vector3(0, 26, 0)));
      this.menuAnchor = start.position.clone();
      this.menuYaw = start.yaw;
      this.menuSeconds = 0;
      this.hasSession = false;
      this.setMode('menu');
      this.events.emit('worldReady', { seed });
    } finally {
      this.building = false;
    }
    this.loop.start();
  }

  setMode(mode: AppMode): void {
    const previous = this.currentMode;
    if (mode !== 'menu' && !this.player) return;
    if (mode === 'observe' && previous === 'play') {
      this.observer.teleport(this.eye.clone());
    } else if (mode === 'observe' && !this.hasSession) {
      this.rig.yaw = this.menuYaw;
      this.rig.pitch = -0.08;
    } else if (mode === 'play' && previous === 'observe') {
      this.placePlayerBelowObserver();
    } else if (mode === 'play' && !this.hasSession) {
      this.rig.yaw = this.menuYaw;
      this.rig.pitch = 0.03;
    }
    if (mode !== 'menu') this.hasSession = true;
    this.currentMode = mode;
    this.input.setEnabled(mode !== 'menu');
    this.events.emit('inspected', null);
    this.events.emit('modeChanged', { mode, hasSession: this.hasSession });
    if (mode !== 'menu') void this.input.capture();
  }

  private placePlayerBelowObserver(): void {
    const { position } = this.observer;
    const limit = REGION_SIZE / 2 - 20;
    const x = Math.min(limit, Math.max(-limit, position.x));
    const z = Math.min(limit, Math.max(-limit, position.z));
    const ground = this.world.heightAt(x, z);
    if (ground === null || !this.player || !this.physics) return;
    // Look for a rock underneath too, so the player lands on it and not inside it.
    const from = new Vector3(x, Math.max(position.y, ground + 12), z);
    const hit = this.physics.castRay(from, new Vector3(0, -1, 0), 4000, this.player.bodyCollider);
    this.player.teleport(new Vector3(x, (hit ? hit.point.y : ground) + 0.05, z));
  }

  togglePause(): void {
    this.setPaused(!this.clock.paused);
  }

  setPaused(paused: boolean): void {
    this.clock.setPaused(paused);
  }

  /** Moves one notch along the list of simulation speeds. */
  changeTimeScale(direction: 1 | -1): void {
    const current = this.configuration.settings.timeScale;
    const steps = TIME_SCALE_STEPS;
    const next =
      direction > 0
        ? steps.find((step) => step > current + 1e-6)
        : [...steps].reverse().find((step) => step < current - 1e-6);
    if (next !== undefined) this.configuration.update({ timeScale: next });
  }

  private applySettings(
    settings: Readonly<GameSettings>,
    changed: ReadonlySet<keyof GameSettings>,
  ): void {
    if (changed.has('timeScale')) this.clock.setTimeScale(settings.timeScale);
    if (changed.has('dayLengthMinutes')) {
      this.clock.setRealSecondsPerDay(settings.dayLengthMinutes * 60);
    }
    if (changed.has('quality')) {
      const preset = this.preset;
      this.events.emit('notice', `Switching to ${preset.label}...`);
      // Changes queue up, so quick repeated clicks are applied in order.
      this.qualityChange = this.qualityChange
        .then(() => this.world.changeQuality(preset))
        .then(() => {
          this.sharpness.reset();
          this.applyRenderSize();
          this.events.emit('notice', `Graphics: ${preset.label}`);
        })
        .catch((error: unknown) => this.fail(error));
    } else if (changed.has('renderScale') || changed.has('automaticSharpness')) {
      this.sharpness.reset();
      this.applyRenderSize();
    }
  }

  private handleTap(action: TapAction): void {
    const { settings } = this.configuration;
    switch (action) {
      case 'jump':
        if (this.currentMode === 'play') this.player?.pressJump();
        break;
      case 'pause':
        this.togglePause();
        break;
      case 'slower':
        this.changeTimeScale(-1);
        break;
      case 'faster':
        this.changeTimeScale(1);
        break;
      case 'debug':
        this.configuration.update({ showDebugPanel: !settings.showDebugPanel });
        break;
      case 'hideInterface':
        this.events.emit('toggleInterface', undefined);
        break;
      case 'menu':
        this.setMode('menu');
        break;
      case 'switchMode':
        this.setMode(this.currentMode === 'play' ? 'observe' : 'play');
        break;
      case 'inspect':
        if (this.currentMode === 'observe') this.inspect();
        break;
    }
  }

  /** Reports what the observer is pointing at. */
  inspect(): void {
    if (!this.physics) return;
    const hit = this.physics.castRay(
      this.eye,
      this.rig.forward,
      INSPECT_RANGE,
      this.player?.bodyCollider,
    );
    if (!hit) {
      this.events.emit('inspected', null);
      this.events.emit('notice', 'Nothing there to inspect. Aim at land inside the region.');
      return;
    }
    const ground = this.world.describeGround(hit.point.x, hit.point.z);
    this.events.emit('inspected', {
      object: hit.isGround ? 'ground' : 'rock',
      x: hit.point.x,
      z: hit.point.z,
      height: hit.point.y,
      distance: hit.distance,
      slopeDegrees: ground?.slopeDegrees ?? null,
      kind: ground?.kind ?? null,
      address: regionAddressAt(hit.point.x, hit.point.z),
    });
  }

  /** The world holds still behind the menu once you have started exploring. */
  private get frozen(): boolean {
    return this.currentMode === 'menu' && this.hasSession;
  }

  private fixedUpdate(seconds: number): void {
    if (this.frozen) return;
    this.simulation.step(seconds);
    // The player's body is part of the simulated world, so pausing holds it too.
    if (this.currentMode !== 'play' || this.clock.paused || !this.player || !this.physics) return;
    const started = performance.now();
    const { settings } = this.configuration;
    this.player.step(
      seconds,
      {
        strafe: this.input.axis('left', 'right'),
        advance: this.input.axis('back', 'forward'),
        sprint: this.input.isHeld('sprint'),
      },
      this.rig.yaw,
      settings,
    );
    this.physics.step(seconds);
    const { x, z } = this.player.position;
    this.player.keepAbove(this.world.heightAt(x, z));
    this.physicsMilliseconds =
      this.physicsMilliseconds * 0.95 + (performance.now() - started) * 0.05;
  }

  private frameUpdate(frameSeconds: number, blend: number): void {
    const started = performance.now();
    const seconds = Math.min(frameSeconds, 0.1);
    if (frameSeconds > 0) this.smoothedFrame += (frameSeconds - this.smoothedFrame) * 0.08;

    if (
      this.configuration.settings.automaticSharpness &&
      this.sharpness.update(seconds, this.renderer.statistics.gpuMilliseconds)
    ) {
      this.applyRenderSize();
    }
    this.updateViewer(seconds, blend);
    const ground = this.world.heightAt(this.eye.x, this.eye.z);
    this.rig.setClearance(
      this.currentMode === 'observe' && ground !== null ? this.eye.y - ground : 1,
    );
    this.world.update(
      seconds,
      this.rig.camera,
      this.eye,
      this.rig.forward,
      this.renderer.pictureHeight,
    );
    const { lighting, nightAmount } = this.world;
    this.renderer.render(
      this.world.scene,
      this.rig.camera,
      {
        exposure: lighting.exposure,
        night: nightAmount,
        // At night, too, the land would otherwise be lost against a moonlit sky.
        relief: Math.max(lighting.relief, nightAmount * 0.55),
      },
      (webgl) => this.world.paintClouds(webgl, this.eye, seconds),
    );
    this.cpuMilliseconds = this.cpuMilliseconds * 0.9 + (performance.now() - started) * 0.1;
  }

  private updateViewer(seconds: number, blend: number): void {
    const { settings } = this.configuration;
    if (this.currentMode === 'menu') {
      if (!this.hasSession) {
        // A slow drift over the starting valley behind the main menu.
        this.menuSeconds += seconds;
        this.rig.yaw = this.menuYaw + Math.sin(this.menuSeconds * 0.035) * 0.22;
        this.rig.pitch = 0.015;
        this.eye.copy(this.menuAnchor);
        this.eye.x += Math.sin(this.menuSeconds * 0.05) * 5;
        this.eye.y += EYE_HEIGHT + 1.1;
        this.rig.setFieldOfView(58);
      }
      this.rig.apply(this.eye);
      return;
    }

    const fieldOfView = this.observer.zoomedFieldOfView(
      seconds,
      this.input.isHeld('zoom'),
      settings.fieldOfView,
    );
    this.rig.setFieldOfView(fieldOfView);
    // Zoomed in, the same hand movement turns the view less, keeping aim steady.
    const look = this.input.takeLook(
      settings.mouseSensitivity * (fieldOfView / settings.fieldOfView),
      settings.invertMouseY,
    );
    this.rig.turn(look.yaw, look.pitch);

    const wheel = this.input.takeWheel();
    if (this.currentMode === 'play' && this.player) {
      this.player.eyePosition(this.clock.paused ? 1 : blend, seconds, settings.headBob, this.eye);
    } else {
      if (wheel !== 0) {
        const observerSpeed = ObserverController.adjustSpeed(settings.observerSpeed, wheel);
        this.configuration.update({ observerSpeed });
        this.events.emit('notice', `Flight speed ${observerSpeed.toFixed(observerSpeed < 10 ? 1 : 0)} m/s`);
      }
      this.observer.update(
        seconds,
        {
          strafe: this.input.axis('left', 'right'),
          advance: this.input.axis('back', 'forward'),
          rise: Math.max(
            -1,
            Math.min(1, this.input.axis('down', 'up') + Number(this.input.isJumpHeld())),
          ),
          sprint: this.input.isHeld('sprint'),
        },
        this.rig.yaw,
        this.rig.pitch,
        this.configuration.settings.observerSpeed,
        (x, z) => this.world.heightAt(x, z),
      );
      this.eye.copy(this.observer.position);
    }
    this.rig.apply(this.eye);
  }

  get status(): EngineStatus {
    const ground = this.world.heightAt(this.eye.x, this.eye.z);
    return {
      mode: this.currentMode,
      framesPerSecond: 1 / Math.max(1e-4, this.smoothedFrame),
      frameMilliseconds: this.smoothedFrame * 1000,
      cpuMilliseconds: this.cpuMilliseconds,
      physicsMilliseconds: this.physicsMilliseconds,
      render: this.renderer.statistics,
      graphicsChip: this.chipName,
      terrainLevels: this.world.terrainLevelCounts,
      rocks: this.world.rockCounts,
      solidRocks: this.physics?.solidRocks ?? 0,
      generationMilliseconds: this.world.generationMilliseconds,
      environmentMilliseconds: this.world.environmentMilliseconds,
      simulationSteps: this.simulation.stepCount,
      position: { x: this.eye.x, y: this.eye.y, z: this.eye.z },
      clearance: ground === null ? null : this.eye.y - ground,
      address: regionAddressAt(this.eye.x, this.eye.z),
      headingDegrees: this.rig.headingDegrees,
      speed: this.currentMode === 'play' ? (this.player?.speed ?? 0) : this.observer.speed,
      grounded: this.player?.grounded ?? false,
      exposure: this.world.lighting.exposure,
    };
  }

  captureMouse(): void {
    void this.input.capture();
  }

  private fail(error: unknown): void {
    console.error(error);
    this.loop.stop();
    this.events.emit('failed', error instanceof Error ? error.message : String(error));
  }
}
