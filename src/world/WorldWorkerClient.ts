import type {
  EnvironmentData,
  EnvironmentRequest,
  MaterialTextureData,
  TextureRequest,
  TextureResponse,
  WorldData,
  WorldRequest,
  WorldResponse,
} from '../workers/protocol';

interface Pending<T> {
  resolve: (value: T) => void;
  reject: (reason: Error) => void;
}

/** Talks to the background worker that generates land and calculates the sky. */
export class WorldWorkerClient {
  private readonly worker = new Worker(new URL('../workers/world.worker.ts', import.meta.url), {
    type: 'module',
  });
  private pendingWorld: Pending<WorldData> | null = null;
  private pendingEnvironment: Pending<EnvironmentData> | null = null;
  private onProgress: (fraction: number, stage: string) => void = () => {};

  constructor() {
    this.worker.onmessage = (event: MessageEvent<WorldResponse>) => this.receive(event.data);
    this.worker.onerror = (event) =>
      this.failAll(new Error(`The world generator stopped: ${event.message || 'unknown reason'}`));
  }

  get busyWithEnvironment(): boolean {
    return this.pendingEnvironment !== null;
  }

  generate(seed: string, onProgress: (fraction: number, stage: string) => void): Promise<WorldData> {
    if (this.pendingWorld) return Promise.reject(new Error('A world is already being generated'));
    this.onProgress = onProgress;
    return new Promise((resolve, reject) => {
      this.pendingWorld = { resolve, reject };
      this.send({ type: 'generate', seed });
    });
  }

  updateEnvironment(request: Omit<EnvironmentRequest, 'type'>): Promise<EnvironmentData> {
    if (this.pendingEnvironment) {
      return Promise.reject(new Error('The sky is already being calculated'));
    }
    return new Promise((resolve, reject) => {
      this.pendingEnvironment = { resolve, reject };
      this.send({ type: 'environment', ...request });
    });
  }

  private send(message: WorldRequest): void {
    this.worker.postMessage(message);
  }

  private receive(message: WorldResponse): void {
    if (message.type === 'progress') {
      this.onProgress(message.fraction, message.stage);
    } else if (message.type === 'world') {
      const pending = this.pendingWorld;
      this.pendingWorld = null;
      pending?.resolve(message.data);
    } else if (message.type === 'environment') {
      const pending = this.pendingEnvironment;
      this.pendingEnvironment = null;
      pending?.resolve(message.data);
    } else {
      this.failAll(new Error(message.message));
    }
  }

  private failAll(error: Error): void {
    const world = this.pendingWorld;
    const environment = this.pendingEnvironment;
    this.pendingWorld = null;
    this.pendingEnvironment = null;
    world?.reject(error);
    environment?.reject(error);
    if (!world && !environment) console.error(error);
  }
}

/** Loads and packs material photos in a temporary worker, which closes afterwards to free memory. */
export function loadMaterialTextures(request: TextureRequest): Promise<MaterialTextureData> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('../workers/textures.worker.ts', import.meta.url), {
      type: 'module',
    });
    worker.onmessage = (event: MessageEvent<TextureResponse>) => {
      worker.terminate();
      if (event.data.type === 'textures') resolve(event.data.data);
      else reject(new Error(event.data.message));
    };
    worker.onerror = (event) => {
      worker.terminate();
      reject(new Error(`Loading the material textures failed: ${event.message || 'unknown reason'}`));
    };
    worker.postMessage(request);
  });
}
