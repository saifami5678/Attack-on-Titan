import { Vector3 } from 'three';
import { SoundSystem, type SoundStatus } from '../audio/SoundSystem';
import { InputManager, type TapAction } from '../input/InputManager';
import { PhysicsManager, initialisePhysics } from '../physics/PhysicsManager';
import { PeopleBodies } from '../physics/PeopleBodies';
import { HouseRooms } from '../physics/HouseRooms';
import { TreeTrunks } from '../physics/TreeTrunks';
import type { Medium } from '../people/HumanMotion';
import { Embodiment, type Look } from '../player/Embodiment';
import { GrappleGear, LET_GO, type GearControls, type HookState } from '../player/GrappleGear';
import { createHookSearch, type HookSurroundings } from '../player/HookSearch';
import { BLADE_REACH, Knives } from '../player/Knives';
import { findLandingSpot } from '../player/LandingSpot';
import { ObserverController } from '../player/ObserverController';
import { PlayerController, type MoveIntent } from '../player/PlayerController';
import { ViewGlide } from '../player/ViewGlide';
import { AdaptiveResolution } from '../rendering/AdaptiveResolution';
import { CameraRig } from '../rendering/Camera';
import { GearDrawing } from '../rendering/GearDrawing';
import { QUALITY_PRESETS, type QualityPreset } from '../rendering/QualityPresets';
import { Renderer, type RenderStatistics } from '../rendering/Renderer';
import type { WorldStore } from '../storage/WorldStore';
import { SimulationClock } from '../simulation/SimulationClock';
import { SimulationManager } from '../simulation/SimulationManager';
import { regionAddressAt, type RegionAddress } from '../world/WorldCoordinates';
import { WorldManager } from '../world/WorldManager';
import { smoothstep } from '../world/Noise';
import {
  SETTING_RANGES,
  TIME_SCALE_STEPS,
  clamp,
  type Configuration,
  type GameSettings,
} from './Configuration';
import { EventBus } from './EventBus';
import { GameLoop, frameSpacing } from './GameLoop';
import { inspectAlong, type InspectionReport } from './Inspector';

export type AppMode = 'menu' | 'play' | 'observe';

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
  trees: { solid: number; total: number };
  solidRocks: number;
  solidBuildingParts: number;
  solidTrunks: number;
  /** Houses near the player whose ground floor can be walked into. */
  houseRooms: number;
  /** True while the view is inside a house. */
  indoors: boolean;
  generationMilliseconds: number;
  environmentMilliseconds: number;
  simulationSteps: number;
  /** Where the view is. */
  position: { x: number; y: number; z: number };
  /** Where the player's feet are, also while observing. */
  body: { x: number; y: number; z: number; facingDegrees: number; medium: Medium; waterDepth: number } | null;
  /** Height above the ground, or null outside the region. */
  clearance: number | null;
  address: RegionAddress;
  headingDegrees: number;
  speed: number;
  grounded: boolean;
  exposure: number;
  sound: SoundStatus;
  townspeople: {
    total: number;
    outside: number;
    walking: number;
    sheltered: number;
    drawn: number;
    detailed: number;
    solid: number;
  };
  titans: { present: number; following: number; nearest: number; drawn: number };
  /** True from the moment a Titan catches the player until they are awake again. */
  caught: boolean;
  /** The grapple gear: gas 0 to 1, each hook, and what a hook fired now would do. */
  gear: {
    gas: number;
    left: HookState;
    right: HookState;
    aim: 'holds' | 'slips' | 'out of reach';
    aimDistance: number;
    flying: boolean;
  };
}

/** Simulated start: a late-spring morning. */
const START_HOUR = 9.25;
const START_DAY_OF_YEAR = 52;
/** The person in the main menu stands this far ahead and to the right of the view. */
const PORTRAIT = { ahead: 3.3, aside: 1.05, height: 1.42 };
/** Hands off the controls. */
const STAND_STILL: MoveIntent = { strafe: 0, advance: 0, sprint: false };
/**
 * Seconds between pictures while the menu waits for new graphics or another person. Drawing
 * at full speed leaves a small computer so little time that loading takes several times longer.
 */
