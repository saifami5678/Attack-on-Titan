/**
 * Everything that is heard: wind, birds, crickets and owls, the river, the streams and the
 * lake, footsteps and splashes, and calm music with its own volume.
 *
 * Browsers only allow sound after the person has clicked or pressed a key, so nothing is
 * created or loaded before that. World sounds hold still with the world (paused, or behind
 * the menu); the music goes on.
 */
import { AudioListener, type Camera, type Vector3 } from 'three';
import type { Configuration, GameSettings } from '../core/Configuration';
import type { LandscapePlan } from '../world/landscape/Landscape';
import type { GroundReport } from '../world/WorldManager';
import { SeededRandom, hashText } from '../world/WorldSeed';
import { MusicPlayer, type MusicState } from './MusicPlayer';
import {
  AMBIENCE,
  DAY_BIRDS,
  FOOTSTEPS,
  NIGHT_BIRDS,
  SPLASHES,
  SoundLibrary,
  type AmbienceName,
  type Recording,
} from './SoundLibrary';
import {
  airCutoff,
  animalActivity,
  gustAt,
  hearSpread,
  pickOther,
  smoothstep,
  stepLoudness,
  stepSoundFor,
  windStrength,
  type SoundPoint,
  type StepSound,
} from './SoundMath';
import { hookBiteSamples, hookShotSamples } from './GearSounds';
import { knifeSamples, type KnifeSound } from './KnifeSounds';
import { titanStepSamples } from './TitanSteps';
import { LoopVoice, playOnce, type LoopOptions } from './Voices';
import { planWaterSounds, type WaterSoundMap } from './WaterSounds';
import { Wind, createNoise } from './Wind';

/** What the sounds need to know about the world. */
export interface SoundWorld {
  readonly plan: LandscapePlan | null;
  /** 0 in daylight, 1 in deep night. */
  readonly nightAmount: number;
  /** Height of the sun above the horizon: 1 overhead, negative at night. */
  readonly sunHeight: number;
  heightAt(x: number, z: number): number | null;
  waterLevelAt(x: number, z: number): number | null;
  /** 0 in the open, 1 under dense trees. */
  canopyAt(x: number, z: number): number;
  describeGround(x: number, z: number): GroundReport | null;
  /** Whether a point is inside a house, where the weather and animals are heard muffled. */
  isIndoors?(x: number, y: number, z: number): boolean;
  /** What a foot indoors stands on, or null outdoors. */
  floorAt?(x: number, y: number, z: number): StepSound | null;
}

/** Where and how the world is heard in this frame. */
export interface Hearing {
  /** Where the ears are. */
  eye: Vector3;
  /** Which way they face. */
  camera: Camera;
  /** False while the world holds still: paused, or waiting behind the menu. */
  worldRunning: boolean;
  hour: number;
}

export type SoundState = 'waiting for a click' | 'running' | 'suspended' | 'not available';

export interface SoundStatus {
  state: SoundState;
  /** Recordings loaded and prepared, out of `expected`. */
  loaded: number;
  expected: number;
  failed: readonly string[];
  /** Loudness each continuous sound is heading for. */
  levels: Record<string, number>;
  footsteps: number;
  lastStep: StepSound | 'water' | null;
  splashes: number;
  birdCalls: number;
  titanSteps: number;
  /** Hooks of the grapple gear fired, and hooks that arrived. */
  hookShots: number;
  hookBites: number;
  /** Slashes of the knives heard, and cuts and glances. */
  knifeSounds: number;
  music: { state: MusicState; piece: string | null; silenceLeft: number; problems: readonly string[] };
}

/** Seconds between the checks of what is around the listener. */
const SURVEY_SECONDS = 0.2;
/** How far each kind of water is heard, in metres. */
const REACH = { river: 320, rush: 190, shore: 260 };
/** Loudness of each water voice right beside it. */
const WATER_LEVEL = { river: 0.5, rush: 0.55, shore: 0.5 };

const AMBIENCE_OPTIONS: Record<AmbienceName, LoopOptions> = {
  dawnChorus: {},
  leaves: {},
  crickets: {},
  stream: { positional: true, filtered: true },
  lake: { positional: true, filtered: true },
  river: { positional: true, filtered: true },
};

