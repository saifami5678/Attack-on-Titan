import type { Configuration } from '../core/Configuration';
import type { AppMode, Engine, InspectionReport } from '../core/Engine';
import { compassName } from '../world/WorldCoordinates';
import { DebugPanel } from './DebugPanel';
import { SimulationPanel } from './SimulationPanel';
import { button, element, setText } from './dom';

/** Text readings refresh this often; faster would be unreadable and waste effort. */
const REFRESH_MILLISECONDS = 150;
const NOTICE_MILLISECONDS = 2200;

/** Everything shown on top of the world while exploring. */
export class HUD {
  readonly root: HTMLElement;
  private readonly simulation: SimulationPanel;
  private readonly debug = new DebugPanel();
  private readonly modeName = element('strong', 'place-mode');
  private readonly place = element('span', 'place-detail');
  private readonly frameRate = element('span', 'fps');
  private readonly frameDetail = element('span', 'fps-detail');
  private readonly hint = element('p', 'hint');
  private readonly notice = element('p', 'notice');
  private readonly inspection = element('section', 'inspection panel');
  private readonly crosshair = element('div', 'crosshair');
  private noticeTimer: ReturnType<typeof setTimeout> | undefined;
  private mode: AppMode = 'menu';

  constructor(
    private readonly engine: Engine,
    configuration: Configuration,
  ) {
    this.simulation = new SimulationPanel(engine, configuration);
    this.inspection.hidden = true;
    this.notice.setAttribute('role', 'status');

    const menuButton = button('Menu', 'plain-button', () => engine.setMode('menu'));
    const switchButton = button('Switch mode', 'plain-button', () =>
      engine.setMode(this.mode === 'play' ? 'observe' : 'play'),
    );

    this.root = element(
      'div',
      'hud',
      element(
        'header',
        'hud-top',
        element('div', 'place panel', this.modeName, this.place),
        element('div', 'hud-actions', switchButton, menuButton),
        element('div', 'performance panel', this.frameRate, this.frameDetail),
      ),
      this.debug.root,
      this.inspection,
      this.crosshair,
      element('div', 'hud-bottom', this.notice, this.hint, this.simulation.root),
    );

    const showDebug = (): void => {
      this.root.classList.toggle('show-debug', configuration.settings.showDebugPanel);
    };
    showDebug();
    configuration.onChange((_, changed) => {
      if (changed.has('showDebugPanel')) showDebug();
    });

    const { events } = engine;
    events.on('modeChanged', ({ mode }) => this.showMode(mode));
    events.on('captureChanged', (captured) => this.root.classList.toggle('is-captured', captured));
    events.on('toggleInterface', () => this.root.classList.toggle('is-minimal'));
    events.on('notice', (text) => this.showNotice(text));
    events.on('inspected', (report) => this.showInspection(report));

    setInterval(() => this.refresh(), REFRESH_MILLISECONDS);
  }

  private showMode(mode: AppMode): void {
    this.mode = mode;
    this.root.classList.toggle('is-open', mode !== 'menu');
    this.root.dataset.mode = mode;
    if (mode === 'menu') return;
    setText(this.modeName, mode === 'play' ? 'Play' : 'Observe');
    setText(
      this.hint,
      mode === 'play'
        ? 'Click the world to look around. WASD to walk, Space to jump.'
        : 'Click the world to look around. WASD to fly, wheel for speed, click land to inspect it.',
    );
  }

  private showNotice(text: string): void {
    setText(this.notice, text);
    this.notice.classList.add('is-visible');
    clearTimeout(this.noticeTimer);
    this.noticeTimer = setTimeout(
      () => this.notice.classList.remove('is-visible'),
      NOTICE_MILLISECONDS,
    );
  }

  private showInspection(report: InspectionReport | null): void {
    this.inspection.hidden = report === null;
    if (!report) return;
    const { address } = report;
    const rows: [string, string][] = [
      ['Elevation', `${report.height.toFixed(0)} m`],
      ['Slope', report.slopeDegrees === null ? 'unknown' : `${report.slopeDegrees.toFixed(0)}°`],
      ['Distance', `${report.distance.toFixed(0)} m`],
      ['Position', `${report.x.toFixed(0)} east, ${(-report.z).toFixed(0)} north`],
      ['Cell', `${address.cellX}, ${address.cellZ}`],
      ['Region', `${address.regionX}, ${address.regionZ}`],
    ];
    const list = element('dl', 'debug-list');
    for (const [name, value] of rows) list.append(element('dt', '', name), element('dd', '', value));
    this.inspection.replaceChildren(
      element('h3', '', report.object === 'rock' ? 'Boulder' : (report.kind ?? 'Land')),
      list,
    );
  }

  private refresh(): void {
    if (this.mode === 'menu') return;
    const { status, clock } = this.engine;
    this.simulation.update();
    const heading = `${compassName(status.headingDegrees)} ${status.headingDegrees.toFixed(0)}°`;
    const above =
      this.mode === 'observe' && status.clearance !== null
        ? `${status.clearance.toFixed(0)} m above ground`
        : `${status.position.y.toFixed(0)} m elevation`;
    setText(this.place, `${heading}, ${above}, ${status.speed.toFixed(1)} m/s`);
    setText(this.frameRate, `${status.framesPerSecond.toFixed(0)} fps`);
    setText(
      this.frameDetail,
      `${status.frameMilliseconds.toFixed(1)} ms, ${status.render.width} × ${status.render.height}`,
    );
    if (this.root.classList.contains('show-debug')) this.debug.update(status, clock);
  }
}