const WAITING_FRAME_SECONDS = 0.5;
/** The observer keeps this far above water. */
const ABOVE_WATER = 0.35;
/**
 * Seconds after a Titan catches the player: the picture is dark at `dark`, the player is
 * moved inside the walls at `move`, and the picture comes back from `wake` to `light`.
 */
const CATCH = { dark: 1.2, move: 1.4, wake: 2.2, light: 4.2 };
/** Seconds between checks of what a hook fired now would meet, for the mark in the middle of the view. */
const AIM_SECONDS = 0.1;
/**
 * Indoors the eyes get used to the dimmer light: the picture becomes this much brighter
 * again (1 doubles it). Coming in they adapt slowly, going out quickly, as eyes do.
 */
const INDOOR_BRIGHTENING = 1.8;
const ADAPT_IN = 1.2;
const ADAPT_OUT = 3;
/** Height of the shoulders above the feet, where a slash starts. */
const SHOULDERS = 1.4;
/** Degrees that the view widens at the highest speeds of the gear, so that speed is felt. */
const FLIGHT_WIDENING = 9;

/** Lets the browser show what has changed before something slow begins. */
const nextPicture = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 30));

/** Connects every system and decides what happens on each step and each frame. */
export class Engine {
  readonly events = new EventBus<EngineEvents>();
  readonly clock: SimulationClock;
  readonly simulation: SimulationManager;
  readonly rig = new CameraRig();
  /** Everything that is heard. It starts after the first click or key press. */
  readonly sound: SoundSystem;
  private readonly world: WorldManager;
  private readonly renderer: Renderer;
  private readonly input: InputManager;
  private readonly loop: GameLoop;
  private readonly observer = new ObserverController();
  private readonly body: Embodiment;
  private readonly glide = new ViewGlide();
  private readonly sharpness = new AdaptiveResolution();
  private physics: PhysicsManager | null = null;
  private trunks: TreeTrunks | null = null;
  private rooms: HouseRooms | null = null;
  /** How far the eyes have got used to the dim light indoors: 0 outdoors, 1 adapted. */
  private indoorEyes = 0;
  /** Townspeople near the player, made solid. */
  private people: PeopleBodies | null = null;
  private player: PlayerController | null = null;
  /** The player's grapple gear, and its wires as drawn. */
  private gear: GrappleGear | null = null;
  private knives: Knives | null = null;
  private readonly wires = new GearDrawing();
  private readonly reels = [new Vector3(), new Vector3()];
  private sinceAim = AIM_SECONDS;
  private aimed: { aim: EngineStatus['gear']['aim']; distance: number } = { aim: 'out of reach', distance: 0 };
  private widening = 0;

  private currentMode: AppMode = 'menu';
  private hasSession = false;
  private building = false;
  /** Changes of graphics quality and character, one after the other. */
  private pendingChange: Promise<void> = Promise.resolve();
  private changesWaiting = 0;
  /** New materials are being prepared. Drawing with them now would freeze the app until they are ready. */
  private preparing = false;

  private readonly eye = new Vector3(0, 300, 0);
  private menuSeconds = 0;
  private menuAnchor = new Vector3();
  private menuYaw = 0;

  private smoothedFrame = 1 / 60;
  private cpuMilliseconds = 0;
  private physicsMilliseconds = 0;
  /** Seconds since a Titan caught the player, or -1. */
  private caughtSeconds = -1;
  private readonly chipName: string;

