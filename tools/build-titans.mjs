/**
 * Builds the Titans from the open MakeHuman data (CC0): eight original figures without
 * clothes. Each body is a blend of the male and female base shapes with its own build and
 * face (nose, chin, ears, mouth, proportions); some have odd giant proportions, such as long
 * arms or a big head. Muscles and features are kept, but the chest and the part between the
 * legs are smoothed plain. Hair, eyebrows and eyes come from the MakeHuman asset pack and
 * share one picture (titans-pictures.mjs); the skin is made by the game, which needs to
 * know where lips, flushed skin and veins are (see `skinMarks`). The game makes them 5 to
 * 22 metres tall and gives each its own skin tone, hair colour and eye colour.
 *
 * The finished files are part of the project, so this only needs to run again to change
 * them:   node tools/build-titans.mjs <MakeHuman data folder> <asset pack folder>
 * The original files are listed in public/assets/models/SOURCES.md.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MATERIAL, ModelPart, addSimplerLevels, fitPiece, numberOf, openHumanData, shapeBody, skinPiece, standUp } from './human-builder.mjs';
import { applyTarget, jointPosition } from './makehuman.mjs';
import { paintTitans } from './titans-pictures.mjs';

const [, , dataFolder, packFolder] = process.argv;
if (!dataFolder || !packFolder) throw new Error('Give the MakeHuman data folder and the asset pack folder');
const target = process.env.TITANS_OUT ?? fileURLToPath(new URL('../public/assets/models/titans/', import.meta.url));
mkdirSync(target, { recursive: true });
const data = openHumanData(dataFolder);

/**
 * `female` is the share of the female base shape. The game scales every figure, so the
 * height only sets its proportions: tall figures have longer legs. `shapes` are MakeHuman
 * targets with their strength; `{s}` stands for both sides, l and r. `hair` null is bald.
 */
