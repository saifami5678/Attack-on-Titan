/**
 * Builds the Titans from the open MakeHuman data (CC0): five original figures, smooth like
 * shop mannequins and without clothes, hair or pictures. Each body is a blend of the male
 * and female base shapes, and its skin is smoothed until no detail of a real body is left
 * on the trunk, arms and legs. The game makes them 4 to 15 metres tall and gives each its
 * own colour.
 *
 * The finished files are part of the project, so this only needs to run again to change
 * them:   node tools/build-titans.mjs <MakeHuman data folder> <asset pack folder>
 * The original files are listed in public/assets/models/SOURCES.md.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { MATERIAL, ModelPart, addSimplerLevels, fitPiece, numberOf, openHumanData, shapeBody, skinPiece, standUp, strongest } from './human-builder.mjs';
import { jointPosition } from './makehuman.mjs';

const [, , dataFolder, packFolder] = process.argv;
if (!dataFolder || !packFolder) throw new Error('Give the MakeHuman data folder and the asset pack folder');
const target = fileURLToPath(new URL('../public/assets/models/titans/', import.meta.url));
mkdirSync(target, { recursive: true });
const data = openHumanData(dataFolder);

/**
 * `female` is the share of the female base shape. The game scales every figure, so the
 * height only sets its proportions: tall figures have longer legs.
 */
const TITANS = {
  lanky: { female: 0.25, height: 1.98, muscle: 0.15, weight: -0.85 },
  heavy: { female: 0.25, height: 1.74, muscle: 0.25, weight: 0.95 },
  broad: { female: 0.1, height: 1.86, muscle: 0.95 },
  aged: { female: 0.25, height: 1.7, muscle: 0.1, age: 0.7, weight: 0.3 },
  slight: { female: 0.3, height: 1.66, muscle: 0.3, weight: -0.4 },
};

/** Triangles of each shape, from near to far. The first keeps every triangle: Titans are seen up close. */
const LEVELS = [
  { triangles: 9000, error: 0.01 },
  { triangles: 2600, error: 0.03 },
  { triangles: 780, error: 0.12 },
];

/** One region that covers everything: the figures have no pictures. */
const REGIONS = { all: { to: [0, 0, 1, 1], from: [0, 0, 1, 1] } };

/** How much the skin of each bone is smoothed: fully on the trunk, less towards hands, feet and face. */
const SMOOTHING = new Map([
  ['pelvis', 1], ['spine1', 1], ['spine2', 1], ['spine3', 1], ['spine4', 1], ['spine5', 1],
  ['neck', 0.6], ['head', 0.15],
  ...['left', 'right'].flatMap((side) => [
    [`${side}_clavicle`, 1], [`${side}_shoulder`, 1], [`${side}_upperarm`, 1], [`${side}_forearm`, 0.8],
    [`${side}_wrist`, 0.5], [`${side}_hand`, 0.15], [`${side}_thigh`, 1], [`${side}_shin`, 0.8], [`${side}_foot`, 0.3],
  ]),
]);

/** A body halfway between the male and female shapes of the same build. */
function blendBody({ female, ...build }) {
  const male = shapeBody(data, { ...build, sex: 'male' });
  const other = shapeBody(data, { ...build, sex: 'female' });
  return male.map((value, i) => value + (other[i] - value) * female);
}

/**
 * Taubin smoothing: each point moves towards the middle of its neighbours and then a little
 * back, which rounds off small bumps without shrinking the body.
 */
