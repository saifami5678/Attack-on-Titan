import './ui/styles.css';
import { Configuration } from './core/Configuration';
import { Engine } from './core/Engine';
import { IndexedDbBackend, MemoryBackend, SaveManager, type StorageBackend } from './storage/SaveManager';
import { WorldStore } from './storage/WorldStore';
import { HUD } from './ui/HUD';
import { MainMenu } from './ui/MainMenu';
import { element, setText } from './ui/dom';

function findElement<T extends HTMLElement>(id: string, type: new () => T): T {
  const node = document.getElementById(id);
  if (!(node instanceof type)) throw new Error(`The page is missing its #${id} element`);
  return node;
}

async function openStorage(): Promise<StorageBackend> {
  try {
    return await IndexedDbBackend.open();
  } catch (error) {
    console.warn('Settings will not be remembered after closing this page:', error);
    return new MemoryBackend();
  }
}

/** The screen shown while the world is being created, and for serious problems. */
class LoadingScreen {
  private readonly stage = element('p', 'loading-stage', 'Starting');
  private readonly bar = element('div', 'loading-fill');
  private readonly percent = element('span', 'loading-percent', '0%');

  constructor(private readonly root: HTMLElement) {
    const track = element('div', 'loading-track', this.bar);
    root.replaceChildren(
      element(
        'div',
        'loading-content',
        element('p', 'title', element('span', 'title-first', 'TITAN'), ' WORLD'),
        track,
        element('div', 'loading-row', this.stage, this.percent),
      ),
    );
  }

  show(fraction: number, stage: string): void {
    this.root.classList.add('is-open');
    this.bar.style.transform = `scaleX(${fraction})`;
    setText(this.stage, stage);
    setText(this.percent, `${Math.round(fraction * 100)}%`);
  }

  hide(): void {
    this.root.classList.remove('is-open');
  }

  fail(message: string): void {
    const reload = element('button', 'plain-button', 'Reload');
    reload.type = 'button';
    reload.addEventListener('click', () => location.reload());
    this.root.classList.add('is-open');
    this.root.replaceChildren(
      element(
        'div',
        'loading-content',
        element('h1', '', 'TITAN WORLD had to stop'),
        element('p', 'loading-stage', message),
        reload,
      ),
    );
  }
}

async function main(): Promise<void> {
  const canvas = findElement('view', HTMLCanvasElement);
  const overlay = findElement('interface', HTMLElement);
  const loading = new LoadingScreen(findElement('loading', HTMLElement));
  try {
    const storage = await openStorage();
    const saves = new SaveManager(storage, (error) =>
      console.error('Settings could not be saved:', error),
    );
    const configuration = new Configuration(await saves.loadSettings());
    configuration.onChange((settings) => saves.scheduleSettingsSave(settings));
    window.addEventListener('pagehide', () => void saves.flush());

    const engine = new Engine(canvas, configuration, new WorldStore(storage, __WORLD_VERSION__));
    engine.events.on('buildProgress', ({ fraction, stage }) => loading.show(fraction, stage));
    engine.events.on('worldReady', () => loading.hide());
    engine.events.on('failed', (message) => loading.fail(message));
    overlay.append(new HUD(engine, configuration).root, new MainMenu(engine, configuration).root);

    // Lets the automatic app tests read positions and timings.
    if (new URLSearchParams(location.search).has('automation')) {
      Object.assign(window, { titanWorld: { engine, configuration, saves } });
    }
    await engine.start();
  } catch (error) {
    console.error(error);
    loading.fail(error instanceof Error ? error.message : String(error));
  }
}

void main();
