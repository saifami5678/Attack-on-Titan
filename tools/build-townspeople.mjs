/**
 * Builds the townspeople from the open MakeHuman data (CC0): nine figures of different age,
 * build and origin, each in four shapes from near to far. Their clothes and hair are painted
 * in neutral tones, because the game gives every single person colours of their own.
 *
 * The finished files are part of the project, so this only needs to run again to change
 * them:   node tools/build-townspeople.mjs <MakeHuman data folder> <asset pack folder>
 * The original files are listed in public/assets/models/SOURCES.md.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { MATERIAL, ModelPart, addSimplerLevels, fitPiece, numberOf, openHumanData, shapeBody, skinPiece, standUp } from './human-builder.mjs';
import { jointPosition, smoothNormals } from './makehuman.mjs';
import { paintTownspeople } from './townspeople-pictures.mjs';

const [, , dataFolder, packFolder] = process.argv;
if (!dataFolder || !packFolder) throw new Error('Give the MakeHuman data folder and the asset pack folder');
const target = fileURLToPath(new URL('../public/assets/models/townspeople/', import.meta.url));
mkdirSync(target, { recursive: true });
const data = openHumanData(dataFolder);

/**
 * Outfits. `bottom` says how trousers and skirts are told apart from shirts, so that each can
 * have its own colour: by the blue of the original picture, by a rectangle in that picture
 * [left, top, right, bottom], or by everything on the body below a joint.
 */
const SHIRT = { suit: 'male_casualsuit01', bottom: { below: 'spine05', lower: 0.35 } };
const OVERALLS = { suit: 'male_worksuit01', bottom: 'blue' };
const TUNIC = { suit: 'male_casualsuit03', bottom: 'blue' };
const JACKET = { suit: 'male_casualsuit05', bottom: { area: [0.02, 0.555, 0.6, 1] } };
const DRESS = { suit: 'female_elegantsuit01', bottom: { below: 'spine05', lower: 0.35 }, longSkirt: true };

const TOWNSPEOPLE = {
  labourer: { sex: 'male', height: 1.78, muscle: 0.5, ...SHIRT, hair: 'short02', brow: 'eyebrow012', skin: 'young_caucasian_male/young_lightskinned_male_diffuse' },
  baker: { sex: 'male', origin: 'asian', height: 1.71, muscle: 0.3, age: 0.3, weight: 0.45, ...OVERALLS, hair: 'short04', brow: 'eyebrow012', skin: 'middleage_asian_male/middleage_lightskinned_male_diffuse2' },
  elder: { sex: 'male', height: 1.69, muscle: 0.2, age: 0.72, ...TUNIC, hair: 'short01', hat: 'felt', brow: 'eyebrow009', skin: 'old_caucasian_male/old_lightskinned_male_diffuse' },
  guard: { sex: 'male', origin: 'african', height: 1.84, muscle: 0.7, ...JACKET, hair: 'short03', brow: 'eyebrow012', skin: 'young_african_male/young_darkskinned_male_diffuse', tool: 'spear' },
  farmer: { sex: 'male', height: 1.75, muscle: 0.5, age: 0.3, ...OVERALLS, hair: 'short02', hat: 'straw', brow: 'eyebrow012', skin: 'middleage_caucasian_male/middleage_lightskinned_male_diffuse', tool: 'hoe' },
  townswoman: { sex: 'female', height: 1.67, muscle: 0.3, ...DRESS, hair: 'braid01', brow: 'eyebrow010', skin: 'young_caucasian_female/young_lightskinned_female_diffuse' },
  weaver: { sex: 'female', origin: 'african', height: 1.64, muscle: 0.3, age: 0.3, weight: 0.35, ...DRESS, hair: 'bob01', brow: 'eyebrow010', skin: 'middleage_african_female/middleage_darkskinned_female_diffuse' },
  grandmother: { sex: 'female', height: 1.58, muscle: 0.2, age: 0.75, weight: 0.15, ...DRESS, hair: 'bob02', brow: 'eyebrow009', skin: 'old_caucasian_female/old_lightskinned_female_diffuse' },
  gardener: { sex: 'female', origin: 'asian', height: 1.62, muscle: 0.4, ...OVERALLS, hair: 'ponytail01', hat: 'straw', brow: 'eyebrow010', skin: 'young_asian_female/young_lightskinned_female_diffuse3', tool: 'hoe' },
};

