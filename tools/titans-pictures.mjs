/**
 * Paints the one picture that all Titans share, for build-titans.mjs, in an invisible Chrome
 * window: their hair styles, eyebrows and eyes. Their skin is not painted; the game makes it.
 * Two pictures come out, like the townspeople's: colours, and a "detail" picture whose blue
 * part holds the shape of single hairs (red and green stay flat).
 * Hair and eyebrows are painted grey, so that every Titan has its own hair colour.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

const asUrl = (path) => `data:image/png;base64,${readFileSync(path).toString('base64')}`;

/**
 * @param regions where each original goes, as in human-builder.mjs: `to` in pixels, `from` as shares
 * @param sources the file (without ".png") of every region, inside the asset pack
 */
export async function paintTitans({ regions, size, packFolder, sources, target }) {
  const urls = Object.fromEntries(Object.entries(sources).map(([name, path]) => [name, asUrl(join(packFolder, `${path}.png`))]));
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const page = await browser.newPage();
    const results = await page.evaluate(paint, { size, regions, urls });
    for (const [kind, url] of Object.entries(results)) {
      writeFileSync(join(target, `titans_${kind}.jpg`), Buffer.from(url.split(',')[1], 'base64'));
    }
  } finally {
    await browser.close();
  }
}

/** Runs inside the browser, so it cannot use anything defined outside it. */
async function paint({ size, regions, urls }) {
  const load = async (url) => {
    const image = new Image();
    image.src = url;
    await image.decode();
    return image;
  };
  const images = Object.fromEntries(await Promise.all(Object.entries(urls).map(async ([name, url]) => [name, await load(url)])));
  const canvasOf = (width, height) => {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const pen = canvas.getContext('2d', { willReadFrequently: true });
    pen.imageSmoothingQuality = 'high';
    return [canvas, pen];
  };
  /** The wanted part of an original, at the size it will have in the combined picture. */
  const cut = (image, name) => {
    const { to, from } = regions[name];
    const [canvas, pen] = canvasOf(to[2], to[3]);
    let source = image;
    let [sw, sh] = [image.naturalWidth, image.naturalHeight];
    // Shrinking in halves keeps fine detail from sparkling.
    while ((sw * from[2]) / to[2] > 2) {
      const [half, halfPen] = canvasOf(sw / 2, sh / 2);
      halfPen.drawImage(source, 0, 0, sw / 2, sh / 2);
      source = half;
      sw /= 2;
      sh /= 2;
    }
    pen.drawImage(source, from[0] * sw, from[1] * sh, from[2] * sw, from[3] * sh, 0, 0, to[2], to[3]);
    return [canvas, pen];
  };
  const pixelsOf = (pen) => pen.getImageData(0, 0, pen.canvas.width, pen.canvas.height);
  const eachPixel = (pen, change) => {
    const picture = pixelsOf(pen);
    for (let i = 0; i < picture.data.length; i += 4) change(picture.data, i);
    pen.putImageData(picture, 0, 0);
  };
  const toLinear = (value) => Math.pow(value / 255, 2.2);
  const toStored = (value) => Math.max(0, Math.min(255, Math.pow(Math.max(0, value), 1 / 2.2) * 255));
  const lightOf = (data, i) => 0.21 * toLinear(data[i]) + 0.72 * toLinear(data[i + 1]) + 0.07 * toLinear(data[i + 2]);

  const [colour, colourPen] = canvasOf(size, size);
  const [detail, detailPen] = canvasOf(size, size);
  colourPen.fillStyle = '#909090';
  colourPen.fillRect(0, 0, size, size);
  // A flat surface, not there at all: only hair and eyebrows are cut out.
  detailPen.fillStyle = 'rgb(128,128,0)';
  detailPen.fillRect(0, 0, size, size);
  const place = (canvas, name, background) => {
    const [x, y, w, h] = regions[name].to;
    colourPen.save();
    colourPen.beginPath();
    colourPen.rect(x, y, w, h);
    colourPen.clip();
    colourPen.fillStyle = background;
    colourPen.fillRect(x, y, w, h);
    // Drawn blurred underneath, colours spread outwards and leave no dark fringes.
    for (const blur of [16, 8, 4, 2]) {
      colourPen.filter = `blur(${blur}px)`;
      for (let i = 0; i < 5; i += 1) colourPen.drawImage(canvas, x, y);
    }
    colourPen.filter = 'none';
    colourPen.drawImage(canvas, x, y);
    colourPen.restore();
  };
  const placeShape = (pen, name) => {
    const [x, y] = regions[name].to;
    eachPixel(pen, (data, i) => {
      const a = data[i + 3];
      data[i] = 128;
      data[i + 1] = 128;
      data[i + 2] = a;
      data[i + 3] = 255;
    });
    detailPen.drawImage(pen.canvas, x, y);
  };
  /** Grey with the light and dark of the original, around a middle value. */
  const neutral = (pen, middle) => {
    const strands = pixelsOf(pen).data;
    let sum = 0;
    let count = 1;
    for (let i = 0; i < strands.length; i += 4) {
      if (strands[i + 3] < 128) continue;
      sum += lightOf(strands, i);
      count += 1;
    }
    eachPixel(pen, (data, i) => {
      const value = toStored(middle * Math.min(2, Math.pow(lightOf(data, i) / (sum / count), 0.7)));
      data[i] = value;
      data[i + 1] = value;
      data[i + 2] = value;
    });
  };

  for (const name of Object.keys(regions)) {
    if (name.startsWith('hair ') || name.startsWith('brows ')) {
      const [canvas, pen] = cut(images[name], name);
      neutral(pen, 0.4);
      place(canvas, name, '#909090');
      placeShape(pen, name);
    } else if (name.startsWith('eyes ')) {
      const [canvas, pen] = cut(images[name], name);
      // The original brown iris is wine red; people have brown ones.
      if (name.endsWith('brown')) {
        eachPixel(pen, (data, i) => {
          const coloured = Math.min(1, Math.max(0, (data[i] - Math.max(data[i + 1], data[i + 2])) / 40 - 0.3));
          if (coloured === 0) return;
          const light = (0.45 * data[i] + 0.4 * data[i + 1] + 0.15 * data[i + 2]) * 1.2;
          [1.1, 0.8, 0.52].forEach((share, k) => {
            data[i + k] = Math.min(255, data[i + k] * (1 - coloured) + light * share * coloured);
          });
        });
      }
      place(canvas, name, '#b9b4ab');
    }
  }
  return { colour: colour.toDataURL('image/jpeg', 0.9), detail: detail.toDataURL('image/jpeg', 0.9) };
}
