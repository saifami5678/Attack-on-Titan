import {
  FRAME_LIMITS,
  QUALITY_LEVELS,
  SETTING_RANGES,
  MAX_SEED_LENGTH,
  normalizeSeed,
  type Configuration,
  type QualityLevel,
} from '../core/Configuration';
import type { AppMode, Engine } from '../core/Engine';
import { CHARACTERS, CHARACTER_LABELS } from '../people/Characters';
import { QUALITY_PRESETS } from '../rendering/QualityPresets';
import { button, checkbox, element, segments, setText, slider } from './dom';

/** The opening screen: choose how to enter the world, and adjust settings. */
export class MainMenu {
  readonly root: HTMLElement;
  private readonly resume: HTMLButtonElement;
  private readonly qualityNote = element('p', 'menu-note');
  private readonly seedInput = element('input', 'seed-input');
  private lastMode: AppMode = 'play';

  constructor(
    private readonly engine: Engine,
    private readonly configuration: Configuration,
  ) {
    this.resume = button('Continue', 'mode mode-resume', () => this.engine.setMode(this.lastMode));
    this.resume.hidden = true;

    const play = this.modeButton('Play', 'Walk, run, climb and swim as a person in this world', 'play');
    const observe = this.modeButton('Observe', 'Fly freely, and become the player anywhere', 'observe');

    this.root = element(
      'section',
      'menu',
      element(
        'div',
        'menu-column',
        element('h1', 'title', element('span', 'title-first', 'TITAN'), ' WORLD'),
        element('nav', 'modes', this.resume, play, observe),
        this.createPlayer(),
        this.createQuality(),
        this.createSeed(),
        this.createSound(),
        this.createOptions(),
        this.createControls(),
      ),
    );
    this.root.setAttribute('aria-label', 'Main menu');

    configuration.onChange((settings, changed) => {
      if (changed.has('quality')) this.describeQuality(settings.quality);
      if (changed.has('worldSeed')) this.seedInput.value = settings.worldSeed;
    });
    engine.events.on('modeChanged', ({ mode, hasSession }) => {
      this.root.classList.toggle('is-open', mode === 'menu');
      this.resume.hidden = !hasSession;
      if (mode !== 'menu') {
        this.lastMode = mode;
        return;
      }
      // Creating a new world leaves the menu scrolled down to the seed.
      this.root.scrollTop = 0;
      (hasSession ? this.resume : play).focus({ preventScroll: true });
    });
  }

  private modeButton(name: string, description: string, mode: AppMode): HTMLButtonElement {
    const node = button('', 'mode', () => this.engine.setMode(mode));
    node.append(element('span', 'mode-name', name), element('span', 'mode-description', description));
    node.dataset.mode = mode;
    return node;
  }

  /** Who to be, and how to see them. */
  private createPlayer(): HTMLElement {
    const { configuration } = this;
    const { settings } = configuration;
    const character = segments({
      label: 'Who you are',
      name: 'character',
      choices: CHARACTERS.map((value) => ({ value, label: CHARACTER_LABELS[value] })),
      value: settings.character,
      onChoose: (value) => configuration.update({ character: value }),
    });
    const view = segments({
      label: 'How you see the world',
      name: 'view',
      choices: [
        { value: 'third', label: 'Third person' },
        { value: 'first', label: 'First person' },
      ],
      value: settings.view,
      onChoose: (value) => configuration.update({ view: value }),
    });
    configuration.onChange((now, changed) => {
      if (changed.has('character')) character.set(now.character);
      if (changed.has('view')) view.set(now.view);
    });
    return element('section', 'menu-section', element('h2', '', 'Player'), character.root, view.root);
  }

  private createQuality(): HTMLElement {
    const { configuration } = this;
    const group = segments({
      label: 'Graphics quality',
      name: 'quality',
      choices: QUALITY_LEVELS.map((value) => ({ value, label: QUALITY_PRESETS[value].label })),
      value: configuration.settings.quality,
      onChoose: (quality) => configuration.update({ quality }),
    });
    configuration.onChange((settings, changed) => {
      if (changed.has('quality')) group.set(settings.quality);
    });
    this.describeQuality(configuration.settings.quality);
    const pace = segments({
      label: 'Pictures per second',
      name: 'frame-limit',
      choices: [
        { value: 'auto', label: 'Automatic' },
        ...FRAME_LIMITS.map((limit) => ({ value: String(limit), label: String(limit) })),
      ],
      value: String(configuration.settings.frameLimit ?? 'auto'),
      onChoose: (value) =>
        configuration.update({ frameLimit: FRAME_LIMITS.find((limit) => String(limit) === value) ?? null }),
    });
    const automatic = checkbox(
      'Soften the picture slightly when needed to keep movement smooth',
      this.configuration.settings.automaticSharpness,
      (automaticSharpness) => this.configuration.update({ automaticSharpness }),
    );
    return element(
      'section',
      'menu-section',
      element('h2', '', 'Graphics'),
      group.root,
      this.qualityNote,
      pace.root,
      element(
        'p',
        'menu-note',
        'More pictures look smoother but heat up the computer. A tablet without a fan then slows down, so 30 stays steadier there.',
      ),
      automatic,
    );
  }