function smoothSkin(body) {
  const faces = data.base.faces.filter((face) => face.group === 'body');
  const neighbours = new Map();
  const link = (a, b) => {
    if (!neighbours.has(a)) neighbours.set(a, new Set());
    neighbours.get(a).add(b);
  };
  for (const { corners } of faces) {
    corners.forEach(({ v }, i) => {
      const next = corners[(i + 1) % corners.length].v;
      link(v, next);
      link(next, v);
    });
  }
  const names = [...numberOf.keys()];
  const amount = new Map();
  for (const point of neighbours.keys()) {
    const shares = strongest(data.skeleton, data.bodyWeights[point]);
    amount.set(point, shares.reduce((sum, [bone, share]) => sum + (SMOOTHING.get(names[bone]) ?? 0) * share, 0));
  }
  const pass = (strength) => {
    const moved = new Map();
    for (const [point, around] of neighbours) {
      const share = strength * amount.get(point);
      if (share === 0) continue;
      const middle = [0, 0, 0];
      for (const other of around) for (let k = 0; k < 3; k += 1) middle[k] += body[other * 3 + k] / around.size;
      moved.set(point, middle.map((value, k) => body[point * 3 + k] + (value - body[point * 3 + k]) * share));
    }
    for (const [point, place] of moved) for (let k = 0; k < 3; k += 1) body[point * 3 + k] = place[k];
  };
  for (let i = 0; i < 24; i += 1) {
    pass(0.5);
    pass(-0.53);
  }

  // Mannequins are plain where people are not: the chest and between the legs are smoothed
  // flat. Distances are in the units of the MakeHuman data, tenths of a metre.
  const joint = (name) => jointPosition(data.skeleton, body, name);
  const middle = (a, b) => a.map((value, k) => (value + b[k]) / 2);
  const hips = middle(joint('upperleg01.L____head'), joint('upperleg01.R____head'));
  // The chest is dense with points, too many to smooth away, so it is pressed onto a smooth surface instead.
  for (const side of ['L', 'R']) pressFlat(body, [...neighbours.keys()], joint(`breast.${side}____tail`), 0.45, 0.9);
  // The navel lies about three eighths of the way from the hip joints up to the chest.
  const chest = joint('breast.L____tail')[1];
  pressFlat(body, [...neighbours.keys()], [0, hips[1] + 0.375 * (chest - hips[1]), hips[2] + 1], 0.6, 1.1);
  const plain = [{ at: [hips[0], hips[1] - 0.45, hips[2]], radius: 1.7 }];
  for (const point of neighbours.keys()) {
    let flat = 0;
    for (const { at, radius } of plain) {
      const distance = Math.hypot(body[point * 3] - at[0], body[point * 3 + 1] - at[1], body[point * 3 + 2] - at[2]);
      const t = Math.min(1, Math.max(0, (radius - distance) / (radius * 0.6)));
      flat = Math.max(flat, t * t * (3 - 2 * t));
    }
    amount.set(point, flat);
  }
  for (let i = 0; i < 40; i += 1) pass(0.6);
}

/**
 * Fits a gently curved surface, z = f(x, y), to the front of the body in a ring around a
 * point, and moves the points inside the ring onto it.
 */
function pressFlat(body, points, centre, inner, outer) {
  const [cx, cy, cz] = centre;
  const front = points.filter((p) => body[p * 3 + 2] > cz - 0.6 && Math.hypot(body[p * 3] - cx, body[p * 3 + 1] - cy) < outer);
  const terms = (x, y) => [1, x, y, x * x, x * y, y * y];
  const sums = Array.from({ length: 6 }, () => new Array(7).fill(0));
  for (const p of front) {
    const x = body[p * 3] - cx;
    const y = body[p * 3 + 1] - cy;
    if (Math.hypot(x, y) < inner) continue;
    const t = terms(x, y);
    for (let i = 0; i < 6; i += 1) {
      for (let k = 0; k < 6; k += 1) sums[i][k] += t[i] * t[k];
      sums[i][6] += t[i] * body[p * 3 + 2];
    }
  }
  // Gaussian elimination of the six equations.
  for (let i = 0; i < 6; i += 1) {
    const pivot = sums[i][i];
    for (let k = i; k < 7; k += 1) sums[i][k] /= pivot;
    for (let r = 0; r < 6; r += 1) {
      if (r === i) continue;
      const factor = sums[r][i];
      for (let k = i; k < 7; k += 1) sums[r][k] -= factor * sums[i][k];
    }
  }
  const fit = sums.map((row) => row[6]);
  for (const p of front) {
    const x = body[p * 3] - cx;
    const y = body[p * 3 + 1] - cy;
    const distance = Math.hypot(x, y);
    const t = Math.min(1, Math.max(0, (outer - distance) / (outer - inner)));
    const share = t * t * (3 - 2 * t);
    const surface = terms(x, y).reduce((sum, value, i) => sum + value * fit[i], 0);
    body[p * 3 + 2] += (surface - body[p * 3 + 2]) * share;
  }
}