export class SoundSystem {
  private listener: AudioListener | null = null;
  private context: AudioContext | null = null;
  private library: SoundLibrary | null = null;
  private worldBus: GainNode | null = null;
  private musicBus: GainNode | null = null;
  private analyser: AnalyserNode | null = null;
  private wind: Wind | null = null;
  private music: MusicPlayer | null = null;
  private readonly loops: Partial<Record<AmbienceName, LoopVoice>> = {};
  private readonly steps: Partial<Record<StepSound, AudioBuffer[]>> = {};
  private splashSounds: AudioBuffer[] = [];
  /** Footfalls of Titans, made in code. */
  private titanThuds: AudioBuffer[] = [];
  private hookShots: AudioBuffer[] = [];
  private hookBites: AudioBuffer[] = [];
  private swishes: AudioBuffer[] = [];
  private knifeHits: Partial<Record<KnifeSound, AudioBuffer>> = {};
  /** Gas streaming from the gear, and air rushing past the ears at speed. */
  private gas: LoopVoice | null = null;
  private rush: LoopVoice | null = null;
  private dayBirds: AudioBuffer[] = [];
  private nightBirds: { owl?: AudioBuffer; poorwill?: AudioBuffer } = {};
  private expected = 0;
  private unavailable: string | null = null;

  private water: WaterSoundMap | null = null;
  private waterFor: LandscapePlan | null = null;
  private readonly random = new SeededRandom(hashText('sounds/variety'));
  private readonly lastPick = new Map<string, number>();
  private seconds = 0;
  private sinceSurvey = SURVEY_SECONDS;
  private untilBird = 3;
  private worldLevel = -1;
  private hidden = false;

  private footstepCount = 0;
  private splashCount = 0;
  private birdCount = 0;
  private titanStepCount = 0;
  private hookShotCount = 0;
  private hookBiteCount = 0;
  private knifeCount = 0;
  private lastStep: SoundStatus['lastStep'] = null;

  constructor(
    private readonly configuration: Configuration,
    private readonly world: SoundWorld,
  ) {
    window.addEventListener('pointerdown', this.unlock, { capture: true });
    window.addEventListener('keydown', this.unlock, { capture: true });
    document.addEventListener('visibilitychange', () => this.followVisibility());
    configuration.onChange((settings, changed) => {
      if (changed.has('musicVolume') || changed.has('soundVolume')) this.applyVolumes(settings);
    });
  }

  /** Creates the sound only now: browsers allow it after a click or a key press. */
  private readonly unlock = (event: Event): void => {
    // Keys like Escape do not count as permission to play sound in Chrome.
    if (event instanceof KeyboardEvent && (event.key === 'Escape' || event.repeat)) return;
    window.removeEventListener('pointerdown', this.unlock, { capture: true });
    window.removeEventListener('keydown', this.unlock, { capture: true });
    let listener: AudioListener;
    try {
      listener = new AudioListener();
    } catch (error) {
      this.unavailable = error instanceof Error ? error.message : String(error);
      console.error('Sound is not available:', error);
      return;
    }
    const context = listener.context;
    this.listener = listener;
    this.context = context;
    if (context.state === 'suspended' && !this.hidden) void context.resume();

    const master = listener.getInput();
    this.worldBus = new GainNode(context, { gain: 0 });
    this.worldBus.connect(master);
    this.musicBus = new GainNode(context, { gain: 0 });
    this.musicBus.connect(master);
    this.analyser = new AnalyserNode(context, { fftSize: 2048 });
    master.connect(this.analyser);

    this.library = new SoundLibrary(context);
    this.wind = new Wind(context, this.worldBus);
    const bufferOf = (samples: Float32Array<ArrayBuffer>): AudioBuffer => {
      const buffer = context.createBuffer(1, samples.length, context.sampleRate);
      buffer.copyToChannel(samples, 0);
      return buffer;
    };
    this.titanThuds = [0, 1, 2].map((variant) => bufferOf(titanStepSamples(context.sampleRate, variant)));
    this.hookShots = [0, 1].map((variant) => bufferOf(hookShotSamples(context.sampleRate, variant)));
    this.hookBites = [true, false].map((grips) => bufferOf(hookBiteSamples(context.sampleRate, grips)));
    this.swishes = [0, 1, 2].map((variant) => bufferOf(knifeSamples('swish', context.sampleRate, variant)));
    this.knifeHits = {
      cut: bufferOf(knifeSamples('cut', context.sampleRate)),
      glance: bufferOf(knifeSamples('glance', context.sampleRate)),
    };
    const hissBand = new BiquadFilterNode(context, { type: 'bandpass', frequency: 2600, Q: 0.7 });
    hissBand.connect(this.worldBus);
    this.gas = new LoopVoice(context, hissBand, createNoise(context, 'gear/gas', false));
    this.rush = new LoopVoice(context, this.worldBus, createNoise(context, 'gear/rush', true), { filtered: true });
    this.music = new MusicPlayer(context, this.musicBus);
    this.applyVolumes(this.configuration.settings);
    this.loadEverything();
  };