  constructor(
    canvas: HTMLCanvasElement,
    private readonly configuration: Configuration,
    worlds: WorldStore | null = null,
  ) {
    const { settings } = configuration;
    this.clock = new SimulationClock({
      startHour: START_HOUR,
      startDayOfYear: START_DAY_OF_YEAR,
      realSecondsPerDay: settings.dayLengthMinutes * 60,
      timeScale: settings.timeScale,
    });
    this.simulation = new SimulationManager(this.clock);
    this.world = new WorldManager(this.clock, (error) => this.fail(error), worlds);
    this.simulation.addSystem(this.world);
    this.sound = new SoundSystem(configuration, this.world);
    this.body = new Embodiment(this.world, this.sound);

    this.renderer = new Renderer(canvas, () =>
      this.fail(new Error('The graphics chip was reset. Please reload the page.')),
    );
    this.chipName = this.renderer.graphicsChip;
    this.world.chipReadsPackedPictures = this.renderer.webgl.extensions.has('EXT_texture_compression_bptc');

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
    this.applyRenderSize();
    this.pacePictures();
    this.world.scene.add(this.wires.group);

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
    const { worldSeed: seed, character } = this.configuration.settings;
    try {
      await Promise.all([
        this.world.build(seed, this.preset, (fraction, stage) =>
          this.events.emit('buildProgress', { fraction, stage }),
        ),
        this.body.dress(character, this.preset),
      ]);
      this.events.emit('buildProgress', { fraction: 0.98, stage: 'Preparing the graphics chip' });
      // Starts now, because it goes on by itself while everything is made solid.
      const landReady = this.renderer.prepare(this.world.scene, this.rig.camera);
      await nextPicture();
      this.player?.dispose();
      this.physics?.dispose();
      this.physics = new PhysicsManager();
      this.world.addToPhysics(this.physics);
      this.trunks = new TreeTrunks(this.physics, this.world.treeIndex);
      const { houses } = this.world;
      this.rooms = houses ? new HouseRooms(this.physics, houses) : null;
      this.people = new PeopleBodies(this.physics);

      const start = this.world.findStartingPlace();
      this.player = new PlayerController(this.physics, start.position);
      // Titans are not in the physics world, but nobody goes through them.
      this.player.fend = (centres, radius, velocity, seconds) => this.world.titans?.fend(centres, radius, velocity, seconds);
      this.gear = new GrappleGear(
        createHookSearch(() => this.hookSurroundings),
        (x, z) => this.world.isInsideWalls(x, z),
      );
      this.gear.onShot = ({ head }) => this.sound.hookShot(head.x, head.y, head.z);
      this.gear.onBite = ({ target, grips }) =>
        this.sound.hookBite(target.x, target.y, target.z, grips, target.distanceTo(this.eye));
      this.knives = new Knives();
      this.knives.onSwing = () => {
        const feet = this.player?.position;
        if (feet) this.sound.knife('swish', feet.x, feet.y + SHOULDERS, feet.z);
      };
      this.knives.onStrike = () => this.strike();
      this.body.arm(this.knives);
      const { population } = this.world;
      if (population) {
        population.player = this.player.position;
        population.onFootstep = (person) => this.sound.footfall(new Vector3(person.x, person.y, person.z), person.speed, 0);
      }
      const { titans } = this.world;
      if (titans) {
        titans.onCatch = () => this.caught();
        titans.onFootstep = (titan, distance) => this.sound.titanStep(titan.x, titan.y, titan.z, titan.height, distance);
        // A falling Titan's knees, then its body, hit the ground: heavier than any step.
        titans.onFall = (titan, distance, part) =>
          this.sound.titanStep(titan.x, titan.y, titan.z, titan.height * (part === 'knees' ? 1.4 : 1.8), distance);
      }
      this.caughtSeconds = -1;
      this.trunks.update(start.position.x, start.position.z);
      this.rooms?.update(start.position.x, start.position.z);
      // The first step registers all solid objects so nothing can be fallen through.
      this.physics.step(1 / 60);
      this.rig.yaw = start.yaw;
      this.rig.pitch = 0.03;
      this.observer.teleport(start.position.clone().add(new Vector3(0, 26, 0)));
      // In the menu, the player stands a little turned aside and looks at the viewer.
      this.body.enter(this.physics, this.player, start.yaw + Math.PI - 0.5);
      await landReady;
      await this.renderer.prepare(this.world.scene, this.rig.camera);
      this.placeMenuView(start.position, start.yaw);
      this.menuYaw = start.yaw;
      this.menuSeconds = 0;
      this.glide.stop();
      this.hasSession = false;
      this.setMode('menu');
      this.events.emit('worldReady', { seed });
    } finally {
      this.building = false;
    }
    this.loop.start();
  }

