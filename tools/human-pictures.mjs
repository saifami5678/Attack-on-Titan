/**
 * Paints the combined pictures for build-human.mjs in an invisible Chrome window: one
 * with colours, and one that holds the folds of the cloth (red and green) and the shape
 * of single hairs (blue).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

const asUrl = (path) => `data:image/png;base64,${readFileSync(path).toString('base64')}`;

export async function paintPictures({ people, regions, size, packFolder, target }) {
  const picture = (path) => asUrl(join(packFolder, `${path}.png`));
  const suit = 'clothes/male_casualsuit05/male_casualsuit05';
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    for (const [name, person] of Object.entries(people)) {
      const page = await browser.newPage();
      const results = await page.evaluate(paint, {
        size,
        regions,
        woman: person.sex === 'female',
        urls: {
          skin: picture(`skins/${person.skin}`),
          suit: picture(`${suit}_diffuse`),
          folds: picture(`${suit}_normal`),
          shade: picture(`${suit}_ao`),
          boots: picture('clothes/shoes03/shoes03_diffuse'),
          hair: picture(`hair/${person.hair}/${person.hairPicture}`),
          eyes: picture('eyes/materials/brown_eye'),
          brows: picture(`eyebrows/${person.brow}/${person.brow}`),
          lashes: picture('eyelashes/eyelashes01/eyelashes01'),
        },
      });
      for (const [kind, url] of Object.entries(results)) {
        writeFileSync(join(target, `${name}_${kind}.jpg`), Buffer.from(url.split(',')[1], 'base64'));
      }
      await page.close();
    }
  } finally {
    await browser.close();
  }
}

/** Runs inside the browser, so it cannot use anything defined outside it. */
async function paint({ size, regions, woman, urls }) {
  const load = async (url) => {
    const image = new Image();
    image.src = url;
    await image.decode();
    return image;
  };
  const images = Object.fromEntries(
    await Promise.all(Object.entries(urls).map(async ([name, url]) => [name, await load(url)])),
  );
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
    const [w, h] = [image.naturalWidth, image.naturalHeight];
    // Shrinking in halves keeps fine detail from sparkling.
    let source = image;
    let [sw, sh] = [w, h];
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
  const eachPixel = (pen, change) => {
    const { width, height } = pen.canvas;
    const picture = pen.getImageData(0, 0, width, height);
    const { data } = picture;
    for (let i = 0; i < data.length; i += 4) change(data, i, (i / 4) % width, Math.floor(i / 4 / width));
    pen.putImageData(picture, 0, 0);
  };
  const [colour, colourPen] = canvasOf(size, size);
  const [detail, detailPen] = canvasOf(size, size);
  // A flat surface, fully there.
  detailPen.fillStyle = 'rgb(128,128,255)';
  detailPen.fillRect(0, 0, size, size);
  const place = (canvas, name, background) => {
    const [x, y, w, h] = regions[name].to;
    colourPen.save();
    colourPen.beginPath();
    colourPen.rect(x, y, w, h);
    colourPen.clip();
    if (background) {
      colourPen.fillStyle = background;
      colourPen.fillRect(x, y, w, h);
      // Drawn blurred underneath, colours spread outwards and leave no dark fringes.
      for (const blur of [16, 8, 4, 2]) {
        colourPen.filter = `blur(${blur}px)`;
        for (let i = 0; i < 5; i += 1) colourPen.drawImage(canvas, x, y);
      }
      colourPen.filter = 'none';
    }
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

  // ---- Skin. Both faces are a little sallow in the originals' flat light. -------
  for (const name of ['skin', 'face', 'hands']) place(cut(images.skin, name)[0], name);

  // ---- Clothes: an olive field jacket, linen shirt and brown woollen trousers. --
  const [suit, suitPen] = cut(images.suit, 'suit');
  const shade = cut(images.shade, 'suit')[1].getImageData(0, 0, suit.width, suit.height).data;
  /** Where the pieces of the shirt lie in the picture: left, top, right, bottom. */
  const shirt = [[0, 0.1, 0.155, 0.175], [0, 0.175, 0.21, 0.23], [0.57, 0, 0.7, 0.31], [0.82, 0.24, 0.97, 0.56], [0.6, 0.555, 0.8, 0.64]];
  const inside = ([left, top, right, bottom], u, v) => u > left && u < right && v > top && v < bottom;
  eachPixel(suitPen, (data, i, x, y) => {
    const [r, g, b] = [data[i] / 255, data[i + 1] / 255, data[i + 2] / 255];
    const light = 0.3 * r + 0.59 * g + 0.11 * b;
    const [u, v] = [x / suit.width, y / suit.height];
    let out;
    if (inside([0.02, 0.555, 0.6, 1], u, v)) {
      // Denim becomes wool: the pale worn patches of jeans have to go.
      const worn = 0.33 + (Math.min(light, 0.62) - 0.36) * 0.36;
      out = [worn * 0.88, worn * 0.73, worn * 0.56];
    } else if (shirt.some((area) => inside(area, u, v))) {
      const linen = 0.5 + light * 0.16;
      out = [linen, linen * 0.94, linen * 0.82];
    } else {
      const wool = light * 1.12;
      out = [wool * 1.02, wool * 1.0, wool * 0.8];
    }
    const open = 0.55 + 0.45 * (shade[i] / 255);
    for (let k = 0; k < 3; k += 1) data[i + k] = Math.max(0, Math.min(255, out[k] * open * 255));
  });
  place(suit, 'suit', '#34332a');
  const [folds, foldsPen] = cut(images.folds, 'suit');
  eachPixel(foldsPen, (data, i) => {
    data[i + 2] = 255;
    data[i + 3] = 255;
  });
  detailPen.drawImage(folds, regions.suit.to[0], regions.suit.to[1]);

  // ---- Boots: the originals are nearly black, so they are lifted to dark leather. --
  const [boots, bootsPen] = cut(images.boots, 'boots');
  eachPixel(bootsPen, (data, i) => {
    const light = (0.3 * data[i] + 0.59 * data[i + 1] + 0.11 * data[i + 2]) / 255;
    const leather = 0.1 + light * 1.1;
    data[i] = Math.min(255, leather * 1.3 * 255);
    data[i + 1] = Math.min(255, leather * 0.95 * 255);
    data[i + 2] = Math.min(255, leather * 0.68 * 255);
    data[i + 3] = 255;
  });
  place(boots, 'boots', '#2a1f16');

  // ---- Hair, brows and lashes: cut out by their shape. --------------------------
  const [hair, hairPen] = cut(images.hair, 'hair');
  eachPixel(hairPen, (data, i) => {
    const light = (0.3 * data[i] + 0.59 * data[i + 1] + 0.11 * data[i + 2]) / 255;
    const tone = woman ? 0.1 + light * 0.95 : 0.06 + light * 0.95;
    const tint = woman ? [1.18, 0.86, 0.56] : [1.1, 0.88, 0.68];
    for (let k = 0; k < 3; k += 1) data[i + k] = Math.min(255, tone * tint[k] * 255);
  });
  place(hair, 'hair', woman ? '#4a3522' : '#3a2c20');
  placeShape(hairPen, 'hair');
  for (const name of ['brows', 'lashes']) {
    const [strands, pen] = cut(images[name], name);
    eachPixel(pen, (data, i) => {
      data[i] = woman ? 96 : 66;
      data[i + 1] = woman ? 68 : 49;
      data[i + 2] = woman ? 48 : 36;
    });
    place(strands, name, woman ? 'rgb(96,68,48)' : 'rgb(66,49,36)');
    placeShape(pen, name);
  }
  // The original iris is wine red; people have brown or grey-green ones.
  const [eyes, eyesPen] = cut(images.eyes, 'eyes');
  eachPixel(eyesPen, (data, i) => {
    const [r, g, b] = [data[i], data[i + 1], data[i + 2]];
    const coloured = Math.min(1, Math.max(0, (r - Math.max(g, b)) / 40 - 0.3));
    if (coloured === 0) return;
    const light = (0.45 * r + 0.4 * g + 0.15 * b) * 1.25;
    const iris = woman ? [0.78, 0.9, 0.78] : [1.15, 0.82, 0.52];
    iris.forEach((share, k) => {
      data[i + k] = Math.min(255, data[i + k] * (1 - coloured) + light * share * coloured);
    });
  });
  place(eyes, 'eyes', '#b9b4ab');
  return { colour: colour.toDataURL('image/jpeg', 0.93), detail: detail.toDataURL('image/jpeg', 0.93) };
}