  private loadEverything(): void {
    const library = this.library;
    const context = this.context;
    const bus = this.worldBus;
    if (!library || !context || !bus) return;
    const jobs: Promise<unknown>[] = [];
    const load = (recording: Recording, use: (buffer: AudioBuffer) => void): void => {
      this.expected += 1;
      jobs.push(library.load(recording).then(use));
    };

    for (const name of Object.keys(AMBIENCE) as AmbienceName[]) {
      load(AMBIENCE[name], (buffer) => {
        this.loops[name] = new LoopVoice(context, bus, buffer, AMBIENCE_OPTIONS[name]);
      });
    }
    const birds: AudioBuffer[] = [];
    for (const bird of DAY_BIRDS) load(bird, (buffer) => birds.push(buffer));
    this.dayBirds = birds;
    load(NIGHT_BIRDS.owl, (buffer) => (this.nightBirds.owl = buffer));
    load(NIGHT_BIRDS.poorwill, (buffer) => (this.nightBirds.poorwill = buffer));
    for (const surface of Object.keys(FOOTSTEPS) as StepSound[]) {
      const list: AudioBuffer[] = [];
      this.steps[surface] = list;
      for (const file of FOOTSTEPS[surface]) load({ file }, (buffer) => list.push(buffer));
    }
    const splashes: AudioBuffer[] = [];
    this.splashSounds = splashes;
    for (const file of SPLASHES) load({ file }, (buffer) => splashes.push(buffer));

    void Promise.allSettled(jobs).then(() => {
      if (library.failed.length > 0) {
        console.error(`Some sounds could not be loaded:\n${library.failed.join('\n')}`);
      }
    });
  }

  private applyVolumes(settings: Readonly<GameSettings>): void {
    const { context, musicBus } = this;
    if (!context || !musicBus) return;
    // Sliders feel even when the loudness follows the square of their position.
    musicBus.gain.setTargetAtTime(settings.musicVolume ** 2, context.currentTime, 0.1);
    this.worldLevel = -1;
  }

  private followVisibility(): void {
    this.hidden = document.visibilityState === 'hidden';
    const { context } = this;
    if (!context) return;
    this.music?.setHidden(this.hidden);
    if (this.hidden) void context.suspend();
    else void context.resume();
  }

  /** Call once per frame. */
  update(seconds: number, hearing: Hearing): void {
    const { listener, context, worldBus } = this;
    if (!listener || !context || !worldBus) return;
    this.seconds += seconds;

    listener.position.copy(hearing.eye);
    hearing.camera.getWorldQuaternion(listener.quaternion);
    listener.updateMatrixWorld(true);

    const { settings } = this.configuration;
    const worldLevel = hearing.worldRunning ? settings.soundVolume ** 2 : 0;
    if (worldLevel !== this.worldLevel) {
      worldBus.gain.setTargetAtTime(worldLevel, context.currentTime, 0.3);
      this.worldLevel = worldLevel;
    }
    this.music?.update(seconds, settings.musicOn && settings.musicVolume > 0);

    this.sinceSurvey += seconds;
    if (this.sinceSurvey < SURVEY_SECONDS) return;
    const passed = this.sinceSurvey;
    this.sinceSurvey = 0;
    if (hearing.worldRunning) this.survey(passed, hearing);
  }

