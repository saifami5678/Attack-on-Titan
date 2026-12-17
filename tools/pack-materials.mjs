/**
 * Prepares the photographed materials for the graphics chip, once, so that the game does
 * not have to do it at every start:   node tools/pack-materials.mjs
 *
 * Each material comes as four photos. The useful channels are combined into two pictures,
 * made smaller step by step for things further away, and packed as BC7 (see
 * src/rendering/Bc7.ts). The result is two files in public/assets/materials:
 *   base.bin    everything up to 512 pixels per side: all that Performance needs
 *   sharp.bin   only the 1024 pixel pictures: loaded in addition for the other settings
 * plus materials.json, which describes them.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { pack } from '../src/rendering/Bc7.ts';
import { GROUND_LAYERS } from '../src/world/GroundRules.ts';

const STRUCTURE_LAYERS = [
  'medieval_blocks_03',
  'castle_wall_varriation',
  'white_plaster_rough_01',
  'clay_roof_tiles_03',
  'weathered_brown_planks',
];
const SETS = { ground: GROUND_LAYERS, structures: STRUCTURE_LAYERS };
const FULL = 1024;
const BASE = 512;

const source = (set, file) => fileURLToPath(new URL(`../art/materials/${set}/${file}`, import.meta.url));
const target = fileURLToPath(new URL('../public/assets/materials/', import.meta.url));
mkdirSync(target, { recursive: true });

const toLinear = Float64Array.from({ length: 256 }, (_, i) => {
  const s = i / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
});
const toScreen = (value) => 255 * (value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055);

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage();

/** Lets Chrome unpack a photo into raw pixels. */
async function pixelsOf(path) {
  const text = await page.evaluate(async ([data, size]) => {
    const blob = await (await fetch(`data:image/jpeg;base64,${data}`)).blob();
    const bitmap = await createImageBitmap(blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
    const canvas = new OffscreenCanvas(size, size);
    const pen = canvas.getContext('2d', { willReadFrequently: true });
    pen.imageSmoothingQuality = 'high';
    pen.drawImage(bitmap, 0, 0, size, size);
    const bytes = new Uint8Array(pen.getImageData(0, 0, size, size).data.buffer);
    let result = '';
    for (let i = 0; i < bytes.length; i += 32768) result += String.fromCharCode(...bytes.subarray(i, i + 32768));
    return btoa(result);
  }, [readFileSync(path).toString('base64'), FULL]);
  return Buffer.from(text, 'base64');
}

/** Combines four photos into a colour picture (with height) and a detail picture (bumps, roughness, crevices). */
async function combine(set, name) {
  const [diffuse, normal, arm, height] = await Promise.all(
    ['diff', 'nor', 'arm', 'disp'].map((kind) => pixelsOf(source(set, `${name}_${kind}.jpg`))),
  );
  const texels = FULL * FULL;
  const colour = new Float64Array(texels * 4);
  const detail = new Float64Array(texels * 4);
  let low = 255;
  let high = 0;
  for (let i = 0; i < texels; i += 1) {
    low = Math.min(low, height[i * 4]);
    high = Math.max(high, height[i * 4]);
  }
  const sum = [0, 0, 0];
  for (let i = 0; i < texels; i += 1) {
    const o = i * 4;
    for (let c = 0; c < 3; c += 1) {
      colour[o + c] = toLinear[diffuse[o + c]];
      sum[c] += colour[o + c];
    }
    // Heights use the full range, so every material blends equally well.
    colour[o + 3] = ((height[o] - low) * 255) / Math.max(1, high - low);
    detail[o] = normal[o];
    detail[o + 1] = normal[o + 1];
    detail[o + 2] = arm[o + 1];
    detail[o + 3] = arm[o];
  }
  return { colour, detail, average: sum.map((value) => value / texels) };
}

function halve(pixels, size) {
  const half = size / 2;
  const out = new Float64Array(half * half * 4);
  for (let y = 0; y < half; y += 1) {
    for (let x = 0; x < half; x += 1) {
      for (let c = 0; c < 4; c += 1) {
        const at = (y * 2 * size + x * 2) * 4 + c;
        out[(y * half + x) * 4 + c] = (pixels[at] + pixels[at + 4] + pixels[at + size * 4] + pixels[at + size * 4 + 4]) / 4;
      }
    }
  }
  return out;
}

/** Packs a picture and all its smaller copies, largest first. */
function packAll(pixels, isColour) {
  const levels = [];
  for (let size = FULL, now = pixels; ; size /= 2) {
    const shown = isColour ? now.map((value, i) => (i % 4 === 3 ? value : toScreen(value))) : now;
    levels.push(Buffer.from(pack(shown, size)));
    if (size === 1) return levels;
    now = halve(now, size);
  }
}

const description = { format: 'bc7', fullSize: FULL, baseSize: BASE, sets: {} };
const base = [];
const sharp = [];
let baseAt = 0;
let sharpAt = 0;
for (const [set, names] of Object.entries(SETS)) {
  const averages = [];
  const layers = { colour: [], detail: [] };
  for (const name of names) {
    const started = Date.now();
    const { colour, detail, average } = await combine(set, name);
    averages.push(...average);
    layers.colour.push(packAll(colour, true));
    layers.detail.push(packAll(detail, false));
    console.log(`${set}/${name}: ${((Date.now() - started) / 1000).toFixed(1)} s`);
  }
  const places = {};
  for (const [kind, packed] of Object.entries(layers)) {
    // The graphics chip wants all materials of one size together.
    places[kind] = { sharp: sharpAt, base: baseAt };
    packed[0].forEach((_, level) => {
      const bytes = Buffer.concat(packed.map((levels) => levels[level]));
      if (FULL >> level > BASE) {
        sharp.push(bytes);
        sharpAt += bytes.length;
      } else {
        base.push(bytes);
        baseAt += bytes.length;
      }
    });
  }
  description.sets[set] = { names: [...names], averages, places };
}
await browser.close();

const files = { base: Buffer.concat(base), sharp: Buffer.concat(sharp) };
description.files = Object.fromEntries(
  Object.entries(files).map(([name, bytes]) => {
    writeFileSync(`${target}${name}.bin`, bytes);
    // The mark changes with the content, so an old copy in a browser is never mistaken for the new one.
    return [name, { bytes: bytes.length, mark: createHash('sha256').update(bytes).digest('hex').slice(0, 12) }];
  }),
);
writeFileSync(`${target}materials.json`, `${JSON.stringify(description, null, 1)}\n`);
for (const [name, bytes] of Object.entries(files)) console.log(`${name}.bin: ${(bytes.length / 1e6).toFixed(1)} MB`);
