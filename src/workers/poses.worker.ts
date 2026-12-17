/// <reference lib="webworker" />
import { bakePoses, FLOATS_PER_ROW, rowsPerFigure } from '../people/CrowdPoses';
import type { PosesRequest, PosesResponse } from './protocol';

/** Calculates the movements of townspeople or Titans, which takes a few seconds, away from the drawing. */
declare const self: DedicatedWorkerGlobalScope;

self.onmessage = (event: MessageEvent<PosesRequest>): void => {
  let message: PosesResponse;
  try {
    const { figures } = event.data;
    const sizes = figures.map(({ kind }) => rowsPerFigure(kind) * FLOATS_PER_ROW);
    const rows = new Float32Array(sizes.reduce((sum, size) => sum + size, 0));
    const strides: number[] = [];
    const runStrides: number[] = [];
    let at = 0;
    figures.forEach((figure, i) => {
      const baked = bakePoses(figure);
      rows.set(baked.rows, at);
      at += sizes[i];
      strides.push(baked.stride);
      runStrides.push(baked.runStride);
    });
    message = { type: 'baked', rows, strides, runStrides };
    self.postMessage(message, [rows.buffer]);
  } catch (error) {
    message = { type: 'error', message: error instanceof Error ? error.message : String(error) };
    self.postMessage(message);
  }
};