/** Where each picture goes in the combined one; see REGIONS in build-human.mjs. */
const REGIONS = {
  suit: { to: [0, 0, 1280, 1280], from: [0, 0, 1, 1] },
  face: { to: [1280, 0, 768, 1400], from: [0.636, 0.175, 0.364, 0.68] },
  hands: { to: [1280, 1400, 768, 392], from: [0.345, 0.785, 0.42, 0.208] },
  skin: { to: [1280, 1792, 256, 256], from: [0, 0, 1, 1] },
  hair: { to: [0, 1280, 768, 768], from: [0, 0, 1, 1] },
  boots: { to: [768, 1280, 512, 512], from: [0, 0, 1, 1] },
  eyes: { to: [768, 1792, 256, 256], from: [0, 0, 1, 1] },
  brows: { to: [1024, 1792, 256, 256], from: [0, 0, 1, 1] },
  hat: { to: [1536, 1792, 256, 256], from: [0, 0, 1, 1] },
  tool: { to: [1792, 1792, 256, 256], from: [0, 0, 1, 1] },
};
const PICTURE_SIZE = 2048;

/** Triangles of each shape, from near to far, and how far it may stray from the original. */
const LEVELS = [
  { triangles: 9000, error: 0.01 },
  { triangles: 2600, error: 0.03 },
  { triangles: 780, error: 0.12 },
  { triangles: 240, error: 0.4 },
];

const smoothstep = (from, to, value) => {
  const t = Math.min(1, Math.max(0, (value - from) / (to - from)));
  return t * t * (3 - 2 * t);
};
const heightOf = (body, bone) => jointPosition(data.skeleton, body, data.skeleton.bones[bone].head)[1];

/**
 * Lets a knee-length skirt reach down to the boots and widen on the way. It hangs from the
 * hips and is carried along by both legs, each on its own side.
 */
function lengthenSkirt(suit, body) {
  const hips = heightOf(body, 'upperleg01.L');
  const ankle = heightOf(body, 'foot.L');
  const bones = { pelvis: numberOf.get('pelvis'), left: numberOf.get('left_thigh'), right: numberOf.get('right_thigh') };
  const arms = new Set(['left', 'right'].flatMap((side) => ['upperarm', 'forearm', 'wrist', 'hand'].map((name) => numberOf.get(`${side}_${name}`))));
  const skirt = [];
  let hem = Infinity;
  for (let i = 0; i < suit.points.length / 3; i += 1) {
    if (arms.has(suit.weights[i][0][0]) || suit.points[i * 3 + 1] > hips) continue;
    skirt.push(i);
    hem = Math.min(hem, suit.points[i * 3 + 1]);
  }
  const newHem = ankle + 1.15;
  const middle = skirt.reduce((sum, i) => sum + suit.points[i * 3 + 2], 0) / skirt.length;
  for (const i of skirt) {
    const [x, y, z] = suit.points.subarray(i * 3, i * 3 + 3);
    const down = (hips - y) / (hips - hem);
    suit.points[i * 3] = x * (1 + 0.42 * down);
    suit.points[i * 3 + 1] = hips - down * (hips - newHem);
    suit.points[i * 3 + 2] = middle + (z - middle) * (1 + 0.75 * down);
    const carried = 0.62 * smoothstep(0, 0.5, down);
    const left = smoothstep(-1.1, 1.1, x);
    const before = smoothstep(0, 0.25, down);
    // Near the hips the original weights blend into the new ones.
    const mixed = new Map(suit.weights[i].map(([bone, share]) => [bone, share * (1 - before)]));
    const add = (bone, share) => mixed.set(bone, (mixed.get(bone) ?? 0) + share * before);
    add(bones.pelvis, 1 - carried);
    add(bones.left, carried * left);
    add(bones.right, carried * (1 - left));
    const top = [...mixed].sort((a, b) => b[1] - a[1]).slice(0, 4);
    const total = top.reduce((sum, [, share]) => sum + share, 0);
    suit.weights[i] = Array.from({ length: 4 }, (_, k) => (top[k] ? [top[k][0], top[k][1] / total] : [0, 0]));
  }
  suit.normals = smoothNormals(suit.points, suit.faces);
  // Nobody sees the legs inside the skirt.
  return { top: hips, bottom: newHem + 0.5 };
}

