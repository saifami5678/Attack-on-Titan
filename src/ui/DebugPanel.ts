import type { EngineStatus } from '../core/Engine';
import type { SimulationClock } from '../simulation/SimulationClock';
import { element, setText } from './dom';

interface MemoryInfo {
  usedJSHeapSize: number;
}

/** Technical readings for finding problems and measuring speed. Toggle with F3. */
export class DebugPanel {
  readonly root: HTMLElement;
  private readonly values = new Map<string, HTMLElement>();

  constructor() {
    this.root = element('section', 'debug-panel panel');
    this.root.setAttribute('aria-label', 'Debug information');
    this.addGroup('Speed', ['Frame', 'Processor', 'Graphics chip', 'Physics']);
    this.addGroup('Picture', ['Resolution', 'Draw calls', 'Triangles', 'GPU objects', 'Exposure']);
    this.addGroup('World', ['View', 'Player', 'Body', 'Cell', 'Land detail', 'Rocks', 'Trees', 'Buildings', 'Townspeople', 'Titans', 'Gear']);
    this.addGroup('Simulation', ['Updates', 'Rate', 'Sky calculation', 'World built in']);
    this.addGroup('Sound', ['Sound', 'Loudest', 'Music']);
    this.addGroup('System', ['Memory', 'Chip']);
  }

  private addGroup(title: string, names: string[]): void {
    const list = element('dl', 'debug-list');
    for (const name of names) {
      const value = element('dd');
      this.values.set(name, value);
      list.append(element('dt', '', name), value);
    }
    this.root.append(element('h3', '', title), list);
  }

  private set(name: string, text: string): void {
    const node = this.values.get(name);
    if (node) setText(node, text);
  }

  update(status: EngineStatus, clock: SimulationClock): void {
    const { render, position, address, body } = status;
    const ms = (value: number): string => `${value.toFixed(1)} ms`;
    const place = (p: { x: number; y: number; z: number }): string =>
      `${p.x.toFixed(1)}, ${p.y.toFixed(1)}, ${p.z.toFixed(1)}`;
    this.set('Frame', `${ms(status.frameMilliseconds)} (${status.framesPerSecond.toFixed(0)} fps)`);
    this.set('Processor', ms(status.cpuMilliseconds));
    this.set(
      'Graphics chip',
      render.gpuMilliseconds === null ? 'not measurable' : ms(render.gpuMilliseconds),
    );
    this.set('Physics', `${status.physicsMilliseconds.toFixed(2)} ms per step`);
    this.set('Resolution', `${render.width} × ${render.height}`);
    this.set('Draw calls', String(render.drawCalls));
    this.set('Triangles', render.triangles.toLocaleString('en'));
    this.set('GPU objects', `${render.geometries} shapes, ${render.textures} textures`);
    this.set('Exposure', status.exposure.toFixed(2));
    this.set('View', place(position));
    this.set('Player', body ? place(body) : 'not in the world yet');
    if (body) {
      const carried = { ground: 'on the ground', air: 'in the air', water: 'swimming' }[body.medium];
      this.set('Body', body.waterDepth > 0 ? `${carried}, water ${body.waterDepth.toFixed(2)} m` : carried);
    }
    this.set(
      'Cell',
      `${address.cellX},${address.cellZ} in region ${address.regionX},${address.regionZ}`,
    );
    this.set('Land detail', status.terrainLevels.join(' / '));
    this.set(
      'Rocks',
      `${status.rocks.visible} drawn of ${status.rocks.total}, ${status.solidRocks} solid`,
    );
    this.set(
      'Trees',
      `${status.trees.solid} detailed of ${status.trees.total.toLocaleString('en')}, ${status.solidTrunks} solid`,
    );
    this.set('Buildings', `${status.solidBuildingParts.toLocaleString('en')} solid parts`);
    const people = status.townspeople;
    this.set(
      'Townspeople',
      `${people.drawn} drawn (${people.detailed} in detail), ${people.outside} of ${people.total} outside, ${people.walking} walking, ${people.sheltered} sheltering, ${people.solid} solid`,
    );
    const { titans } = status;
    this.set(
      'Titans',
      titans.present === 0
        ? 'none'
        : `${titans.present} in the land, ${titans.drawn} drawn, nearest ${Math.round(titans.nearest)} m, ${titans.following} following you`,
    );

    const { gear } = status;
    this.set(
      'Gear',
      `gas ${Math.round(gear.gas * 100)}%, left ${gear.left}, right ${gear.right}, aim ${gear.aim}${
        gear.aim === 'out of reach' ? '' : ` at ${gear.aimDistance.toFixed(0)} m`
      }${gear.flying ? ', flying' : ''}`,
    );

    this.set('Updates', status.simulationSteps.toLocaleString('en'));
    this.set('Rate', clock.paused ? 'paused' : `${clock.rate.toFixed(0)} s per second`);
    this.set('Sky calculation', ms(status.environmentMilliseconds));
    this.set('World built in', `${(status.generationMilliseconds / 1000).toFixed(1)} s`);
    const { sound } = status;
    const problems = sound.failed.length > 0 ? `, ${sound.failed.length} failed` : '';
    this.set('Sound', `${sound.state}, ${sound.loaded} of ${sound.expected} recordings${problems}`);
    const loudest = Object.entries(sound.levels)
      .filter(([, level]) => level > 0.02)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([name, level]) => `${name} ${level.toFixed(2)}`);
    this.set('Loudest', loudest.length > 0 ? loudest.join(', ') : 'quiet');
    const { music } = sound;
    this.set(
      'Music',
      music.piece ?? (music.state === 'resting' ? `quiet for ${Math.ceil(music.silenceLeft)} s more` : music.state),
    );
    const memory = (performance as Performance & { memory?: MemoryInfo }).memory;
    this.set(
      'Memory',
      memory ? `${(memory.usedJSHeapSize / 1_048_576).toFixed(0)} MB` : 'not reported',
    );
    this.set('Chip', shortChipName(status.graphicsChip));
  }
}

/** "ANGLE (Intel, Intel(R) UHD Graphics 615 (0x591C) Direct3D11 ..." -> "Intel(R) UHD Graphics 615" */
export function shortChipName(full: string): string {
  const match = /^ANGLE \([^,]+, (.+?)(?: \(0x[0-9A-Fa-f]+\))?(?: Direct3D.*|, .*)?\)?$/.exec(full);
  return match ? match[1] : full;
}