  /** The view of the main menu: the player in front of the land they are about to explore. */
  private placeMenuView(feet: Vector3, yaw: number): void {
    const { ahead, aside, height } = PORTRAIT;
    const x = feet.x + Math.sin(yaw) * ahead - Math.cos(yaw) * aside;
    const z = feet.z + Math.cos(yaw) * ahead + Math.sin(yaw) * aside;
    const ground = this.world.heightAt(x, z) ?? feet.y;
    this.menuAnchor.set(x, Math.max(ground + 0.9, feet.y + height), z);
  }

  /**
   * Opens the menu, flies freely or returns to the player's body, which stays in the world
   * wherever it was left.
   */
  setMode(mode: AppMode): void {
    const previous = this.currentMode;
    if (mode !== 'menu' && !this.player) return;
    const fresh = !this.hasSession;
    if (mode === 'observe' && previous === 'play') {
      this.stepOutOfBody();
    } else if (mode === 'observe' && fresh) {
      this.rig.yaw = this.menuYaw;
      this.rig.pitch = -0.08;
    } else if (mode === 'play' && fresh) {
      this.rig.yaw = this.menuYaw;
      this.rig.pitch = -0.04;
      this.body.turnTo(this.menuYaw);
      this.body.resetCamera();
      this.glide.begin(this.eye, 1.3);
    } else if (mode === 'play' && previous === 'observe') {
      this.glideToBody();
    }
    if (mode !== 'menu') this.hasSession = true;
    this.currentMode = mode;
    // While playing, the right mouse button works the right hook; Z still zooms.
    this.input.rightButtonZooms = mode !== 'play';
    this.pacePictures();
    this.input.setEnabled(mode !== 'menu');
    this.events.emit('inspected', null);
    this.events.emit('modeChanged', { mode, hasSession: this.hasSession });
    if (mode !== 'menu') void this.input.capture();
  }

  /** Rises a little behind the body, so that the observer does not start inside its head. */
  private stepOutOfBody(): void {
    const from = this.eye.clone();
    const back = new Vector3(Math.sin(this.rig.yaw), 0.35, Math.cos(this.rig.yaw)).normalize();
    const reach = this.configuration.settings.view === 'first' ? 3.2 : 1.5;
    const clear = this.physics?.freeDistance(from, back, reach, 0.3, this.player?.bodyCollider) ?? 0;
    this.observer.teleport(from.clone().addScaledVector(back, clear));
    this.glide.begin(from, 0.7);
  }

  /** Flies the view from wherever it is to the player. */
  private glideToBody(): void {
    if (!this.player) return;
    const distance = this.eye.distanceTo(this.player.position);
    const level = clamp(this.rig.pitch, -0.16, 0.1);
    this.body.resetCamera();
    this.glide.begin(this.eye, 0.9 + Math.min(1.4, distance / 500), level - this.rig.pitch);
  }

  /** Puts the player where the observer is pointing, and looks through them from then on. */
  becomePlayer(): void {
    const { player, physics } = this;
    if (this.currentMode !== 'observe' || !player || !physics) return;
    const spot = findLandingSpot(this.world, physics, this.eye, this.rig.forward, player.bodyCollider);
    if (!spot) {
      this.events.emit('notice', 'There is no land there. Point at the ground inside the region.');
      return;
    }
    // Trees and rooms become solid only near the player, so do that before looking for room to stand.
    this.trunks?.update(spot.x, spot.z);
    this.rooms?.update(spot.x, spot.z);
    physics.step(1 / 60);
    player.teleport(physics.findRoom(spot, player.bodyCollider));
    this.gear?.stow();
    this.knives?.stop();
    this.body.moved(this.rig.yaw);
    this.setMode('play');
  }

  /** Switches between looking through the player's eyes and following behind them. */
  changeView(): void {
    const view = this.configuration.settings.view === 'first' ? 'third' : 'first';
    this.configuration.update({ view });
    this.events.emit('notice', view === 'first' ? 'First person' : 'Third person');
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
    if (changed.has('view') && this.currentMode === 'play') {
      this.body.resetCamera();
      this.glide.begin(this.eye, 0.45);
    }
    if (changed.has('character')) {
      this.queueChange(() => this.body.dress(settings.character, this.preset));
    }
    if (changed.has('quality')) {
      const { preset } = this;
      this.events.emit('notice', `Switching to ${preset.label}...`);
      this.queueChange(async () => {
        await this.world.changeQuality(preset);
        await this.body.dress(this.configuration.settings.character, preset);
        this.sharpness.reset();
        this.applyRenderSize();
        await this.preparePictures();
        this.events.emit('notice', `Graphics: ${preset.label}`);
      });
    } else if (changed.has('renderScale') || changed.has('automaticSharpness')) {
      this.sharpness.reset();
      this.applyRenderSize();
    }
    if (changed.has('frameLimit')) {
      this.pacePictures();
      this.sharpness.reset();
      this.applyRenderSize();
    }
  }