function sculpt(build) {
  const body = blendBody(build);
  smoothSkin(body);
  const skin = skinPiece(data, body);
  // skinPiece leaves out the inside of the mouth by its place in the picture, which also
  // catches a few faces along the back. Clothes hide those holes; bare skin needs them back.
  const head = numberOf.get('head');
  const kept = new Set(skin.faces);
  skin.faces = data.base.faces.filter(
    (face) => face.group === 'body' && (kept.has(face) || !face.corners.every(({ v }) => skin.weights[v][0][0] === head)),
  );
  // Eyes close the openings of the eyelids; they take the colour of the rest.
  const eyes = fitPiece(data, body, packFolder, 'eyes/low-poly/low-poly');
  const whole = new ModelPart(REGIONS, 1);
  whole.add(skin, skin.faces, () => 'all', MATERIAL.skin);
  whole.add(eyes, eyes.faces, () => 'all', MATERIAL.eye);
  // Barefoot: the soles of the feet are the lowest points.
  const { bones, eyeLevel } = standUp(data, body, skin, [whole]);
  return { part: whole, bones, eyeLevel };
}

/** Renumbers the points: those of the simplest shape come first, and unused ones are left out. */
function tidyPoints(part) {
  const order = [];
  const newNumber = new Map();
  for (const { start, count } of [...part.levels].reverse()) {
    for (const old of part.triangles.slice(start, start + count)) {
      if (newNumber.has(old)) continue;
      newNumber.set(old, order.length);
      order.push(old);
    }
  }
  return { order, triangles: part.triangles.map((old) => newNumber.get(old)) };
}

const chunks = [];
let size = 0;
/** Adds numbers to the file and says where they are. */
function store(array) {
  const bytes = Buffer.from(array.buffer, array.byteOffset, array.byteLength);
  const padding = (4 - (bytes.length % 4)) % 4;
  const at = { offset: size, length: array.length };
  chunks.push(bytes, Buffer.alloc(padding));
  size += bytes.length + padding;
  return at;
}

const list = [];
const round = (value) => Math.round(value * 1e5) / 1e5;
for (const [name, build] of Object.entries(TITANS)) {
  const { part, bones, eyeLevel } = sculpt(build);
  const full = part.triangles.length / 3;
  await addSimplerLevels(part, LEVELS.map(({ triangles, error }) => ({ keep: triangles / full, error })));
  const { order, triangles } = tidyPoints(part);
  if (order.length > 65535) throw new Error(`${name} has too many points for a 16-bit list`);
  const pick = (values, width) => order.flatMap((old) => values.slice(old * width, old * width + width));
  const headBones = new Map([[numberOf.get('head'), 1], [numberOf.get('neck'), 0.45]]);
  const shares = pick(part.shares, 4);
  const joints = pick(part.bones, 4);
  const materials = pick(part.materials, 1);
  // No place in a picture; what the surface is, and how far it turns along with the head.
  const details = order.flatMap((_, i) => {
    const turns = [0, 1, 2, 3].reduce((sum, k) => sum + (headBones.get(joints[i * 4 + k]) ?? 0) * shares[i * 4 + k], 0);
    return [0, 0, materials[i], Math.round(turns * 65535)];
  });
  list.push({
    name,
    sex: 'both',
    height: round(part.positions.reduce((top, value, i) => (i % 3 === 1 ? Math.max(top, value) : top), 0)),
    elderly: (build.age ?? 0) > 0.5,
    tool: null,
    eyes: eyeLevel.map(round),
    bones: bones.map((bone) => ({ name: bone.name, parent: bone.parent, at: bone.at.map(round) })),
    levels: part.levels,
    positions: store(Float32Array.from(pick(part.positions, 3))),
    normals: store(Int8Array.from(order.flatMap((old) => [...part.normals.slice(old * 3, old * 3 + 3), 0].map((value) => Math.round(value * 127))))),
    details: store(Uint16Array.from(details)),
    joints: store(Uint8Array.from(joints)),
    shares: store(Uint8Array.from(shares, (share) => Math.round(share * 255))),
    triangles: store(Uint16Array.from(triangles)),
  });
  console.log(`${name}: ${order.length} points, ${part.levels.map(({ count }) => count / 3).join(' / ')} triangles`);
}
writeFileSync(`${target}titans.bin`, Buffer.concat(chunks));
writeFileSync(`${target}titans.json`, JSON.stringify({ people: list }));
console.log(`Saved ${list.length} Titans in ${target} (${(size / 1e6).toFixed(2)} MB)`);
