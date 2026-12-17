import type { WorldData } from '../workers/protocol';
import type { StorageBackend } from './SaveManager';

const WORLD_KEY = 'world';

interface WorldRecord {
  version: string;
  data: WorldData;
}

/**
 * Keeps the last world on this computer. Creating one takes half a minute or more on a
 * small computer; opening a kept one takes a moment.
 */
export class WorldStore {
  /** @param version changes whenever the code that creates worlds does, which makes kept worlds outdated */
  constructor(
    private readonly backend: StorageBackend,
    private readonly version: string,
  ) {}

  /** The kept world, if it is the one asked for. Trouble with the storage only means creating it anew. */
  async load(seed: string): Promise<WorldData | null> {
    try {
      const record = (await this.backend.get(WORLD_KEY)) as WorldRecord | undefined;
      return record?.version === this.version && record.data?.seed === seed ? record.data : null;
    } catch (error) {
      console.info('The kept world could not be read:', error);
      return null;
    }
  }

  async save(data: WorldData): Promise<void> {
    try {
      await this.backend.set(WORLD_KEY, { version: this.version, data } satisfies WorldRecord);
    } catch (error) {
      console.info('The world could not be kept:', error);
    }
  }
}