  /** Looks at what is around the listener and sets every continuous sound to match. */
  private survey(passed: number, { eye, hour }: Hearing): void {
    const { world, loops } = this;
    const plan = world.plan;
    const ground = world.heightAt(eye.x, eye.z);
    const clearance = ground === null ? 150 : eye.y - ground;
    const valley = plan?.lake.level ?? 0;
    const above = (ground ?? eye.y) - valley;
    const canopy = ground === null ? 0 : world.canopyAt(eye.x, eye.z);
    const town = plan
      ? 1 - smoothstep(plan.town.radius * 0.55, plan.town.radius * 1.05, Math.hypot(eye.x - plan.town.x, eye.z - plan.town.z))
      : 0;

    // Walls keep out most of the wind, birds and water.
    const walls = world.isIndoors?.(eye.x, eye.y, eye.z) ? 1 : 0;
    const outdoors = 1 - 0.75 * walls;
    const gust = gustAt(this.seconds);
    const wind = windStrength({ groundAboveValley: above, clearance, canopy, town }, gust);
    this.wind?.update(wind.breeze * outdoors, wind.whistle * outdoors, gust);
    loops.leaves?.setLevel(wind.leaves * 0.8 * outdoors);

    const activity = animalActivity({ sunHeight: world.sunHeight, hour, night: world.nightAmount });
    // Animals live near the ground and below the high mountains.
    const nearGround = 1 - smoothstep(25, 120, clearance);
    const birdsHere = (1 - smoothstep(650, 1050, above)) * nearGround * (1 - 0.45 * town) * (0.6 + 0.4 * canopy) * outdoors;
    const cricketsHere = (1 - smoothstep(450, 850, above)) * nearGround * (1 - 0.5 * canopy) * (1 - 0.6 * town) * outdoors;
    loops.dawnChorus?.setLevel((activity.dawnChorus * 0.75 + activity.dayBirds * 0.1) * birdsHere);
    loops.crickets?.setLevel(activity.crickets * cricketsHere * 0.6);

    if (plan && plan !== this.waterFor) {
      this.water = planWaterSounds(plan, (x, z) => world.heightAt(x, z), (x, z) => world.waterLevelAt(x, z));
      this.waterFor = plan;
    }
    if (this.water) {
      this.hearWater(loops.river, this.water.river, eye, REACH.river, WATER_LEVEL.river * outdoors);
      this.hearWater(loops.stream, this.water.rush, eye, REACH.rush, WATER_LEVEL.rush * outdoors);
      this.hearWater(loops.lake, this.water.shore, eye, REACH.shore, WATER_LEVEL.shore * outdoors);
    }

    this.untilBird -= passed;
    if (this.untilBird <= 0) this.callBird(eye, ground, activity.dayBirds * birdsHere, activity.nightBirds * nearGround, canopy);
  }

  private hearWater(voice: LoopVoice | undefined, points: readonly SoundPoint[], eye: Vector3, reach: number, level: number): void {
    if (!voice) return;
    const heard = hearSpread(points, eye.x, eye.y, eye.z, reach);
    voice.setLevel(level * Math.min(1.3, heard.loudness));
    if (heard.loudness <= 0) return;
    const { direction } = heard;
    voice.place(eye.x + direction.x * 6, eye.y + direction.y * 6, eye.z + direction.z * 6);
    voice.muffle(airCutoff(heard.nearest));
  }

