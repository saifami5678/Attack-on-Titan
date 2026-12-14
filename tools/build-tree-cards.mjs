/**
 * Arranges photographed twigs and leaves (Poly Haven, CC0) into the four pictures that
 * trees are drawn with: a fir branch, a leafy twig cluster and two kinds of bark.
 *
 * The finished pictures are part of the project, so this only needs to run again to
 * change them:   node tools/build-tree-cards.mjs <folder with the original images>
 * The original files are listed in public/assets/textures/trees/SOURCES.md.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const source = process.argv[2];
if (!source) throw new Error('Give the folder that holds the original images');
const target = fileURLToPath(new URL('../public/assets/textures/trees/', import.meta.url));
mkdirSync(target, { recursive: true });

const asUrl = (file) => {
  const type = file.endsWith('.png') ? 'image/png' : 'image/jpeg';
  return `data:${type};base64,${readFileSync(join(source, file)).toString('base64')}`;
};
const images = {
  firColour: asUrl('fir_tree_01_twig_diff.png'),
  firShape: asUrl('fir_tree_01_twig_alpha.png'),
  leaves: asUrl('shrub_01_diff.png'),
  pineColour: asUrl('bark/pine_bark_diff.jpg'),
  pineHeight: asUrl('bark/pine_bark_disp.jpg'),
  pineShade: asUrl('bark/pine_bark_arm.jpg'),
  oakColour: asUrl('bark/jolcham_oak_bark_01_diff.jpg'),
  oakHeight: asUrl('bark/jolcham_oak_bark_01_disp.jpg'),
  oakShade: asUrl('bark/jolcham_oak_bark_01_arm.jpg'),
};

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage();
const results = await page.evaluate(async (urls) => {
  const SIZE = 512;
  const load = async (url) => {
    const image = new Image();
    image.src = url;
    await image.decode();
    return image;
  };
  const loaded = Object.fromEntries(
    await Promise.all(Object.entries(urls).map(async ([name, url]) => [name, await load(url)])),
  );
  const canvasOf = (width, height = width) => {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    return [canvas, canvas.getContext('2d', { willReadFrequently: true })];
  };
  // A fixed sequence of random numbers, so the pictures are the same on every run.
  let state = 20261214;
  const random = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };

  // ---- Fir branch -------------------------------------------------------------
  const [fir, firPen] = canvasOf(1024);
  firPen.drawImage(loaded.firColour, 0, 0);
  const [shape, shapePen] = canvasOf(1024);
  shapePen.drawImage(loaded.firShape, 0, 0);
  const colours = firPen.getImageData(0, 0, 1024, 1024);
  const mask = shapePen.getImageData(0, 0, 1024, 1024).data;
  for (let i = 0; i < mask.length; i += 4) colours.data[i + 3] = mask[i];
  firPen.putImageData(colours, 0, 0);
  /** Cut-outs: left, top, width, height, and where the stem starts. */
  const twigs = [
    [310, 405, 350, 392, 494, 793],
    [648, 460, 336, 392, 808, 849],
    [666, 38, 296, 342, 828, 376],
    [193, 46, 248, 274, 313, 318],
  ];

  const finish = (composite, background) => {
    const [colour, pen] = canvasOf(SIZE);
    pen.fillStyle = background;
    pen.fillRect(0, 0, SIZE, SIZE);
    // Drawing it repeatedly spreads leaf colour outwards, so no dark fringe shows around edges.
    for (let blur = 12; blur >= 1; blur /= 2) {
      pen.filter = `blur(${blur}px)`;
      for (let i = 0; i < 6; i += 1) pen.drawImage(composite, 0, 0);
    }
    pen.filter = 'none';
    for (let i = 0; i < 3; i += 1) pen.drawImage(composite, 0, 0);
    const [alpha, alphaPen] = canvasOf(SIZE);
    const pixels = composite.getContext('2d').getImageData(0, 0, SIZE, SIZE);
    for (let i = 0; i < pixels.data.length; i += 4) {
      const a = pixels.data[i + 3];
      pixels.data[i] = a;
      pixels.data[i + 1] = a;
      pixels.data[i + 2] = a;
      pixels.data[i + 3] = 255;
    }
    alphaPen.putImageData(pixels, 0, 0);
    return [colour.toDataURL('image/jpeg', 0.92), alpha.toDataURL('image/png')];
  };

  const [branch, branchPen] = canvasOf(SIZE);
  const stampTwig = (index, x, y, turn, scale, shade) => {
    const [left, top, width, height, baseX, baseY] = twigs[index];
    branchPen.save();
    branchPen.translate(x, y);
    branchPen.rotate(turn);
    branchPen.scale(scale * (random() < 0.5 ? -1 : 1), scale);
    branchPen.filter = `brightness(${shade})`;
    branchPen.drawImage(fir, left, top, width, height, left - baseX, top - baseY, width, height);
    branchPen.restore();
  };
  const stemAt = (t) => [SIZE / 2 + Math.sin(t * 5) * 5, SIZE * (0.995 - t * 0.93)];
  branchPen.strokeStyle = '#3d2c1d';
  for (const pass of [0, 1]) {
    for (let t = 0.03; t < 0.93; t += 0.05) {
      const [x, y] = stemAt(t);
      const reach = Math.pow(1 - t, 0.75) * 0.5 + 0.2;
      for (const side of [-1, 1]) {
        const turn = side * (1.12 - t * 0.45 + (random() - 0.5) * 0.25) * (pass === 0 ? 1.12 : 0.9);
        stampTwig(Math.floor(random() * 4), x, y, turn, reach * (pass === 0 ? 1 : 0.8), pass === 0 ? 0.68 : 0.95 + random() * 0.2);
      }
    }
  }
  branchPen.lineCap = 'round';
  for (let t = 0; t < 0.8; t += 0.04) {
    const [x, y] = stemAt(t);
    const [x2, y2] = stemAt(t + 0.05);
    branchPen.lineWidth = 8 * (1 - t) + 1;
    branchPen.beginPath();
    branchPen.moveTo(x, y);
    branchPen.lineTo(x2, y2);
    branchPen.stroke();
  }
  const [tipX, tipY] = stemAt(0.8);
  stampTwig(2, tipX, tipY, 0, 0.27, 1.08);
  const firBranch = finish(branch, '#2c3a1c');

  // ---- Leafy twigs ------------------------------------------------------------
  /** Outlines traced around three leaves in the photo. The last point is where the stalk joins. */
  const outlines = [
    [[587, 20], [640, 75], [665, 130], [690, 200], [697, 260], [680, 300], [640, 330], [598, 358], [555, 330], [500, 310], [455, 270], [480, 200], [520, 120], [550, 60]],
    [[878, 408], [915, 470], [925, 520], [945, 590], [935, 640], [900, 680], [840, 718], [790, 680], [735, 630], [735, 590], [770, 540], [820, 470]],
    [[345, 425], [400, 480], [435, 550], [480, 640], [470, 690], [420, 730], [370, 778], [310, 740], [225, 680], [212, 640], [235, 580], [275, 500]],
  ];
  const stalks = [[598, 358], [840, 718], [370, 778]];
  const tips = [[587, 20], [878, 408], [345, 425]];
  const cutLeaves = outlines.map((outline) => {
    const [leaf, pen] = canvasOf(1024);
    pen.beginPath();
    outline.forEach(([x, y], i) => (i === 0 ? pen.moveTo(x, y) : pen.lineTo(x, y)));
    pen.closePath();
    pen.clip();
    pen.drawImage(loaded.leaves, 0, 0);
    return leaf;
  });
  const [cluster, clusterPen] = canvasOf(SIZE);
  const stampLeaf = (x, y, turn, length, shade, warmth) => {
    const index = Math.floor(random() * 3);
    const [stalkX, stalkY] = stalks[index];
    const [tX, tY] = tips[index];
    const scale = length / Math.hypot(tX - stalkX, tY - stalkY);
    const own = Math.atan2(tX - stalkX, stalkY - tY);
    clusterPen.save();
    clusterPen.translate(x, y);
    clusterPen.rotate(turn - own);
    // Leaves hang at every angle, so most are seen foreshortened.
    clusterPen.scale(scale * (0.55 + random() * 0.45), scale);
    clusterPen.filter = `brightness(${shade}) hue-rotate(${warmth}deg)`;
    clusterPen.drawImage(cutLeaves[index], -stalkX, -stalkY);
    clusterPen.restore();
  };
  clusterPen.lineCap = 'round';
  for (const layer of [0, 1, 2]) {
    const count = [12, 11, 8][layer];
    for (let i = 0; i < count; i += 1) {
      const angle = (i / count) * Math.PI * 2 + random() * 0.6 + layer;
      const length = SIZE * (0.26 + random() * 0.2) * [1.05, 0.95, 0.72][layer];
      const curl = (random() - 0.5) * 0.9;
      const startAngle = random() * Math.PI * 2;
      let x = SIZE / 2 + Math.cos(startAngle) * random() * 70;
      let y = SIZE / 2 + Math.sin(startAngle) * random() * 70;
      const steps = 8;
      for (let s = 0; s < steps; s += 1) {
        const heading = angle + curl * (s / steps);
        const nextX = x + Math.cos(heading) * (length / steps);
        const nextY = y + Math.sin(heading) * (length / steps);
        clusterPen.strokeStyle = layer === 0 ? '#2b2218' : '#4a3b28';
        clusterPen.lineWidth = 3.4 * (1 - s / steps) + 0.8;
        clusterPen.beginPath();
        clusterPen.moveTo(x, y);
        clusterPen.lineTo(nextX, nextY);
        clusterPen.stroke();
        x = nextX;
        y = nextY;
        for (const side of [-1, 1]) {
          // Some leaves are always missing, which lets the light through.
          if (random() < 0.14) continue;
          const shade = [0.5, 0.78, 1][layer] * (0.85 + random() * 0.3);
          const turn = heading + Math.PI / 2 + side * (0.5 + random() * 0.7);
          stampLeaf(x, y, turn, 34 + random() * 17, shade, (random() - 0.4) * 16);
        }
      }
      stampLeaf(x, y, angle + curl + Math.PI / 2, 40, [0.55, 0.85, 1.08][layer], 0);
    }
    // Loose leaves hide the point where the twigs meet.
    for (let i = 0; i < 34; i += 1) {
      const around = random() * Math.PI * 2;
      const out = Math.sqrt(random()) * SIZE * 0.2;
      const x = SIZE / 2 + Math.cos(around) * out;
      const y = SIZE / 2 + Math.sin(around) * out;
      stampLeaf(x, y, random() * Math.PI * 2, 32 + random() * 16, [0.45, 0.74, 1][layer] * (0.85 + random() * 0.3), (random() - 0.4) * 16);
    }
  }
  const leafyTwigs = finish(cluster, '#33461c');

  // ---- Bark ------------------------------------------------------------------
  const bark = (colourImage, heightImage, shadeImage) => {
    const [colour, pen] = canvasOf(SIZE);
    pen.imageSmoothingQuality = 'high';
    pen.drawImage(colourImage, 0, 0, SIZE, SIZE);
    const picture = pen.getImageData(0, 0, SIZE, SIZE);
    const [, shadePen] = canvasOf(SIZE);
    shadePen.drawImage(shadeImage, 0, 0, SIZE, SIZE);
    const shade = shadePen.getImageData(0, 0, SIZE, SIZE).data;
    for (let i = 0; i < picture.data.length; i += 4) {
      const open = 0.35 + 0.65 * (shade[i] / 255);
      for (let c = 0; c < 3; c += 1) picture.data[i + c] *= open;
    }
    pen.putImageData(picture, 0, 0);
    const [height, heightPen] = canvasOf(SIZE);
    heightPen.drawImage(heightImage, 0, 0, SIZE, SIZE);
    return [colour.toDataURL('image/jpeg', 0.9), height.toDataURL('image/png')];
  };
  return {
    fir_branch: firBranch,
    leafy_twigs: leafyTwigs,
    pine_bark: bark(loaded.pineColour, loaded.pineHeight, loaded.pineShade),
    oak_bark: bark(loaded.oakColour, loaded.oakHeight, loaded.oakShade),
  };
}, images);
await browser.close();

for (const [name, [colour, shape]] of Object.entries(results)) {
  const save = (suffix, url) =>
    writeFileSync(join(target, `${name}_${suffix}`), Buffer.from(url.split(',')[1], 'base64'));
  save('colour.jpg', colour);
  save('shape.png', shape);
}
console.log(`Saved ${Object.keys(results).length} pairs of pictures in ${target}`);
