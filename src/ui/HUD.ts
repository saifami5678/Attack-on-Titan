import type { Configuration, View } from '../core/Configuration';
import type { AppMode, Engine } from '../core/Engine';
import type { InspectionReport } from '../core/Inspector';
import { compassName } from '../world/WorldCoordinates';
import { DebugPanel } from './DebugPanel';
import { SimulationPanel } from './SimulationPanel';
import { button, element, setText } from './dom';

/** Text readings refresh this often; faster would be unreadable and waste effort. */
const REFRESH_MILLISECONDS = 150;
const NOTICE_MILLISECONDS = 2200;
/** The list of keys disappears this long after the mouse was captured. */
const HINT_MILLISECONDS = 9000;

const VIEW_NAMES: Readonly<Record<View, string>> = { first: 'First person', third: 'Third person' };

/** A button that also shows the key that does the same. */
function keyButton(label: string, key: string, onClick: () => void): HTMLButtonElement {
  const node = button(label, 'plain-button', onClick);
  node.append(element('kbd', '', key));
  return node;
}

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
  private readonly playActions = element('div', 'hud-actions');
  private readonly observeActions = element('div', 'hud-actions');
  private readonly notice = element('p', 'notice');
  private readonly inspection = element('section', 'inspection panel');
  private readonly crosshair = element('div', 'crosshair');
  /** Gas left in the grapple gear, and a light for each hook. */
  private readonly gasFill = element('div', 'gas-fill');
  private readonly gasValue = element('span', 'gas-value');
  private readonly hookLights = [element('span', 'hook-light', 'L'), element('span', 'hook-light', 'R')];
  private readonly gauge = element(
    'div',
    'gear-gauge panel',
    element('span', 'gas-label', 'Gas'),
    element('div', 'gas-bar', this.gasFill),
    this.gasValue,
    ...this.hookLights,
  );
  private noticeTimer: ReturnType<typeof setTimeout> | undefined;
  private hintTimer: ReturnType<typeof setTimeout> | undefined;
  private mode: AppMode = 'menu';
  private captured = false;

  constructor(
    private readonly engine: Engine,
    private readonly configuration: Configuration,
  ) {
    this.simulation = new SimulationPanel(engine, configuration);
    this.inspection.hidden = true;
    this.notice.setAttribute('role', 'status');

    const viewLabel = document.createTextNode('');
    const viewButton = keyButton('', 'C', () => engine.changeView());
    viewButton.prepend(viewLabel);
    const showView = (): void => {
      viewLabel.data = VIEW_NAMES[configuration.settings.view === 'first' ? 'third' : 'first'];
      this.showHint();
    };
    this.playActions.append(
      viewButton,
      keyButton('Leave the body and fly', 'V', () => engine.setMode('observe')),
    );
    this.observeActions.append(
      keyButton('Become the player here', 'B', () => engine.becomePlayer()),
      keyButton('Return to your body', 'V', () => engine.setMode('play')),
    );
    const menuButton = keyButton('Menu', 'M', () => engine.setMode('menu'));

    this.root = element(
      'div',
      'hud',
      element(
        'header',
        'hud-top',
        element('div', 'place panel', this.modeName, this.place),
        element('div', 'hud-actions', this.playActions, this.observeActions, menuButton),
        element('div', 'performance panel', this.frameRate, this.frameDetail),
      ),
      this.debug.root,
      this.inspection,
      this.crosshair,
      this.gauge,
      element('div', 'hud-bottom', this.notice, this.hint, this.simulation.root),
    );

    const showDebug = (): void => {
      this.root.classList.toggle('show-debug', configuration.settings.showDebugPanel);
    };
    showDebug();
    showView();
    configuration.onChange((_, changed) => {
      if (changed.has('showDebugPanel')) showDebug();
      if (changed.has('view')) showView();
    });

    const { events } = engine;
    events.on('modeChanged', ({ mode }) => this.showMode(mode));
    events.on('captureChanged', (captured) => {
      this.captured = captured;
      this.root.classList.toggle('is-captured', captured);
      this.showHint();
    });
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
    this.playActions.hidden = mode !== 'play';
    this.observeActions.hidden = mode !== 'observe';
    this.showHint();
  }

  /** Lists the keys of the current mode. Once the mouse steers the view, the list fades away. */
  private showHint(): void {
    const { view } = this.configuration.settings;
    const keys =
      this.mode === 'observe'
        ? 'W A S D fly, Q and E down and up, wheel for speed, click to inspect, B to become the player where you point'
        : `W A S D walk, Shift run, Space jump. Hold the left or right mouse button (or Q, E) to fire a hook; Space reels in, Shift gives gas. F or the middle button slashes. ${
            view === 'third' ? 'Wheel moves the camera, C for first person' : 'C for third person'
          }, V to leave the body`;
    setText(this.hint, this.captured ? keys : `Click the world to look around. ${keys}`);
    this.hint.classList.remove('is-gone');
    clearTimeout(this.hintTimer);
    if (!this.captured) return;
    this.hintTimer = setTimeout(() => this.hint.classList.add('is-gone'), HINT_MILLISECONDS);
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
    const rows: [string, string][] = [...report.details, ['Elevation', `${report.height.toFixed(0)} m`]];
    if (report.slopeDegrees !== null) rows.push(['Slope', `${report.slopeDegrees.toFixed(0)}°`]);
    rows.push(
      ['Distance', `${report.distance.toFixed(0)} m`],
      ['Position', `${report.x.toFixed(0)} east, ${(-report.z).toFixed(0)} north`],
      ['Cell', `${address.cellX}, ${address.cellZ}`],
      ['Region', `${address.regionX}, ${address.regionZ}`],
    );
    const list = element('dl', 'debug-list');
    for (const [name, value] of rows) list.append(element('dt', '', name), element('dd', '', value));
    this.inspection.replaceChildren(
      element('h3', '', report.name),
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
    const { gear } = status;
    this.gasFill.style.transform = `scaleX(${gear.gas.toFixed(3)})`;
    this.gauge.classList.toggle('is-low', gear.gas < 0.2);
    setText(this.gasValue, `${Math.round(gear.gas * 100)}%`);
    this.hookLights[0].dataset.state = gear.left;
    this.hookLights[1].dataset.state = gear.right;
    this.crosshair.dataset.aim = this.mode === 'play' ? gear.aim : '';
    if (this.root.classList.contains('show-debug')) this.debug.update(status, clock);
  }
}