  /** A single bird somewhere in the trees around the listener, or an owl at night. */
  private callBird(eye: Vector3, ground: number | null, day: number, night: number, canopy: number): void {
    const { random, context, worldBus } = this;
    if (!context || !worldBus) return;
    const busy = Math.max(day, night);
    // Busier birds call more often: every few seconds at dawn, rarely at midday.
    this.untilBird = busy > 0.05 ? random.range(3, 11) / busy : 8;
    if (busy <= 0.05) return;
    let buffer: AudioBuffer | undefined;
    let level = 0.55;
    let near = 12;
    if (day >= night) {
      const index = pickOther(this.dayBirds.length, this.lastPick.get('bird') ?? -1, random.next());
      this.lastPick.set('bird', index);
      buffer = this.dayBirds[index];
    } else {
      buffer = canopy > 0.25 || random.next() < 0.4 ? this.nightBirds.owl : this.nightBirds.poorwill;
      level = 0.45;
      near = 25;
      this.untilBird = random.range(18, 50) / busy;
    }
    if (!buffer) return;
    const angle = random.next() * Math.PI * 2;
    const distance = random.range(18, 75);
    const x = eye.x + Math.cos(angle) * distance;
    const z = eye.z + Math.sin(angle) * distance;
    const base = this.world.heightAt(x, z) ?? ground ?? eye.y;
    playOnce(context, worldBus, {
      buffer,
      level,
      rate: random.range(0.96, 1.04),
      x,
      y: base + random.range(2, 12),
      z,
      near,
      cutoff: airCutoff(distance),
    });
    this.birdCount += 1;
  }

  /** A foot touches the ground. `speed` in metres per second, `waterDepth` in metres. */
  footfall(spot: Vector3, speed: number, waterDepth: number): void {
    const { context, worldBus, random } = this;
    if (!context || !worldBus) return;
    const loudness = stepLoudness(speed);
    if (waterDepth > 0.03) {
      this.splash(spot.x, spot.y + waterDepth, spot.z, 0.25 + 0.5 * smoothstep(0.03, 0.6, waterDepth) * loudness);
      this.lastStep = 'water';
      if (waterDepth > 0.12) return;
    }
    const ground = this.world.describeGround(spot.x, spot.z);
    // A foot well above the land stands on a building, a wall or the bridge.
    const surface =
      this.world.floorAt?.(spot.x, spot.y, spot.z) ??
      stepSoundFor(ground?.kind ?? 'Bare rock', !ground || spot.y > ground.height + 0.25);
    const list = surface ? this.steps[surface] : undefined;
    if (!surface || !list || list.length === 0) return;
    const index = pickOther(list.length, this.lastPick.get(surface) ?? -1, random.next());
    this.lastPick.set(surface, index);
    playOnce(context, worldBus, {
      buffer: list[index],
      level: loudness * (waterDepth > 0.03 ? 0.45 : 0.9),
      rate: random.range(0.93, 1.07),
      x: spot.x,
      y: spot.y,
      z: spot.z,
      near: 1.6,
    });
    this.footstepCount += 1;
    if (waterDepth <= 0.03) this.lastStep = surface;
  }

  /** A Titan's foot comes down. Bigger Titans sound deeper and carry further. */
  titanStep(x: number, y: number, z: number, height: number, distance: number): void {
    const { context, worldBus, random, titanThuds } = this;
    if (!context || !worldBus || titanThuds.length === 0) return;
    const index = pickOther(titanThuds.length, this.lastPick.get('titan') ?? -1, random.next());
    this.lastPick.set('titan', index);
    const big = smoothstep(5, 20, height);
    playOnce(context, worldBus, {
      buffer: titanThuds[index],
      level: 0.55 + 0.45 * big,
      rate: 1.15 - 0.35 * big + random.range(-0.04, 0.04),
      x,
      y,
      z,
      near: 6 + 1.6 * height,
      cutoff: airCutoff(distance),
    });
    this.titanStepCount += 1;
  }

  /** A hook of the grapple gear leaves its reel at the wearer's hips. */
  hookShot(x: number, y: number, z: number): void {
    const { context, worldBus, random, hookShots } = this;
    if (!context || !worldBus || hookShots.length === 0) return;
    const index = pickOther(hookShots.length, this.lastPick.get('hook') ?? -1, random.next());
    this.lastPick.set('hook', index);
    playOnce(context, worldBus, { buffer: hookShots[index], level: 0.5, rate: random.range(0.95, 1.05), x, y, z, near: 2 });
    this.hookShotCount += 1;
  }

  /** A hook arrives where it was aimed: it bites in, or it slips off and comes back. */
  hookBite(x: number, y: number, z: number, grips: boolean, distance: number): void {
    const { context, worldBus, random, hookBites } = this;
    if (!context || !worldBus || hookBites.length < 2) return;
    playOnce(context, worldBus, {
      buffer: hookBites[grips ? 0 : 1],
      level: 0.7,
      rate: random.range(0.92, 1.08),
      x,
      y,
      z,
      near: 4,
      cutoff: airCutoff(distance),
    });
    this.hookBiteCount += 1;
  }