/** Whether each face of the clothes belongs to the trousers or skirt; null if the colour decides. */
function zonesOf(suit, body, { bottom }) {
  if (bottom === 'blue') return suit.faces.map(() => null);
  if (bottom.area) {
    const [left, top, right, low] = bottom.area;
    return suit.faces.map(({ corners }) => {
      const u = suit.places[corners[0].t * 2];
      const v = suit.places[corners[0].t * 2 + 1];
      return u > left && u < right && v > top && v < low;
    });
  }
  const limit = heightOf(body, bottom.below) - bottom.lower;
  const arms = new Set(['left', 'right'].flatMap((side) => ['upperarm', 'forearm', 'wrist', 'hand'].map((name) => numberOf.get(`${side}_${name}`))));
  return suit.faces.map(({ corners }) => {
    if (arms.has(suit.weights[corners[0].v][0][0])) return false;
    return corners.reduce((sum, { v }) => sum + suit.points[v * 3 + 1], 0) / corners.length < limit;
  });
}

/** A straight pole or blade between two heights, in metres, with its picture on the left (wood) or right (iron). */
function addBlock(part, [x0, y0, z0], [x1, y1, z1], material) {
  const corner = (i) => [i & 1 ? x1 : x0, i & 2 ? y1 : y0, i & 4 ? z1 : z0];
  const { to } = REGIONS.tool;
  const offset = material === MATERIAL.iron ? 0.5 : 0;
  const sides = [[1, 5, 7, 3, 1, 0, 0], [4, 0, 2, 6, -1, 0, 0], [2, 3, 7, 6, 0, 1, 0], [4, 5, 1, 0, 0, -1, 0], [5, 4, 6, 7, 0, 0, 1], [0, 1, 3, 2, 0, 0, -1]];
  for (const [a, b, c, d, nx, ny, nz] of sides) {
    const first = part.positions.length / 3;
    [a, b, c, d].forEach((index, k) => {
      const [x, y, z] = corner(index);
      part.positions.push(x, y, z);
      part.normals.push(nx, ny, nz);
      part.places.push((to[0] + to[2] * (offset + (k === 1 || k === 2 ? 0.42 : 0.08))) / PICTURE_SIZE, (to[1] + to[3] * (k > 1 ? 0.92 : 0.08)) / PICTURE_SIZE);
      part.bones.push(TOOL_BONE, 0, 0, 0);
      part.shares.push(1, 0, 0, 0);
      part.materials.push(material);
    });
    part.triangles.push(first, first + 1, first + 2, first, first + 2, first + 3);
  }
}

/** Tools hang on an extra bone, the last one, which the game places in the person's hands. */
const TOOL_BONE = numberOf.size;
/** A tool stands along Y with the middle of its grip at 0, and its blade points along Z. */
function addTool(part, kind) {
  if (kind === 'spear') {
    addBlock(part, [-0.016, -1.15, -0.016], [0.016, 0.98, 0.016], MATERIAL.wood);
    addBlock(part, [-0.03, 0.98, -0.008], [0.03, 1.2, 0.008], MATERIAL.iron);
    addBlock(part, [-0.014, 1.2, -0.005], [0.014, 1.31, 0.005], MATERIAL.iron);
  } else {
    addBlock(part, [-0.015, -0.72, -0.015], [0.015, 0.74, 0.015], MATERIAL.wood);
    addBlock(part, [-0.085, 0.7, 0.01], [0.085, 0.716, 0.2], MATERIAL.iron);
  }
}