const TITANS = {
  lanky: {
    female: 0.25, height: 1.98, muscle: 0.3, weight: -0.85, hair: 'short02', brow: 'eyebrow001',
    shapes: {
      'measure/measure-neck-height-incr': 0.6, 'measure/measure-upperarm-length-incr': 0.4, 'measure/measure-lowerarm-length-incr': 0.3,
      'nose/nose-scale-vert-incr': 0.6, 'nose/nose-hump-incr': 0.6, 'chin/chin-prominent-incr': 0.5, 'chin/chin-height-incr': 0.4,
      'ears/{s}-ear-scale-incr': 0.4, 'cheek/{s}-cheek-bones-incr': 0.6, 'eyes/{s}-eye-bag-incr': 0.4,
    },
  },
  heavy: {
    female: 0.25, height: 1.74, muscle: 0.25, weight: 0.95, hair: null, brow: 'eyebrow005',
    shapes: {
      'stomach/stomach-pregnant-incr': 0.45, 'neck/neck-double-incr': 0.8, 'head/head-fat-incr': 0.6, 'cheek/{s}-cheek-volume-incr': 0.6,
      'nose/nose-volume-incr': 0.5, 'nose/nose-scale-horiz-incr': 0.4, 'mouth/mouth-angles-up': 0.3, 'eyes/{s}-eye-scale-decr': 0.3,
    },
  },
  broad: {
    female: 0.1, height: 1.86, muscle: 0.95, hair: 'short03', brow: 'eyebrow009',
    shapes: {
      'torso/torso-vshape-incr': 0.6, 'chin/chin-width-incr': 0.6, 'chin/chin-bones-incr': 0.6, 'forehead/forehead-nubian-incr': 0.3,
      'nose/nose-width1-incr': 0.4, 'nose/nose-flaring-incr': 0.5, 'neck/neck-scale-horiz-incr': 0.5, 'eyebrows/eyebrows-trans-down': 0.4,
    },
  },
  aged: {
    female: 0.25, height: 1.7, muscle: 0.1, age: 0.7, weight: 0.3, hair: 'short01', brow: 'eyebrow007',
    shapes: {
      'head/head-age-incr': 0.8, 'neck/neck-trans-forward': 0.5, 'ears/{s}-ear-lobe-incr': 0.7, 'ears/{s}-ear-scale-incr': 0.3,
      'eyes/{s}-eye-bag-incr': 0.7, 'nose/nose-point-down': 0.5, 'nose/nose-scale-vert-incr': 0.4, 'mouth/mouth-angles-down': 0.6,
      'cheek/{s}-cheek-volume-decr': 0.5,
    },
  },
  slight: {
    female: 0.3, height: 1.66, muscle: 0.3, weight: -0.4, hair: 'ponytail01', brow: 'eyebrow010',
    shapes: {
      'eyes/{s}-eye-scale-incr': 0.4, 'nose/nose-scale-horiz-decr': 0.4, 'nose/nose-point-up': 0.4, 'mouth/mouth-angles-up': 0.4,
      'chin/chin-width-decr': 0.4, 'head/head-oval': 0.5, 'mouth/mouth-lowerlip-volume-incr': 0.4,
    },
  },
  longarmed: {
    female: 0.15, height: 1.92, muscle: 0.2, weight: -0.6, hair: 'long01', brow: 'eyebrow002',
    shapes: {
      'measure/measure-upperarm-length-incr': 1, 'measure/measure-lowerarm-length-incr': 1, 'armslegs/{s}-hand-scale-incr': 0.7,
      'armslegs/{s}-hand-fingers-length-incr': 0.8, 'measure/measure-shoulder-dist-decr': 0.5, 'measure/measure-neck-height-incr': 1,
      'head/head-scale-horiz-decr': 0.4, 'head/head-scale-depth-decr': 0.3, 'head/head-rectangular': 0.5, 'chin/chin-height-incr': 0.6,
      'nose/nose-scale-vert-incr': 0.5,
    },
  },
  bigheaded: {
    female: 0.35, height: 1.6, muscle: 0.15, weight: 0.5, hair: 'afro01', brow: 'eyebrow011',
    shapes: {
      'head/head-scale-vert-incr': 1, 'head/head-scale-horiz-incr': 1, 'head/head-scale-depth-incr': 1, 'head/head-round': 0.6,
      'armslegs/upperlegs-height-decr': 0.7, 'armslegs/lowerlegs-height-decr': 0.6, 'stomach/stomach-pregnant-incr': 0.6,
      'eyes/{s}-eye-scale-incr': 0.5, 'mouth/mouth-scale-horiz-incr': 0.5, 'mouth/mouth-upperlip-volume-incr': 0.4, 'nose/nose-scale-horiz-incr': 0.3,
    },
  },
  stooped: {
    female: 0.1, height: 1.84, muscle: 0.6, weight: 0.1, hair: 'short04', brow: 'eyebrow012',
    shapes: {
      'head/head-trans-forward': 1, 'head/head-trans-down': 0.5, 'neck/neck-trans-forward': 1, 'measure/measure-napetowaist-dist-incr': 0.8,
      'measure/measure-shoulder-dist-incr': 0.6, 'torso/torso-muscle-dorsi-incr': 0.7, 'chin/chin-prognathism-incr': 0.7,
      'forehead/forehead-trans-forward': 0.5, 'nose/nose-scale-depth-incr': 0.5, 'eyebrows/eyebrows-trans-forward': 0.5,
    },
  },
};

/** Triangles of each shape, from near to far. The first keeps every triangle: Titans are seen up close. */
const LEVELS = [
  { triangles: 9000, error: 0.01 },
  { triangles: 2600, error: 0.03 },
  { triangles: 780, error: 0.12 },
];

/**
 * The shared picture: seven hair styles, four eye colours and eight eyebrows. Every Titan's
 * eyes point at the first eye colour; the game moves them along to the one it chose.
 */