  /** A knife swishes through the air, cuts into the back of a Titan's neck, or glances off. */
  knife(kind: KnifeSound, x: number, y: number, z: number): void {
    const { context, worldBus, random, swishes } = this;
    if (!context || !worldBus) return;
    let buffer: AudioBuffer | undefined;
    if (kind === 'swish') {
      if (swishes.length === 0) return;
      const index = pickOther(swishes.length, this.lastPick.get('swish') ?? -1, random.next());
      this.lastPick.set('swish', index);
      buffer = swishes[index];
    } else {
      buffer = this.knifeHits[kind];
    }
    if (!buffer) return;
    const level = kind === 'swish' ? 0.45 : kind === 'cut' ? 0.8 : 0.6;
    playOnce(context, worldBus, { buffer, level, rate: random.range(0.94, 1.06), x, y, z, near: 2 });
    this.knifeCount += 1;
  }

  /**
   * The continuous sounds of flying with the gear. Call once per frame.
   * @param hiss how strongly gas streams out, 0 to about 2
   * @param speed how fast the wearer moves, in metres per second; 0 while not playing
   */
  flight(hiss: number, speed: number): void {
    const { gas, rush } = this;
    if (!gas || !rush) return;
    gas.setLevel(Math.min(1.6, hiss) * 0.45, 0.05);
    const wind = smoothstep(7, 40, speed);
    rush.setLevel(wind * 0.9, 0.25);
    rush.muffle(250 + 1600 * wind);
  }

  /** Water splashes: a swimming stroke, a step in the shallows or a jump into the lake. */
  splash(x: number, y: number, z: number, strength: number): void {
    const { context, worldBus, random, splashSounds } = this;
    if (!context || !worldBus || splashSounds.length === 0) return;
    const index = pickOther(splashSounds.length, this.lastPick.get('splash') ?? -1, random.next());
    this.lastPick.set('splash', index);
    const firm = Math.min(1, Math.max(0, strength));
    playOnce(context, worldBus, {
      buffer: splashSounds[index],
      level: 0.25 + 0.65 * firm,
      rate: random.range(0.85, 1.05) - 0.1 * (1 - firm),
      x,
      y,
      z,
      near: 2,
      cutoff: 2500 + 12_000 * firm,
    });
    this.splashCount += 1;
  }

  /** Starts the next piece of music now instead of after the silence (for the tests). */
  endMusicSilence(): void {
    this.music?.endSilence();
  }

  /** How loud everything together is right now, as the root mean square of the output. */
  outputLevel(): number {
    const { analyser } = this;
    if (!analyser) return 0;
    const samples = new Float32Array(analyser.fftSize);
    analyser.getFloatTimeDomainData(samples);
    let sum = 0;
    for (const value of samples) sum += value * value;
    return Math.sqrt(sum / samples.length);
  }

  get status(): SoundStatus {
    const levels: Record<string, number> = { ...(this.wind?.levels ?? {}) };
    if (this.gas) levels.gas = this.gas.level;
    if (this.rush) levels.rush = this.rush.level;
    for (const [name, voice] of Object.entries(this.loops)) levels[name] = voice.level;
    const state: SoundState = this.unavailable
      ? 'not available'
      : !this.context
        ? 'waiting for a click'
        : this.context.state === 'running'
          ? 'running'
          : 'suspended';
    return {
      state,
      loaded: this.library?.count ?? 0,
      expected: this.expected,
      failed: this.library?.failed ?? [],
      levels,
      footsteps: this.footstepCount,
      lastStep: this.lastStep,
      splashes: this.splashCount,
      birdCalls: this.birdCount,
      titanSteps: this.titanStepCount,
      hookShots: this.hookShotCount,
      hookBites: this.hookBiteCount,
      knifeSounds: this.knifeCount,
      music: this.music?.status ?? { state: 'resting', piece: null, silenceLeft: 0, problems: [] },
    };
  }
}