  /** The last picture stays on the screen until the new materials are ready. */
  private async preparePictures(): Promise<void> {
    this.preparing = true;
    try {
      await this.renderer.prepare(this.world.scene, this.rig.camera);
    } finally {
      this.preparing = false;
    }
  }

  /** Changes wait for each other, so quick repeated clicks are applied in order. */
  private queueChange(change: () => Promise<void>): void {
    this.changesWaiting += 1;
    this.pacePictures();
    this.pendingChange = this.pendingChange
      .then(change)
      .catch((error: unknown) => this.fail(error))
      .finally(() => {
        this.changesWaiting -= 1;
        this.pacePictures();
      });
  }

  /** Draws rarely while changes load behind the menu, and at the chosen frame rate at any other time. */
  private pacePictures(): void {
    const limit = this.configuration.settings.frameLimit ?? this.preset.frameLimit;
    const waiting = this.changesWaiting > 0 && this.currentMode === 'menu';
    this.loop.minimumFrameSeconds = waiting ? WAITING_FRAME_SECONDS : frameSpacing(limit);
    this.sharpness.budget = 1000 / limit;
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
      case 'becomePlayer':
        this.becomePlayer();
        break;
      case 'changeView':
        if (this.currentMode === 'play') this.changeView();
        break;
      case 'inspect':
        if (this.currentMode === 'observe') this.inspect();
        break;
      case 'slash':
        if (this.currentMode === 'play' && this.caughtSeconds < 0) this.knives?.slash();
        break;
    }
  }

  /**
   * The blade of a knife passes in front of the player, the way the view looks: it cuts the
   * back of a Titan's neck there, or glances off its body.
   */
  private strike(): void {
    const { player } = this;
    const { titans } = this.world;
    if (!player || !titans) return;
    const feet = player.position;
    const wielder = { x: feet.x, y: feet.y + SHOULDERS, z: feet.z };
    const look = this.rig.forward;
    const blade = { x: wielder.x + look.x * BLADE_REACH, y: wielder.y + look.y * BLADE_REACH, z: wielder.z + look.z * BLADE_REACH };
    const cut = titans.cut(blade, wielder);
    if (!cut) return;
    this.sound.knife(cut.neck ? 'cut' : 'glance', blade.x, blade.y, blade.z);
    const { titan } = cut;
    if (cut.felled) this.events.emit('notice', 'The Titan falls.');
    else if (cut.neck) this.events.emit('notice', `A cut to the back of the neck: ${titan.cuts} of ${titan.cutsNeeded}`);
    else this.events.emit('notice', 'The blade glances off. Only the back of the neck counts.');
  }

  /** Reports what the observer is pointing at. */
  inspect(): void {
    if (!this.physics) return;
    const report = inspectAlong(
      this.world,
      this.physics,
      this.eye,
      this.rig.forward,
      this.player?.bodyCollider,
    );
    this.events.emit('inspected', report);
    if (!report) {
      this.events.emit('notice', 'Nothing there to inspect. Aim at land inside the region.');
    }
  }

  /** What the hooks of the gear can meet. */
  private get hookSurroundings(): HookSurroundings | null {
    const { physics, player, world } = this;
    if (!physics) return null;
    return {
      physics,
      body: player?.bodyCollider,
      treeOnRay: (origin, direction, reach) => world.treeOnRay(origin, direction, reach),
      carrierOnRay: (origin, direction, reach) => {
        const seen = world.titans?.firstOnRay(origin, direction, reach, true);
        return seen ? { distance: seen.distance, carrier: seen.titan } : null;
      },
    };
  }

  /** The world holds still behind the menu once you have started exploring. */
  private get frozen(): boolean {
    return this.currentMode === 'menu' && this.hasSession;
  }

  private fixedUpdate(seconds: number): void {
    if (this.frozen) return;
    const { titans } = this.world;
    // Titans only see somebody who is being played, and not while that person is being carried off.
    if (titans) titans.player = this.currentMode === 'play' && this.caughtSeconds < 0 ? (this.player?.position ?? null) : null;
    this.simulation.step(seconds);
    // The player's body is part of the simulated world, so pausing holds it too.
    if (this.clock.paused || !this.player || !this.physics) return;
    this.advanceCatch(seconds);
    const started = performance.now();
    const { settings } = this.configuration;
    const playing = this.currentMode === 'play' && this.caughtSeconds < 0;
    const controls: GearControls = playing
      ? {
          left: this.input.isHeld('hookLeft'),
          right: this.input.isHeld('hookRight'),
          reel: this.input.isJumpHeld(),
          boost: this.input.isHeld('sprint'),
        }
      : LET_GO;
    this.gear?.step(seconds, controls, this.eye, this.rig.forward, this.player);
    this.knives?.step(seconds);
    // Left alone, the body stays behind and keeps standing or floating by itself.
    const intent: MoveIntent =
      this.currentMode === 'play' && this.caughtSeconds < 0
        ? {
            strafe: this.input.axis('left', 'right'),
            advance: this.input.axis('back', 'forward'),
            sprint: this.input.isHeld('sprint'),
            facesTravel: settings.view === 'third',
          }
        : STAND_STILL;
    const before = this.player.position;
    const water = this.world.waterLevelAt(before.x, before.z);
    const { population } = this.world;
    if (population) this.people?.update(population.people, before.x, before.z);
    this.player.step(seconds, intent, this.rig.yaw, settings, water, this.gear);
    this.physics.step(seconds);
    const { x, z } = this.player.position;
    this.trunks?.update(x, z);
    this.rooms?.update(x, z);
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
    this.followGear(seconds);
    const { population, titans } = this.world;
    if (population) Object.assign(population.viewer, { x: this.eye.x, y: this.eye.y, z: this.eye.z });
    if (titans) Object.assign(titans.viewer, { x: this.eye.x, y: this.eye.y, z: this.eye.z });
    const ground = this.world.heightAt(this.eye.x, this.eye.z);
    this.rig.setClearance(
      this.currentMode === 'observe' && ground !== null ? this.eye.y - ground : 1,
    );
    const indoors = this.world.isIndoors(this.eye.x, this.eye.y, this.eye.z) ? 1 : 0;
    const adapting = indoors > this.indoorEyes ? ADAPT_IN : ADAPT_OUT;
    this.indoorEyes += (indoors - this.indoorEyes) * (1 - Math.exp(-adapting * seconds));
    // Doors open for the player's body, as long as somebody plays it.
    this.world.doorWalker = this.currentMode === 'play' ? (this.player?.position ?? null) : null;
    this.world.update(
      seconds,
      this.rig.camera,
      this.eye,
      this.rig.forward,
      this.renderer.pictureHeight,
    );
    this.sound.update(seconds, {
      eye: this.eye,
      camera: this.rig.camera,
      worldRunning: !this.frozen && !this.clock.paused && !this.building,
      hour: this.clock.hourOfDay,
    });
    if (this.preparing) return;
    const { lighting, nightAmount } = this.world;
    this.renderer.render(
      this.world.scene,
      this.rig.camera,
      {
        // Eyes get used to a dim room by day; at night the room's own fire is the brightest light.
        exposure: lighting.exposure * (1 - this.blackout) * (1 + INDOOR_BRIGHTENING * this.indoorEyes * (1 - nightAmount)),
        night: nightAmount,
        // At night, too, the land would otherwise be lost against a moonlit sky.
        relief: Math.max(lighting.relief, nightAmount * 0.55),
      },
      (webgl) => this.world.prepare(webgl, this.eye, seconds),
    );
    this.cpuMilliseconds = this.cpuMilliseconds * 0.9 + (performance.now() - started) * 0.1;
  }

  private updateViewer(seconds: number, blend: number): void {
    const { settings } = this.configuration;
    // The body moves with the simulation, so it holds still whenever that does.
    const moving = this.frozen || this.clock.paused ? 0 : seconds;
    const between = this.clock.paused ? 1 : blend;
    if (this.currentMode === 'menu') {
      if (this.hasSession) {
        // Everything holds still, but somebody who was just chosen still has to take their pose.
        this.body.update(0, between, null, 'third');
        this.body.showTo(this.eye);
      } else {
        this.showMenuView(seconds, between);
      }
      this.rig.apply(this.eye);
      return;
    }

    const fieldOfView = this.observer.zoomedFieldOfView(
      seconds,
      this.input.isHeld('zoom'),
      settings.fieldOfView,
    );
    // At the gear's highest speeds the view widens a little, as speed feels.
    const flight = this.currentMode === 'play' && this.player?.flying ? smoothstep(14, 40, this.player.motion.length()) : 0;
    this.widening += (flight * FLIGHT_WIDENING - this.widening) * (1 - Math.exp(-2.5 * seconds));
    this.rig.setFieldOfView(fieldOfView + this.widening);
    // Zoomed in, the same hand movement turns the view less, keeping aim steady.
    const look = this.input.takeLook(
      settings.mouseSensitivity * (fieldOfView / settings.fieldOfView),
      settings.invertMouseY,
    );
    this.rig.turn(look.yaw, look.pitch);

    const wheel = this.input.takeWheel();
    if (this.currentMode === 'play') {
      if (wheel !== 0 && settings.view === 'third') {
        const { min, max } = SETTING_RANGES.cameraDistance;
        const cameraDistance = clamp(settings.cameraDistance * Math.pow(0.88, wheel), min, max);
        this.configuration.update({ cameraDistance });
      }
      const direction: Look = { yaw: this.rig.yaw, pitch: this.rig.pitch };
      this.body.update(moving, between, direction, settings.view);
      this.body.viewpoint(seconds, direction, this.configuration.settings, this.eye);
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
        (x, z) => this.lowestAt(x, z),
      );
      this.body.update(moving, between, null, 'third');
      this.eye.copy(this.observer.position);
    }
    if (this.glide.active) {
      this.rig.turn(0, this.glide.apply(seconds, this.eye));
      // The straight way may lead through a hill.
      this.eye.y = Math.max(this.eye.y, this.lowestAt(this.eye.x, this.eye.z) ?? -Infinity);
    }
    this.body.showTo(this.eye);
    this.rig.apply(this.eye);
  }

  /** Draws the wires, plays the gear's sounds and checks what the middle of the view points at. */
  private followGear(seconds: number): void {
    const { gear, player } = this;
    if (!gear || !player) return;
    const reels = [0, 1].map((side) => this.body.reelPosition(side as 0 | 1, this.reels[side]));
    this.wires.update(gear.hooks, reels);
    const playing = this.currentMode === 'play';
    this.sound.flight(gear.hiss, playing ? player.motion.length() : 0);
    this.sinceAim += seconds;
    if (!playing || this.sinceAim < AIM_SECONDS) return;
    this.sinceAim = 0;
    const aim = gear.aim(this.eye, this.rig.forward, player.position);
    this.aimed = { aim: !aim.reaches ? 'out of reach' : aim.grips ? 'holds' : 'slips', distance: aim.distance };
  }

  /** Behind the main menu: the person one is about to become, and the land behind them. */
  private showMenuView(seconds: number, between: number): void {
    this.menuSeconds += seconds;
    this.rig.yaw = this.menuYaw + Math.sin(this.menuSeconds * 0.09) * 0.02;
    this.rig.pitch = -0.02;
    this.eye.copy(this.menuAnchor);
    this.eye.x += Math.sin(this.menuSeconds * 0.11) * 0.07;
    this.eye.y += Math.sin(this.menuSeconds * 0.07) * 0.03;
    this.rig.setFieldOfView(58);
    const feet = this.player?.position ?? this.eye;
    const yaw = Math.atan2(feet.x - this.eye.x, feet.z - this.eye.z);
    this.body.update(seconds, between, { yaw, pitch: -0.02 }, 'third');
    this.body.showTo(this.eye);
  }

  /** A Titan's hand closed on the player. */
  private caught(): void {
    if (this.caughtSeconds >= 0 || this.currentMode !== 'play') return;
    this.caughtSeconds = 0;
    this.gear?.releaseAll();
  }

  /** How dark the picture is while the player is caught: 0 normal, 1 black. */
  private get blackout(): number {
    const t = this.caughtSeconds;
    if (t < 0) return 0;
    return smoothstep(0, CATCH.dark, t) * (1 - smoothstep(CATCH.wake, CATCH.light, t));
  }

  /** The picture fades out; in the dark, the player is moved to safety; then it fades back in. */
  private advanceCatch(seconds: number): void {
    if (this.caughtSeconds < 0) return;
    const before = this.caughtSeconds;
    this.caughtSeconds += seconds;
    if (before < CATCH.move && this.caughtSeconds >= CATCH.move) this.wakeUpSafe();
    if (this.caughtSeconds >= CATCH.light) this.caughtSeconds = -1;
  }

  private wakeUpSafe(): void {
    const { player, physics } = this;
    const place = this.world.findSafePlace();
    if (!player || !physics || !place) return;
    this.trunks?.update(place.position.x, place.position.z);
    this.rooms?.update(place.position.x, place.position.z);
    player.teleport(physics.findRoom(place.position, player.bodyCollider));
    this.gear?.stow();
    this.knives?.stop();
    this.gear?.refill();
    this.rig.yaw = place.yaw;
    this.rig.pitch = 0;
    this.body.moved(place.yaw);
    this.body.resetCamera();
    this.world.titans?.forget(30);
    this.events.emit('notice', 'A Titan caught you. You wake up safe inside the walls.');
  }

  /** The lowest the view may go: just above the ground, or above the water. */
  private lowestAt(x: number, z: number): number | null {
    const ground = this.world.heightAt(x, z);
    if (ground === null) return null;
    const water = this.world.waterLevelAt(x, z);
    return water === null ? ground + 0.2 : Math.max(ground + 0.2, water + ABOVE_WATER);
  }

  private get bodyStatus(): EngineStatus['body'] {
    if (!this.player) return null;
    const { position, medium, waterDepth } = this.player;
    const facingDegrees = (((-this.body.yaw * 180) / Math.PI) % 360 + 360) % 360;
    return { x: position.x, y: position.y, z: position.z, facingDegrees, medium, waterDepth };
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
      trees: this.world.treeCounts,
      solidRocks: this.physics?.solidRocks ?? 0,
      solidBuildingParts: this.physics?.solidBuildingParts ?? 0,
      solidTrunks: this.trunks?.count ?? 0,
      houseRooms: this.rooms?.count ?? 0,
      indoors: this.world.isIndoors(this.eye.x, this.eye.y, this.eye.z),
      generationMilliseconds: this.world.generationMilliseconds,
      environmentMilliseconds: this.world.environmentMilliseconds,
      simulationSteps: this.simulation.stepCount,
      position: { x: this.eye.x, y: this.eye.y, z: this.eye.z },
      body: this.bodyStatus,
      clearance: ground === null ? null : this.eye.y - ground,
      address: regionAddressAt(this.eye.x, this.eye.z),
      headingDegrees: this.rig.headingDegrees,
      speed: this.currentMode === 'play' ? (this.player?.speed ?? 0) : this.observer.speed,
      grounded: this.player?.grounded ?? false,
      exposure: this.world.lighting.exposure,
      sound: this.sound.status,
      townspeople: {
        ...(this.world.population?.report ?? { total: 0, outside: 0, walking: 0, sheltered: 0 }),
        ...this.world.crowdCounts,
        solid: this.people?.count ?? 0,
      },
      titans: {
        ...(this.world.titans?.report ?? { present: 0, following: 0, nearest: Infinity }),
        drawn: this.world.titansDrawn,
      },
      caught: this.caughtSeconds >= 0,
      gear: {
        gas: this.gear?.gas ?? 0,
        left: this.gear?.hooks[0].state ?? 'stowed',
        right: this.gear?.hooks[1].state ?? 'stowed',
        aim: this.aimed.aim,
        aimDistance: this.aimed.distance,
        flying: this.player?.flying ?? false,
      },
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