function dress(person) {
  const body = shapeBody(data, person);
  const piece = (path) => fitPiece(data, body, packFolder, path);
  const suit = piece(`clothes/${person.suit}/${person.suit}`);
  const zones = zonesOf(suit, body, person);
  const boots = piece('clothes/shoes03/shoes03');
  const hair = piece(`hair/${person.hair}/${person.hair}`);
  const eyes = piece('eyes/low-poly/low-poly');
  const brows = piece(`eyebrows/${person.brow}/${person.brow}`);
  const skin = skinPiece(data, body);
  const inSkirt = person.longSkirt ? lengthenSkirt(suit, body) : null;

  const covered = new Set([...suit.hidden, ...boots.hidden]);
  const hands = new Set(['left', 'right'].map((side) => numberOf.get(`${side}_hand`)));
  const visible = skin.faces.filter(({ corners }) => {
    if (corners.every(({ v }) => covered.has(v))) return false;
    if (!inSkirt || hands.has(skin.weights[corners[0].v][0][0]) || skin.weights[corners[0].v][0][0] > numberOf.get('right_toes')) return true;
    const isArm = Math.abs(body[corners[0].v * 3]) > 3;
    const y = body[corners[0].v * 3 + 1];
    return isArm || y > inSkirt.top || y < inSkirt.bottom;
  });

  const whole = new ModelPart(REGIONS, PICTURE_SIZE);
  whole.add(suit, suit.faces, () => 'suit', MATERIAL.cloth);
  whole.add(boots, boots.faces, () => 'boots', MATERIAL.leather);
  whole.add(skin, visible, skin.regionOf, MATERIAL.skin);
  whole.add(eyes, eyes.faces, () => 'eyes', MATERIAL.eye);
  whole.add(brows, brows.faces, () => 'brows', MATERIAL.lash);
  whole.add(hair, hair.faces, () => 'hair', MATERIAL.hair);
  if (person.hat) {
    const hat = piece('clothes/fedora01/fedora01');
    whole.add(hat, hat.faces, () => 'hat', MATERIAL.leather);
  }
  const { bones, eyeLevel } = standUp(data, body, boots, [whole]);
  if (person.tool) addTool(whole, person.tool);
  const suitAreas = suit.faces.map(({ corners }, i) => ({
    zone: zones[i],
    places: corners.map(({ t }) => [suit.places[t * 2], suit.places[t * 2 + 1]]),
  }));
  return { part: whole, bones, eyeLevel, suitAreas };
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
const pictures = {};
const round = (value) => Math.round(value * 1e5) / 1e5;
for (const [name, person] of Object.entries(TOWNSPEOPLE)) {
  const { part, bones, eyeLevel, suitAreas } = dress(person);
  const full = part.triangles.length / 3;
  await addSimplerLevels(part, LEVELS.map(({ triangles, error }) => ({ keep: triangles / full, error })));
  // Nobody among the townspeople is ever shown with every triangle.
  const [whole] = part.levels.splice(0, 1);
  part.triangles.splice(0, whole.count);
  for (const level of part.levels) level.start -= whole.count;
  const { order, triangles } = tidyPoints(part);
  if (order.length > 65535) throw new Error(`${name} has too many points for a 16-bit list`);
  const pick = (values, width) => order.flatMap((old) => values.slice(old * width, old * width + width));
  const headBones = new Map([[numberOf.get('head'), 1], [numberOf.get('neck'), 0.45]]);
  const shares = pick(part.shares, 4);
  const joints = pick(part.bones, 4);
  const places = pick(part.places, 2);
  const materials = pick(part.materials, 1);
  // Place in the picture, what it is made of, and how far it turns along with the head.
  const details = order.flatMap((_, i) => {
    const turns = [0, 1, 2, 3].reduce((sum, k) => sum + (headBones.get(joints[i * 4 + k]) ?? 0) * shares[i * 4 + k], 0);
    return [places[i * 2] * 65535, places[i * 2 + 1] * 65535, materials[i], turns * 65535].map(Math.round);
  });
  list.push({
    name,
    sex: person.sex,
    height: person.height,
    elderly: (person.age ?? 0) > 0.5,
    tool: person.tool ?? null,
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
  pictures[name] = { ...person, suitAreas };
  console.log(`${name}: ${order.length} points, ${part.levels.map(({ count }) => count / 3).join(' / ')} of ${full} triangles`);
}
writeFileSync(`${target}townspeople.bin`, Buffer.concat(chunks));
writeFileSync(`${target}townspeople.json`, JSON.stringify({ people: list }));
console.log(`Shapes: ${(size / 1e6).toFixed(2)} MB`);
await paintTownspeople({ people: pictures, regions: REGIONS, size: PICTURE_SIZE, packFolder, target });
console.log(`Saved ${list.length} townspeople in ${target}`);
