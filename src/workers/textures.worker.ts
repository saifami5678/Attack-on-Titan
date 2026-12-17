/// <reference lib="webworker" />
import { packedSize, unpack } from '../rendering/Bc7';
import type { UnpackRequest, UnpackResponse } from './protocol';

/** Unpacks ready-made pictures for the rare graphics chip that cannot read them itself. */
declare const self: DedicatedWorkerGlobalScope;

self.onmessage = (event: MessageEvent<UnpackRequest>): void => {
  let message: UnpackResponse;
  try {
    const { bytes, size, layers } = event.data;
    const pixels = new Uint8Array(size * size * 4 * layers);
    const step = packedSize(size);
    for (let layer = 0; layer < layers; layer += 1) {
      pixels.set(unpack(bytes.subarray(layer * step, (layer + 1) * step), size), layer * size * size * 4);
    }
    message = { type: 'unpacked', pixels };
    self.postMessage(message, [pixels.buffer]);
  } catch (error) {
    message = { type: 'error', message: error instanceof Error ? error.message : String(error) };
    self.postMessage(message);
  }
};
