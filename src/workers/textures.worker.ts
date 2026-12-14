/// <reference lib="webworker" />
import type { GroundTextureData, TextureRequest, TextureResponse } from './protocol';

/**
 * Loads the photographed ground textures and packs them tightly. Each material
 * arrives as four images; graphics chips can only use a limited number at once, so
 * the useful channels are combined into two images per material.
 */
declare const self: DedicatedWorkerGlobalScope;

async function loadPixels(url: string, size: number): Promise<Uint8ClampedArray> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Could not load texture ${url} (status ${response.status})`);
  // Keep stored values untouched: no colour management, no transparency adjustments.
  const bitmap = await createImageBitmap(await response.blob(), {
    colorSpaceConversion: 'none',
    premultiplyAlpha: 'none',
  });
  const canvas = new OffscreenCanvas(size, size);
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('The browser could not create a canvas for textures');
  context.imageSmoothingQuality = 'high';
  context.drawImage(bitmap, 0, 0, size, size);
  bitmap.close();
  return context.getImageData(0, 0, size, size).data;
}

async function pack(request: TextureRequest): Promise<GroundTextureData> {
  const { baseUrl, names, size } = request;
  const texels = size * size;
  const colour = new Uint8Array(texels * 4 * names.length);
  const detail = new Uint8Array(texels * 4 * names.length);
  const averages: number[] = [];
  const toLinear = new Float32Array(256);
  for (let i = 0; i < 256; i += 1) {
    const s = i / 255;
    toLinear[i] = s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  }

  for (let layer = 0; layer < names.length; layer += 1) {
    const name = names[layer];
    const [diffuse, normal, arm, height] = await Promise.all(
      ['diff', 'nor', 'arm', 'disp'].map((kind) =>
        loadPixels(`${baseUrl}${name}_${kind}.jpg`, size),
      ),
    );
    const offset = layer * texels * 4;
    const sum = [0, 0, 0];

    // Stretch heights to the full range so every material blends equally well.
    let low = 255;
    let high = 0;
    for (let i = 0; i < texels; i += 1) {
      const value = height[i * 4];
      if (value < low) low = value;
      if (value > high) high = value;
    }
    const heightScale = 255 / Math.max(1, high - low);

    for (let i = 0; i < texels; i += 1) {
      const p = i * 4;
      const o = offset + p;
      colour[o] = diffuse[p];
      colour[o + 1] = diffuse[p + 1];
      colour[o + 2] = diffuse[p + 2];
      colour[o + 3] = (height[p] - low) * heightScale;
      detail[o] = normal[p];
      detail[o + 1] = normal[p + 1];
      detail[o + 2] = arm[p + 1];
      detail[o + 3] = arm[p];
      sum[0] += toLinear[diffuse[p]];
      sum[1] += toLinear[diffuse[p + 1]];
      sum[2] += toLinear[diffuse[p + 2]];
    }
    averages.push(sum[0] / texels, sum[1] / texels, sum[2] / texels);
  }
  return { size, layers: names.length, colour, detail, averages };
}

self.onmessage = async (event: MessageEvent<TextureRequest>): Promise<void> => {
  let message: TextureResponse;
  try {
    const data = await pack(event.data);
    message = { type: 'textures', data };
    self.postMessage(message, [data.colour.buffer, data.detail.buffer]);
  } catch (error) {
    message = { type: 'error', message: error instanceof Error ? error.message : String(error) };
    self.postMessage(message);
  }
};
