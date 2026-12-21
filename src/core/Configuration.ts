/**
 * Every user-adjustable setting, its default and its allowed range.
 *
 * Saved settings come from disk and may be old or damaged, so they always pass
 * through `sanitizeSettings` before the rest of the app sees them.
 */
import { CHARACTERS, type Character } from '../people/Characters';

export const QUALITY_LEVELS = ['lowest', 'performance', 'balanced', 'high'] as const;
export type QualityLevel = (typeof QUALITY_LEVELS)[number];

/** Seeing through the player's own eyes, or from behind their shoulder. */
export const VIEWS = ['third', 'first'] as const;
export type View = (typeof VIEWS)[number];

/** Pictures per second to draw at most. */
export const FRAME_LIMITS = [30, 60] as const;
export type FrameLimit = (typeof FRAME_LIMITS)[number];

/** Increase this when the meaning of a saved setting changes, and adapt `upgradeSettings`. */
const SETTINGS_VERSION = 2;

export interface GameSettings {
  settingsVersion: number;
  /** Text that determines the entire world. The same seed gives the same land. */
  worldSeed: string;
  /** Who the player is. */
  character: Character;
  view: View;
  /** Metres between the body and the camera that follows it. */
  cameraDistance: number;
  quality: QualityLevel;
  /** Fraction of the screen's real resolution to draw at. Null = use the preset's value. */
  renderScale: number | null;
  /** Lower the resolution a little whenever the graphics chip cannot keep up. */
  automaticSharpness: boolean;
  /** Most pictures to draw per second. Null = use the preset's value. */
  frameLimit: FrameLimit | null;
  fieldOfView: number;
  mouseSensitivity: number;
  invertMouseY: boolean;
  headBob: boolean;
  /** Metres per second. */
  walkSpeed: number;
  /** Multiplier applied to walkSpeed while sprinting. */
  sprintMultiplier: number;
  /** Metres. */
  jumpHeight: number;
  /** Metres per second. */
  observerSpeed: number;
  /** How many times faster than normal the simulation runs. */
  timeScale: number;
  /** Real minutes for one simulated day when timeScale is 1. */
  dayLengthMinutes: number;
  showDebugPanel: boolean;
  /** Loudness of the world's sounds: wind, animals, water and footsteps. 0 to 1. */
  soundVolume: number;
  /** Loudness of the music. 0 to 1. */
  musicVolume: number;
  musicOn: boolean;
}

export const DEFAULT_SETTINGS: Readonly<GameSettings> = Object.freeze({
  settingsVersion: SETTINGS_VERSION,
  worldSeed: 'TITAN-001',
  character: 'woman',
  view: 'third',
  cameraDistance: 3.2,
  quality: 'performance',
  renderScale: null,
  automaticSharpness: true,
  frameLimit: null,
  fieldOfView: 70,
  mouseSensitivity: 1,
  invertMouseY: false,
  headBob: true,
  // What a fit adult really does: a brisk walk, a run one can keep up for a while, a good jump.
  walkSpeed: 1.5,
  sprintMultiplier: 3.4,
  jumpHeight: 0.5,
  observerSpeed: 40,
  timeScale: 1,
  dayLengthMinutes: 24,
  showDebugPanel: false,
  soundVolume: 0.8,
  musicVolume: 0.55,
  musicOn: true,
});

export interface NumericRange {
  min: number;
  max: number;
}

export const SETTING_RANGES = {
  cameraDistance: { min: 1.6, max: 8 },
  renderScale: { min: 0.4, max: 1 },
  fieldOfView: { min: 50, max: 100 },
  mouseSensitivity: { min: 0.2, max: 3 },
  walkSpeed: { min: 0.8, max: 8 },
  sprintMultiplier: { min: 1, max: 4 },
  jumpHeight: { min: 0.3, max: 3 },
  observerSpeed: { min: 2, max: 600 },
  timeScale: { min: 0.25, max: 240 },
  dayLengthMinutes: { min: 2, max: 240 },
  soundVolume: { min: 0, max: 1 },
  musicVolume: { min: 0, max: 1 },
} as const satisfies Partial<Record<keyof GameSettings, NumericRange>>;

export const MAX_SEED_LENGTH = 32;

/** The speeds offered by the simulation speed buttons and the [ ] keys. */
export const TIME_SCALE_STEPS = [0.25, 0.5, 1, 2, 5, 10, 30, 60, 120, 240] as const;

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function readNumber(value: unknown, fallback: number, range: NumericRange): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? clamp(value, range.min, range.max)
    : fallback;
}

function readBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function readChoice<T extends string>(value: unknown, choices: readonly T[], fallback: T): T {
  return choices.includes(value as T) ? (value as T) : fallback;
}

/** Adapts settings saved by an earlier version of the app. */
export function upgradeSettings(saved: unknown): unknown {
  if (typeof saved !== 'object' || saved === null) return saved;
  const settings = { ...(saved as Record<string, unknown>) };
  if (settings.settingsVersion !== SETTINGS_VERSION) {
    // Before there was a visible body, people walked much faster and jumped much higher.
    delete settings.walkSpeed;
    delete settings.sprintMultiplier;
    delete settings.jumpHeight;
  }
  return settings;
}

export function normalizeSeed(value: string): string {
  const trimmed = value.trim().slice(0, MAX_SEED_LENGTH);
  return trimmed.length > 0 ? trimmed : DEFAULT_SETTINGS.worldSeed;
}

/** Turns unknown data into valid settings, replacing anything missing or out of range. */
export function sanitizeSettings(input: unknown): GameSettings {
  const raw = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>;
  const d = DEFAULT_SETTINGS;
  const r = SETTING_RANGES;
  return {
    settingsVersion: SETTINGS_VERSION,
    worldSeed: typeof raw.worldSeed === 'string' ? normalizeSeed(raw.worldSeed) : d.worldSeed,
    character: readChoice(raw.character, CHARACTERS, d.character),
    view: readChoice(raw.view, VIEWS, d.view),
    cameraDistance: readNumber(raw.cameraDistance, d.cameraDistance, r.cameraDistance),
    quality: readChoice(raw.quality, QUALITY_LEVELS, d.quality),
    renderScale:
      typeof raw.renderScale === 'number' ? readNumber(raw.renderScale, 1, r.renderScale) : null,
    automaticSharpness: readBoolean(raw.automaticSharpness, d.automaticSharpness),
    frameLimit: FRAME_LIMITS.find((limit) => limit === raw.frameLimit) ?? null,
    fieldOfView: readNumber(raw.fieldOfView, d.fieldOfView, r.fieldOfView),
    mouseSensitivity: readNumber(raw.mouseSensitivity, d.mouseSensitivity, r.mouseSensitivity),
    invertMouseY: readBoolean(raw.invertMouseY, d.invertMouseY),
    headBob: readBoolean(raw.headBob, d.headBob),
    walkSpeed: readNumber(raw.walkSpeed, d.walkSpeed, r.walkSpeed),
    sprintMultiplier: readNumber(raw.sprintMultiplier, d.sprintMultiplier, r.sprintMultiplier),
    jumpHeight: readNumber(raw.jumpHeight, d.jumpHeight, r.jumpHeight),
    observerSpeed: readNumber(raw.observerSpeed, d.observerSpeed, r.observerSpeed),
    timeScale: readNumber(raw.timeScale, d.timeScale, r.timeScale),
    dayLengthMinutes: readNumber(raw.dayLengthMinutes, d.dayLengthMinutes, r.dayLengthMinutes),
    showDebugPanel: readBoolean(raw.showDebugPanel, d.showDebugPanel),
    soundVolume: readNumber(raw.soundVolume, d.soundVolume, r.soundVolume),
    musicVolume: readNumber(raw.musicVolume, d.musicVolume, r.musicVolume),
    musicOn: readBoolean(raw.musicOn, d.musicOn),
  };
}

export type SettingsListener = (
  settings: Readonly<GameSettings>,
  changed: ReadonlySet<keyof GameSettings>,
) => void;

/** Holds the live settings and tells interested systems when something changes. */
export class Configuration {
  private current: GameSettings;
  private readonly listeners = new Set<SettingsListener>();

  /** @param saved settings as they were stored, possibly by an earlier version */
  constructor(saved: unknown) {
    this.current = sanitizeSettings(upgradeSettings(saved));
  }

  get settings(): Readonly<GameSettings> {
    return this.current;
  }

  update(patch: Partial<GameSettings>): void {
    const next = sanitizeSettings({ ...this.current, ...patch });
    const changed = new Set<keyof GameSettings>();
    for (const key of Object.keys(next) as (keyof GameSettings)[]) {
      if (next[key] !== this.current[key]) changed.add(key);
    }
    if (changed.size === 0) return;
    this.current = next;
    for (const listener of [...this.listeners]) listener(this.current, changed);
  }

  onChange(listener: SettingsListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}