const PICTURE = 2048;
const HAIRS = ['short02', 'short03', 'short01', 'ponytail01', 'long01', 'afro01', 'short04'];
export const EYES = ['brown', 'brownlight', 'bluegreen', 'grey'];
const BROWS = ['eyebrow001', 'eyebrow002', 'eyebrow005', 'eyebrow007', 'eyebrow009', 'eyebrow010', 'eyebrow011', 'eyebrow012'];
const WHOLE = [0, 0, 1, 1];
const REGIONS = { skin: { to: [0, 0, PICTURE, PICTURE], from: WHOLE } };
const SOURCES = {};
HAIRS.forEach((style, i) => {
  REGIONS[`hair ${style}`] = { to: [(i % 4) * 512, Math.floor(i / 4) * 512, 512, 512], from: WHOLE };
  SOURCES[`hair ${style}`] = `hair/${style}/${style === 'afro01' ? 'afro' : style}_diffuse`;
});
EYES.forEach((colour, i) => {
  REGIONS[`eyes ${colour}`] = { to: [i * 256, 1024, 256, 256], from: WHOLE };
  SOURCES[`eyes ${colour}`] = `eyes/materials/${colour}_eye`;
});
BROWS.forEach((brow, i) => {
  REGIONS[`brows ${brow}`] = { to: [1024 + (i % 4) * 256, 1024 + Math.floor(i / 4) * 256, 256, 256], from: WHOLE };
  SOURCES[`brows ${brow}`] = `eyebrows/${brow}/${brow}`;
});

/** A body halfway between the male and female shapes of the same build, with its own features. */
function blendBody({ female, shapes = {}, ...build }) {
  const male = shapeBody(data, { ...build, sex: 'male' });
  const other = shapeBody(data, { ...build, sex: 'female' });
  const body = male.map((value, i) => value + (other[i] - value) * female);
  for (const [name, share] of Object.entries(shapes)) {
    for (const side of name.includes('{s}') ? ['l', 'r'] : ['']) {
      applyTarget(body, join(data.folder, 'targets', `${name.replace('{s}', side)}.target`), share);
    }
  }
  return body;
}

/** Which points of the body are linked to which. */
function neighboursOf() {
  const neighbours = new Map();
  const link = (a, b) => {
    if (!neighbours.has(a)) neighbours.set(a, new Set());
    neighbours.get(a).add(b);
  };
  for (const { corners, group } of data.base.faces) {
    if (group !== 'body') continue;
    corners.forEach(({ v }, i) => {
      const next = corners[(i + 1) % corners.length].v;
      link(v, next);
      link(next, v);
    });
  }
  return neighbours;
}

/**
 * The chest and the part between the legs are smoothed plain, as on a statue; everything
 * else keeps the shape of a real body. Distances are in the units of the MakeHuman data,
 * tenths of a metre.
 */
