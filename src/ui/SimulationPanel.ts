import type { Configuration } from '../core/Configuration';
import type { Engine } from '../core/Engine';
import { button, element, formatClock, formatScale, setText } from './dom';

/** The bar that shows and controls simulated time. */
export class SimulationPanel {
  readonly root: HTMLElement;
  private readonly time = element('span', 'sim-time');
  private readonly day = element('span', 'sim-day');
  private readonly scale = element('output', 'sim-scale');
  private readonly pause: HTMLButtonElement;
  private readonly slider = element('input', 'day-slider');
  private dragging = false;

  constructor(
    private readonly engine: Engine,
    configuration: Configuration,
  ) {
    this.pause = button('Pause', 'sim-pause', () => engine.togglePause());
    this.pause.title = 'Pause or resume the simulation (P)';
    const slower = button('−', 'sim-step', () => engine.changeTimeScale(-1));
    slower.title = 'Slower ([)';
    slower.setAttribute('aria-label', 'Slower');
    const faster = button('+', 'sim-step', () => engine.changeTimeScale(1));
    faster.title = 'Faster (])';
    faster.setAttribute('aria-label', 'Faster');

    this.slider.type = 'range';
    this.slider.min = '0';
    this.slider.max = '24';
    this.slider.step = '0.05';
    this.slider.setAttribute('aria-label', 'Time of day');
    this.slider.addEventListener('input', () => {
      // Stop just short of midnight so dragging to the end does not roll back to 0:00.
      engine.clock.setHourOfDay(Math.min(23.99, Number(this.slider.value)));
    });
    this.slider.addEventListener('pointerdown', () => (this.dragging = true));
    window.addEventListener('pointerup', () => (this.dragging = false));

    const showScale = (): void =>
      setText(this.scale, formatScale(configuration.settings.timeScale));
    showScale();
    configuration.onChange((_, changed) => {
      if (changed.has('timeScale')) showScale();
    });

    this.root = element(
      'section',
      'sim-panel panel',
      element('div', 'sim-clock', this.time, this.day),
      this.slider,
      element('div', 'sim-buttons', this.pause, slower, this.scale, faster),
    );
    this.root.setAttribute('aria-label', 'Simulation controls');
  }

  update(): void {
    const { clock } = this.engine;
    const { day, hour, minute } = clock.reading;
    setText(this.time, formatClock(hour, minute));
    setText(this.day, `Day ${day}`);
    setText(this.pause, clock.paused ? 'Resume' : 'Pause');
    this.root.classList.toggle('is-paused', clock.paused);
    if (!this.dragging) this.slider.value = clock.hourOfDay.toFixed(2);
  }
}
