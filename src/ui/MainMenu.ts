import {
  QUALITY_LEVELS,
  SETTING_RANGES,
  MAX_SEED_LENGTH,
  normalizeSeed,
  type Configuration,
  type QualityLevel,
} from '../core/Configuration';
import type { AppMode, Engine } from '../core/Engine';
import { QUALITY_PRESETS } from '../rendering/QualityPresets';
import { button, checkbox, element, setText, slider } from './dom';

/** The opening screen: choose how to enter the world, and adjust settings. */
export class MainMenu {
  readonly root: HTMLElement;
  private readonly resume: HTMLButtonElement;
  private readonly qualityButtons = new Map<QualityLevel, HTMLButtonElement>();
  private readonly qualityNote = element('p', 'menu-note');
  private readonly seedInput = element('input', 'seed-input');
  private lastMode: AppMode = 'play';

  constructor(
    private readonly engine: Engine,
    private readonly configuration: Configuration,
  ) {
    this.resume = button('Continue', 'mode mode-resume', () => this.engine.setMode(this.lastMode));
    this.resume.hidden = true;

    const play = this.modeButton('Play', 'Explore on foot, in first person', 'play');
    const observe = this.modeButton('Observe', 'Fly freely and control time', 'observe');

    this.root = element(
      'section',
      'menu',
      element(
        'div',
        'menu-column',
        element('h1', 'title', element('span', 'title-first', 'TITAN'), ' WORLD'),
        element('nav', 'modes', this.resume, play, observe),
        this.createQuality(),
        this.createSeed(),
        this.createOptions(),
        this.createControls(),
      ),
    );
    this.root.setAttribute('aria-label', 'Main menu');

    configuration.onChange((settings, changed) => {
      if (changed.has('quality')) this.showQuality(settings.quality);
      if (changed.has('worldSeed')) this.seedInput.value = settings.worldSeed;
    });
    engine.events.on('modeChanged', ({ mode, hasSession }) => {
      this.root.classList.toggle('is-open', mode === 'menu');
      this.resume.hidden = !hasSession;
      if (mode !== 'menu') this.lastMode = mode;
      else (hasSession ? this.resume : play).focus({ preventScroll: true });
    });
  }

  private modeButton(name: string, description: string, mode: AppMode): HTMLButtonElement {
    const node = button('', 'mode', () => this.engine.setMode(mode));
    node.append(element('span', 'mode-name', name), element('span', 'mode-description', description));
    node.dataset.mode = mode;
    return node;
  }

  private createQuality(): HTMLElement {
    const group = element('div', 'segments');
    group.setAttribute('role', 'radiogroup');
    group.setAttribute('aria-label', 'Graphics quality');
    for (const level of QUALITY_LEVELS) {
      const node = button(QUALITY_PRESETS[level].label, 'segment', () =>
        this.configuration.update({ quality: level }),
      );
      node.setAttribute('role', 'radio');
      node.dataset.quality = level;
      this.qualityButtons.set(level, node);
      group.append(node);
    }
    this.showQuality(this.configuration.settings.quality);
    const automatic = checkbox(
      'Soften the picture slightly when needed to keep movement smooth',
      this.configuration.settings.automaticSharpness,
      (automaticSharpness) => this.configuration.update({ automaticSharpness }),
    );
    return element(
      'section',
      'menu-section',
      element('h2', '', 'Graphics'),
      group,
      this.qualityNote,
      automatic,
    );
  }

  private showQuality(current: QualityLevel): void {
    for (const [level, node] of this.qualityButtons) {
      node.setAttribute('aria-checked', String(level === current));
    }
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
      checkbox('Head movement while walking', settings.headBob, (headBob) => update({ headBob })),
      checkbox('Invert vertical mouse movement', settings.invertMouseY, (invertMouseY) =>
        update({ invertMouseY }),
      ),
    );
  }

  private createControls(): HTMLElement {
    const rows: [string, string][] = [
      ['W A S D', 'Move'],
      ['Mouse', 'Look around'],
      ['Shift', 'Run, or fly faster'],
      ['Space', 'Jump, or rise'],
      ['Q / E', 'Descend / rise (Observe)'],
      ['Wheel', 'Flight speed (Observe)'],
      ['Left click', 'Inspect the land (Observe)'],
      ['Right click or Z', 'Zoom'],
      ['P', 'Pause or resume'],
      ['[ / ]', 'Slower / faster time'],
      ['V', 'Switch between Play and Observe'],
      ['Esc', 'Free the mouse'],
      ['M', 'Main menu'],
      ['H / F3', 'Hide interface / debug panel'],
    ];
    const list = element('dl', 'keys');
    for (const [key, action] of rows) list.append(element('dt', '', key), element('dd', '', action));
    return element('details', 'menu-section', element('summary', '', 'Keyboard and mouse'), list);
  }
}