function keepPlain(body, neighbours) {
  const joint = (name) => jointPosition(data.skeleton, body, name);
  const middle = (a, b) => a.map((value, k) => (value + b[k]) / 2);
  const hips = middle(joint('upperleg01.L____head'), joint('upperleg01.R____head'));
  const points = [...neighbours.keys()];
  // The chest is dense with points, too many to smooth away, so it is pressed onto a smooth surface instead.
  for (const side of ['L', 'R']) pressFlat(body, points, joint(`breast.${side}____tail`), 0.45, 0.9);
  const at = [hips[0], hips[1] - 0.45, hips[2]];
  const radius = 1.7;
  const amount = new Map();
  for (const point of points) {
    const distance = Math.hypot(body[point * 3] - at[0], body[point * 3 + 1] - at[1], body[point * 3 + 2] - at[2]);
    const t = Math.min(1, Math.max(0, (radius - distance) / (radius * 0.6)));
    if (t > 0) amount.set(point, t * t * (3 - 2 * t));
  }
  for (let i = 0; i < 40; i += 1) {
    const moved = [];
    for (const [point, share] of amount) {
      const around = neighbours.get(point);
      const centre = [0, 0, 0];
      for (const other of around) for (let k = 0; k < 3; k += 1) centre[k] += body[other * 3 + k] / around.size;
      moved.push([point, centre.map((value, k) => body[point * 3 + k] + (value - body[point * 3 + k]) * share * 0.6)]);
    }
    for (const [point, place] of moved) for (let k = 0; k < 3; k += 1) body[point * 3 + k] = place[k];
  }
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

const smooth = (low, high, value) => {
  const t = Math.min(1, Math.max(0, (value - low) / (high - low)));
  return t * t * (3 - 2 * t);
};

/**
 * Where the skin looks different, per point of the body, for the game's skin shader:
 * `flush` (0 to 1) is how much redder it is, as on knees, elbows, knuckles, toes, ears, the
 * nose and the cheeks; `lips` marks the lips; `veins` is how clearly veins show, as on the
 * forearms, the backs of the hands, the shins and feet, the neck and the temples.
 */
function skinMarks(body) {
  const { skeleton, bodyWeights } = data;
  const joint = (bone) => jointPosition(skeleton, body, skeleton.bones[bone].head);
  const knees = ['L', 'R'].map((side) => joint(`lowerleg01.${side}`));
  const elbows = ['L', 'R'].map((side) => joint(`lowerarm01.${side}`));
  const eyes = ['L', 'R'].map((side) => joint(`eye.${side}`));
  const eyeLine = (eyes[0][1] + eyes[1][1]) / 2;
  const face = [(eyes[0][0] + eyes[1][0]) / 2, eyeLine, (eyes[0][2] + eyes[1][2]) / 2];
  const eyesApart = Math.abs(eyes[0][0] - eyes[1][0]);
  const count = body.length / 3;
  // The widest and the furthest forward the head reaches, for ears and nose.
  let headWide = 0;
  let headFront = -Infinity;
  const share = (p, test) => {
    let sum = 0;
    for (const [name, weight] of bodyWeights[p]) if (test(name)) sum += weight;
    return sum;
  };
  for (let p = 0; p < count; p += 1) {
    if (share(p, (name) => name === 'head') < 0.8) continue;
    const y = body[p * 3 + 1];
    if (y < eyeLine - eyesApart * 1.2 || y > eyeLine + eyesApart * 0.3) continue;
    headWide = Math.max(headWide, Math.abs(body[p * 3] - face[0]));
    headFront = Math.max(headFront, body[p * 3 + 2]);
  }
  const flush = new Float32Array(count);
  const lips = new Float32Array(count);
  const veins = new Float32Array(count);
  for (let p = 0; p < count; p += 1) {
    const [x, y, z] = [body[p * 3], body[p * 3 + 1], body[p * 3 + 2]];
    const near = (at, reach) => 1 - smooth(0, reach, Math.hypot(x - at[0], y - at[1], z - at[2]));
    const head = share(p, (name) => name === 'head' || name.startsWith('oris') || name.startsWith('levator') || name.startsWith('risorius') || name === 'jaw' || name.startsWith('special'));
    const aside = Math.abs(x - face[0]) / headWide;
    const height = (y - eyeLine) / eyesApart;
    const ears = head * smooth(0.8, 0.92, aside) * smooth(-1.1, -0.9, height) * (1 - smooth(0.1, 0.3, height));
    const nose = head * smooth(headFront - 0.25, headFront - 0.05, z) * smooth(-0.9, -0.7, height) * (1 - smooth(-0.1, 0.1, height));
    const cheeks = head * smooth(0.25, 0.4, aside) * (1 - smooth(0.6, 0.75, aside)) * smooth(-0.9, -0.6, height) * (1 - smooth(-0.45, -0.2, height)) * smooth(face[2] - 0.3, face[2] + 0.2, z);
    const knuckles = share(p, (name) => name.startsWith('finger') || name.startsWith('metacarpal'));
    const toes = share(p, (name) => name.startsWith('toe'));
    flush[p] = Math.min(1, Math.max(
      0.55 * ears, 0.35 * nose, 0.45 * cheeks, 0.35 * knuckles, 0.4 * toes,
      0.45 * Math.max(...knees.map((at) => near(at, 0.7))), 0.35 * Math.max(...elbows.map((at) => near(at, 0.6))),
    ));
    lips[p] = smooth(0.55, 0.9, share(p, (name) => name.startsWith('oris')));
    const forearm = share(p, (name) => name.startsWith('lowerarm') || name.startsWith('wrist') || name.startsWith('metacarpal'));
    const shin = share(p, (name) => name.startsWith('lowerleg') || name.startsWith('foot'));
    const neck = share(p, (name) => name.startsWith('neck'));
    const arm = share(p, (name) => name.startsWith('upperarm'));
    const temples = head * smooth(0.6, 0.8, aside) * smooth(0.05, 0.35, height);
    veins[p] = Math.min(1, Math.max(0.08, 0.95 * forearm, 0.7 * shin, 0.45 * neck, 0.35 * arm, 0.4 * temples));
  }
  return { flush, lips, veins };
}

function sculpt(build) {
  const body = blendBody(build);
  keepPlain(body, neighboursOf());
  const marks = skinMarks(body);
  const skin = skinPiece(data, body);
  // skinPiece leaves out the inside of the mouth by its place in the picture, which also
  // catches a few faces along the back. Clothes hide those holes; bare skin needs them back.
  const head = numberOf.get('head');
  const kept = new Set(skin.faces);
  skin.faces = data.base.faces.filter(
    (face) => face.group === 'body' && (kept.has(face) || !face.corners.every(({ v }) => skin.weights[v][0][0] === head)),
  );
  const whole = new ModelPart(REGIONS, PICTURE);
  whole.add(skin, skin.faces, () => 'skin', MATERIAL.skin);
  const eyes = fitPiece(data, body, packFolder, 'eyes/low-poly/low-poly');
  whole.add(eyes, eyes.faces, () => `eyes ${EYES[0]}`, MATERIAL.eye);
  const brows = fitPiece(data, body, packFolder, `eyebrows/${build.brow}/${build.brow}`);
  whole.add(brows, brows.faces, () => `brows ${build.brow}`, MATERIAL.lash);
  if (build.hair) {
    const hair = fitPiece(data, body, packFolder, `hair/${build.hair}/${build.hair}`);
    whole.add(hair, hair.faces, () => `hair ${build.hair}`, MATERIAL.hair);
  }
  // Barefoot: the soles of the feet are the lowest points.
  const { bones, eyeLevel } = standUp(data, body, skin, [whole]);
  // Which point of the bare body each point of the model comes from.
  const fromBody = new Int32Array(whole.positions.length / 3).fill(-1);
  for (const [id, number] of whole.known) {
    const [key, v] = id.split('/');
    if (key === 'body') fromBody[number] = Number(v);
  }
  return { part: whole, bones, eyeLevel, marks, fromBody };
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
const toShort = (value) => Math.round(Math.min(1, Math.max(0, value)) * 65535);
for (const [name, build] of Object.entries(TITANS)) {
  const { part, bones, eyeLevel, marks, fromBody } = sculpt(build);
  const full = part.triangles.length / 3;
  await addSimplerLevels(part, LEVELS.map(({ triangles, error }) => ({ keep: triangles / full, error })));
  const { order, triangles } = tidyPoints(part);
  if (order.length > 65535) throw new Error(`${name} has too many points for a 16-bit list`);
  const pick = (values, width) => order.flatMap((old) => values.slice(old * width, old * width + width));
  const headBones = new Map([[numberOf.get('head'), 1], [numberOf.get('neck'), 0.45]]);
  const shares = pick(part.shares, 4);
  const joints = pick(part.bones, 4);
  // Skin: how red it is (lips above one half) and how clearly veins show. Anything else:
  // its place in the picture. Then what the surface is, and how far it turns with the head.
  const details = order.flatMap((old, i) => {
    const material = part.materials[old];
    const turns = [0, 1, 2, 3].reduce((sum, k) => sum + (headBones.get(joints[i * 4 + k]) ?? 0) * shares[i * 4 + k], 0);
    const v = fromBody[old];
    const [first, second] = material === MATERIAL.skin
      ? [0.5 * Math.max(marks.flush[v], marks.lips[v] > 0 ? 1 + marks.lips[v] : 0), marks.veins[v]]
      : [part.places[old * 2], part.places[old * 2 + 1]];
    return [toShort(first), toShort(second), material, Math.round(turns * 65535)];
  });
  list.push({
    name,
    sex: 'both',
    height: round(part.positions.reduce((top, value, i) => (i % 3 === 1 ? Math.max(top, value) : top), 0)),
    elderly: (build.age ?? 0) > 0.5,
    bald: build.hair === null,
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
writeFileSync(join(target, 'titans.bin'), Buffer.concat(chunks));
writeFileSync(join(target, 'titans.json'), JSON.stringify({ people: list, eyes: EYES, picture: PICTURE, eyeStep: 256 / PICTURE }));
console.log(`Saved ${list.length} Titans in ${target} (${(size / 1e6).toFixed(2)} MB)`);
await paintTitans({ regions: Object.fromEntries(Object.entries(REGIONS).filter(([key]) => key !== 'skin')), size: PICTURE, packFolder, sources: SOURCES, target });
console.log('Painted the shared picture');