  private describeQuality(current: QualityLevel): void {
    setText(this.qualityNote, QUALITY_PRESETS[current].description);
  }

  private createSeed(): HTMLElement {
    const input = this.seedInput;
    input.type = 'text';
    input.maxLength = MAX_SEED_LENGTH;
    input.value = this.configuration.settings.worldSeed;
    input.spellcheck = false;
    input.setAttribute('aria-label', 'World seed');
    const create = (): void => {
      this.configuration.update({ worldSeed: normalizeSeed(input.value) });
      input.value = this.configuration.settings.worldSeed;
      void this.engine.buildWorld().catch((error: unknown) => {
        console.error(error);
        this.engine.events.emit('failed', error instanceof Error ? error.message : String(error));
      });
    };
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') create();
    });
    return element(
      'section',
      'menu-section',
      element('h2', '', 'World seed'),
      element('div', 'seed-row', input, button('Create world', 'plain-button', create)),
      element('p', 'menu-note', 'Any word or number. The same seed always creates the same land.'),
    );
  }

  private createSound(): HTMLElement {
    const { settings } = this.configuration;
    const update = this.configuration.update.bind(this.configuration);
    const percent = (value: number): string => `${Math.round(value * 100)}%`;
    const world = slider({
      label: 'Sounds of the world',
      ...SETTING_RANGES.soundVolume,
      step: 0.05,
      value: settings.soundVolume,
      format: percent,
      onInput: (soundVolume) => update({ soundVolume }),
    });
    world.root.dataset.setting = 'soundVolume';
    const music = slider({
      label: 'Music',
      ...SETTING_RANGES.musicVolume,
      step: 0.05,
      value: settings.musicVolume,
      format: percent,
      onInput: (musicVolume) => update({ musicVolume }),
    });
    music.root.dataset.setting = 'musicVolume';
    const musicOn = checkbox('Play calm music now and then', settings.musicOn, (on) => update({ musicOn: on }));
    musicOn.dataset.setting = 'musicOn';
    return element(
      'section',
      'menu-section',
      element('h2', '', 'Sound'),
      world.root,
      music.root,
      musicOn,
      element('p', 'menu-note', 'Sound starts with your first click or key press.'),
    );
  }

  private createOptions(): HTMLElement {
    const { settings } = this.configuration;
    const update = this.configuration.update.bind(this.configuration);
    const range = SETTING_RANGES;
    return element(
      'details',
      'menu-section',
      element('summary', '', 'Controls and comfort'),
      slider({
        label: 'Mouse sensitivity',
        ...range.mouseSensitivity,
        step: 0.05,
        value: settings.mouseSensitivity,
        format: (value) => value.toFixed(2),
        onInput: (mouseSensitivity) => update({ mouseSensitivity }),
      }).root,
      slider({
        label: 'Field of view',
        ...range.fieldOfView,
        step: 1,
        value: settings.fieldOfView,
        format: (value) => `${value}°`,
        onInput: (fieldOfView) => update({ fieldOfView }),
      }).root,
      slider({
        label: 'Walking speed',
        ...range.walkSpeed,
        step: 0.1,
        value: settings.walkSpeed,
        format: (value) => `${value.toFixed(1)} m/s`,
        onInput: (walkSpeed) => update({ walkSpeed }),
      }).root,
      slider({
        label: 'Jump height',
        ...range.jumpHeight,
        step: 0.1,
        value: settings.jumpHeight,
        format: (value) => `${value.toFixed(1)} m`,
        onInput: (jumpHeight) => update({ jumpHeight }),
      }).root,
      slider({
        label: 'Length of a day',
        ...range.dayLengthMinutes,
        step: 1,
        value: settings.dayLengthMinutes,
        format: (value) => `${value} min`,
        onInput: (dayLengthMinutes) => update({ dayLengthMinutes }),
      }).root,
      checkbox('Head movement while walking (first person)', settings.headBob, (headBob) =>
        update({ headBob }),
      ),
      checkbox('Invert vertical mouse movement', settings.invertMouseY, (invertMouseY) =>
        update({ invertMouseY }),
      ),
    );
  }

  private createControls(): HTMLElement {
    const rows: [string, string][] = [
      ['W A S D', 'Walk, swim or fly'],
      ['Mouse', 'Look around'],
      ['Shift', 'Run, swim faster or fly faster'],
      ['Space', 'Jump, or rise'],
      ['C', 'First person or third person'],
      ['V', 'Leave the body and fly, or return to it'],
      ['B', 'Become the player where you point (Observe)'],
      ['Q / E', 'Descend / rise (Observe)'],
      ['Wheel', 'Camera distance, or flight speed (Observe)'],
      ['Left click', 'Inspect what you point at (Observe)'],
      ['Right click or Z', 'Zoom'],
      ['P', 'Pause or resume'],
      ['[ / ]', 'Slower / faster time'],
      ['Esc', 'Free the mouse'],
      ['M', 'Main menu'],
      ['H / F3', 'Hide interface / debug panel'],
    ];
    const list = element('dl', 'keys');
    for (const [key, action] of rows) list.append(element('dt', '', key), element('dd', '', action));
    return element('details', 'menu-section', element('summary', '', 'Keyboard and mouse'), list);
  }
}
