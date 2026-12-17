/// <reference lib="webworker" />
import { bakePoses, FLOATS_PER_ROW } from '../people/CrowdPoses';
import { ROWS_PER_FIGURE } from '../people/Clips';
import type { PosesRequest, PosesResponse } from './protocol';

/** Calculates the movements of the townspeople, which takes a few seconds, away from the drawing. */
declare const self: DedicatedWorkerGlobalScope;

self.onmessage = (event: MessageEvent<PosesRequest>): void => {
  let message: PosesResponse;
  try {
    const { figures } = event.data;
    const size = ROWS_PER_FIGURE * FLOATS_PER_ROW;
    const rows = new Float32Array(size * figures.length);
    const strides = figures.map((figure, i) => {
      const baked = bakePoses(figure);
      rows.set(baked.rows, i * size);
      return baked.stride;
    });
    message = { type: 'baked', rows, strides };
    self.postMessage(message, [rows.buffer]);
  } catch (error) {
    message = { type: 'error', message: error instanceof Error ? error.message : String(error) };
    self.postMessage(message);
  }
};
