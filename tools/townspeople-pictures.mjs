/**
 * Paints the combined pictures for build-townspeople.mjs in an invisible Chrome window: one
 * with colours, and one that holds the folds of the cloth (red and green). Its blue part
 * holds the shape of single hairs; on clothes it tells shirts (1) from trousers and skirts (0).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

const asUrl = (path) => `data:image/png;base64,${readFileSync(path).toString('base64')}`;
/** Pixels per side of the finished pictures. */
const SAVED_SIZE = 1024;

export async function paintTownspeople({ people, regions, size, packFolder, target }) {
  const picture = (path) => asUrl(join(packFolder, `${path}.png`));
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    for (const [name, person] of Object.entries(people)) {
      const page = await browser.newPage();
      const suit = `clothes/${person.suit}/${person.suit}`;
      const results = await page.evaluate(paint, {
        size,
        saved: SAVED_SIZE,
        regions,
        suitAreas: person.suitAreas,
        hat: person.hat ?? null,
        elderly: (person.age ?? 0) > 0.5,
        urls: {
          skin: picture(`skins/${person.skin}`),
          suit: picture(`${suit}_diffuse`),
          folds: picture(`${suit}_normal`),
          shade: picture(`${suit}_ao`),
          boots: picture('clothes/shoes03/shoes03_diffuse'),
          hair: picture(`hair/${person.hair}/${person.hair}_diffuse`),
          eyes: picture('eyes/materials/brown_eye'),
          brows: picture(`eyebrows/${person.brow}/${person.brow}`),
          hat: picture('clothes/fedora01/fedora_diffuse'),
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
async function paint({ size, saved, regions, suitAreas, hat, elderly, urls }) {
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
    for (let i = 0; i < picture.data.length; i += 4) change(picture.data, i, i / 4);
    pen.putImageData(picture, 0, 0);
  };
  const toLinear = (value) => Math.pow(value / 255, 2.2);
  const toStored = (value) => Math.max(0, Math.min(255, Math.pow(Math.max(0, value), 1 / 2.2) * 255));
  const lightOf = (data, i) => 0.21 * toLinear(data[i]) + 0.72 * toLinear(data[i + 1]) + 0.07 * toLinear(data[i + 2]);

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

  for (const name of ['skin', 'face', 'hands']) place(cut(images.skin, name)[0], name);

  // ---- Clothes: only light and dark remain; the colour comes from the game. -----
  const [suit, suitPen] = cut(images.suit, 'suit');
  const { width, height } = suit;
  const shade = pixelsOf(cut(images.shade, 'suit')[1]).data;
  const original = pixelsOf(suitPen).data;
  // Which pixels are used at all, and for what: red marks shirts, green trousers, blue "ask the colour".
  const [, areaPen] = canvasOf(width, height);
  areaPen.lineWidth = 5;
  areaPen.lineJoin = 'round';
  for (const { zone, places } of suitAreas) {
    areaPen.fillStyle = zone === null ? '#00f' : zone ? '#0f0' : '#f00';
    areaPen.strokeStyle = areaPen.fillStyle;
    areaPen.beginPath();
    places.forEach(([u, v], i) => (i === 0 ? areaPen.moveTo(u * width, v * height) : areaPen.lineTo(u * width, v * height)));
    areaPen.closePath();
    areaPen.stroke();
    areaPen.fill();
  }
  const areas = pixelsOf(areaPen).data;
  /** 0 shirt, 1 trousers or skirt, 2 unused. */
  const zoneOf = (i) => {
    if (areas[i + 3] < 128) return 2;
    if (areas[i + 2] > 127) return original[i + 2] > original[i] * 1.13 ? 1 : 0;
    return areas[i + 1] > 127 ? 1 : 0;
  };
  const sums = [0, 0, 0];
  const counts = [0, 0, 1];
  for (let i = 0; i < original.length; i += 4) {
    const zone = zoneOf(i);
    sums[zone] += lightOf(original, i);
    counts[zone] += 1;
  }
  const average = sums.map((sum, zone) => sum / Math.max(1, counts[zone]));
  eachPixel(suitPen, (data, i) => {
    const zone = zoneOf(i);
    if (zone === 2) {
      data[i + 3] = 0;
      return;
    }
    // The pale worn patches of jeans would look out of place, so trousers are evened out more.
    const relative = Math.pow(lightOf(data, i) / average[zone], zone === 1 ? 0.35 : 0.6);
    const open = 0.5 + 0.5 * toLinear(shade[i]);
    const value = toStored(0.5 * Math.min(1.7, relative) * open);
    data[i] = value;
    data[i + 1] = value;
    data[i + 2] = value;
    data[i + 3] = 255;
  });
  place(suit, 'suit', '#a0a0a0');
  const [folds, foldsPen] = cut(images.folds, 'suit');
  eachPixel(foldsPen, (data, i) => {
    data[i + 2] = zoneOf(i) === 1 ? 0 : 255;
    data[i + 3] = 255;
  });
  detailPen.drawImage(folds, regions.suit.to[0], regions.suit.to[1]);

  // ---- Boots: the originals are nearly black, so they are lifted to dark leather. --
  const [boots, bootsPen] = cut(images.boots, 'boots');
  eachPixel(bootsPen, (data, i) => {
    const light = (0.3 * data[i] + 0.59 * data[i + 1] + 0.11 * data[i + 2]) / 255;
    const leather = 0.1 + light * 1.1;
    [1.3, 0.95, 0.68].forEach((share, k) => (data[i + k] = Math.min(255, leather * share * 255)));
    data[i + 3] = 255;
  });
  place(boots, 'boots', '#2a1f16');

  // ---- Hair: neutral too, with its shape cut out. ---------------------------------
  const [hair, hairPen] = cut(images.hair, 'hair');
  const strands = pixelsOf(hairPen).data;
  let sum = 0;
  let count = 1;
  for (let i = 0; i < strands.length; i += 4) {
    if (strands[i + 3] < 128) continue;
    sum += lightOf(strands, i);
    count += 1;
  }
  eachPixel(hairPen, (data, i) => {
    const value = toStored(0.4 * Math.min(2, Math.pow(lightOf(data, i) / (sum / count), 0.7)));
    data[i] = value;
    data[i + 1] = value;
    data[i + 2] = value;
  });
  place(hair, 'hair', '#909090');
  placeShape(hairPen, 'hair');
  const browColour = elderly ? [150, 143, 134] : [52, 38, 28];
  const [brows, browsPen] = cut(images.brows, 'brows');
  eachPixel(browsPen, (data, i) => browColour.forEach((value, k) => (data[i + k] = value)));
  place(brows, 'brows', `rgb(${browColour.join(',')})`);
  placeShape(browsPen, 'brows');

  // The original iris is wine red; people have brown ones.
  const [eyes, eyesPen] = cut(images.eyes, 'eyes');
  eachPixel(eyesPen, (data, i) => {
    const coloured = Math.min(1, Math.max(0, (data[i] - Math.max(data[i + 1], data[i + 2])) / 40 - 0.3));
    if (coloured === 0) return;
    const light = (0.45 * data[i] + 0.4 * data[i + 1] + 0.15 * data[i + 2]) * 1.2;
    [1.1, 0.8, 0.52].forEach((share, k) => {
      data[i + k] = Math.min(255, data[i + k] * (1 - coloured) + light * share * coloured);
    });
  });
  place(eyes, 'eyes', '#b9b4ab');

  // ---- Hats of brown felt or straw, and the wood and iron of tools. ---------------
  if (hat) {
    const [felt, feltPen] = cut(images.hat, 'hat');
    const tone = hat === 'straw' ? [0.42, 0.3, 0.14] : [0.11, 0.075, 0.05];
    eachPixel(feltPen, (data, i, n) => {
      const light = Math.pow(lightOf(data, i) / 0.12, 0.5);
      // Straw is plaited in fine rows.
      const row = hat === 'straw' ? 0.85 + 0.3 * ((Math.floor(n / 256) >> 1) % 2) : 1;
      tone.forEach((share, k) => (data[i + k] = toStored(share * light * row)));
      data[i + 3] = 255;
    });
    place(felt, 'hat', hat === 'straw' ? '#ab9468' : '#5a4a3c');
  }
  const [x, y, w, h] = regions.tool.to;
  for (let column = 0; column < w; column += 1) {
    const wave = Math.sin(column * 1.7) * Math.sin(column * 0.61 + 1);
    const [r, g, b] = column < w / 2 ? [112, 84, 56] : [104, 104, 106];
    const light = 1 + wave * (column < w / 2 ? 0.16 : 0.05);
    colourPen.fillStyle = `rgb(${r * light},${g * light},${b * light})`;
    colourPen.fillRect(x + column, y, 1, h);
  }

  const save = (canvas) => {
    const [small, pen] = canvasOf(saved, saved);
    pen.drawImage(canvas, 0, 0, saved, saved);
    return small.toDataURL('image/jpeg', 0.9);
  };
  return { colour: save(colour), detail: save(detail) };
}
