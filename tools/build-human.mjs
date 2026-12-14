/**
 * Builds the people of this world from the open MakeHuman data (CC0): shapes a body,
 * dresses it, attaches it to a simplified skeleton and writes one model file per person,
 * plus one picture that holds skin, clothes and hair together.
 *
 * The finished files are part of the project, so this only needs to run again to change
 * them:   node tools/build-human.mjs <MakeHuman data folder> <asset pack folder>
 * The original files are listed in public/assets/models/SOURCES.md.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { paintPictures } from './human-pictures.mjs';
import {
  METRES,
  applyTarget,
  borrowWeights,
  fitClothing,
  jointPosition,
  readClothing,
  readObj,
  readSkeleton,
  readWeights,
  smoothNormals,
} from './makehuman.mjs';

const [, , dataFolder, packFolder] = process.argv;
if (!dataFolder || !packFolder) throw new Error('Give the MakeHuman data folder and the asset pack folder');
const target = fileURLToPath(new URL('../public/assets/models/', import.meta.url));
mkdirSync(target, { recursive: true });

/** Real average heights of young adults in Central Europe, in metres. */
const PEOPLE = {
  man: { sex: 'male', height: 1.8, muscle: 0.4, hair: 'short02', hairPicture: 'short02_diffuse', brow: 'eyebrow012', skin: 'young_caucasian_male/young_lightskinned_male_diffuse' },
  woman: { sex: 'female', height: 1.68, muscle: 0.3, hair: 'ponytail01', hairPicture: 'ponytail01_diffuse', brow: 'eyebrow010', skin: 'young_caucasian_female/young_lightskinned_female_diffuse' },
};

/**
 * Where each picture goes in the combined one, as shares of its width and height, and
 * which part of the original is used. Both are [left, top, width, height].
 */
export const REGIONS = {
  suit: { to: [0, 0, 1280, 1280], from: [0, 0, 1, 1] },
  face: { to: [1280, 0, 768, 1400], from: [0.636, 0.175, 0.364, 0.68] },
  hands: { to: [1280, 1400, 768, 392], from: [0.345, 0.785, 0.42, 0.208] },
  skin: { to: [1280, 1792, 256, 256], from: [0, 0, 1, 1] },
  hair: { to: [0, 1280, 768, 768], from: [0, 0, 1, 1] },
  boots: { to: [768, 1280, 512, 512], from: [0, 0, 1, 1] },
  eyes: { to: [768, 1792, 256, 256], from: [0, 0, 1, 1] },
  brows: { to: [1024, 1792, 256, 256], from: [0, 0, 1, 1] },
  lashes: { to: [1536, 1792, 512, 256], from: [0, 0, 1, 1] },
};
const PICTURE_SIZE = 2048;

/** What a surface is made of, for the shader. */
const MATERIAL = { skin: 0, cloth: 1, leather: 2, hair: 3, eye: 4, lash: 5 };

/**
 * The bones that move, named after the MakeHuman bone where each one starts, with the
 * bone they hang on. All other bones are merged into the nearest one listed here.
 */
const BONES = [
  ['pelvis', 'root', null],
  ['spine1', 'spine05', 'pelvis'],
  ['spine2', 'spine04', 'spine1'],
  ['spine3', 'spine03', 'spine2'],
  ['spine4', 'spine02', 'spine3'],
  ['spine5', 'spine01', 'spine4'],
  ['neck', 'neck01', 'spine5'],
  ['head', 'head', 'neck'],
];
for (const [side, letter] of [['left', 'L'], ['right', 'R']]) {
  const own = (name) => `${side}_${name}`;
  BONES.push(
    [own('clavicle'), `clavicle.${letter}`, 'spine5'],
    [own('shoulder'), `shoulder01.${letter}`, own('clavicle')],
    [own('upperarm'), `upperarm01.${letter}`, own('shoulder')],
    [own('forearm'), `lowerarm01.${letter}`, own('upperarm')],
    [own('wrist'), `lowerarm02.${letter}`, own('forearm')],
    [own('hand'), `wrist.${letter}`, own('wrist')],
    [own('thigh'), `upperleg01.${letter}`, 'pelvis'],
    [own('shin'), `lowerleg01.${letter}`, own('thigh')],
    [own('foot'), `foot.${letter}`, own('shin')],
    [own('toes'), `toe2-1.${letter}`, own('foot')],
  );
  for (let finger = 1; finger <= 5; finger += 1) {
    for (let joint = 1; joint <= 3; joint += 1) {
      BONES.push([own(`finger${finger}${joint}`), `finger${finger}-${joint}.${letter}`, joint === 1 ? own('hand') : own(`finger${finger}${joint - 1}`)]);
    }
  }
}
// Finger bones start at the palm, not at the wrist's hidden hand bones; toes move as one.
const MERGED = { 'toe1-1': 'toes', 'toe3-1': 'toes', 'toe4-1': 'toes', 'toe5-1': 'toes' };

const base = readObj(join(dataFolder, '3dobjs/base.obj'));
const skeleton = readSkeleton(join(dataFolder, 'rigs/default.mhskel'));
const bodyWeights = readWeights(join(dataFolder, 'rigs/default_weights.mhw'), base.points.length / 3);

const boneNumber = new Map(BONES.map(([, source], i) => [source, i]));
const numberOf = new Map(BONES.map(([name], i) => [name, i]));
/** The moving bone that takes over the work of any MakeHuman bone. */
function movingBone(name) {
  for (let at = name; at; at = skeleton.bones[at].parent) {
    const number = boneNumber.get(at);
    if (number !== undefined) return number;
    const [stem, letter] = at.split('.');
    if (MERGED[stem]) return numberOf.get(`${letter === 'L' ? 'left' : 'right'}_${MERGED[stem]}`);
  }
  return 0;
}

/** The four strongest bones of a point, adding up to 1. */
function strongest(weights) {
  const merged = new Map();
  for (const [name, strength] of weights) {
    const bone = movingBone(name);
    merged.set(bone, (merged.get(bone) ?? 0) + strength);
  }
  const top = [...merged].sort((a, b) => b[1] - a[1]).slice(0, 4);
  if (top.length === 0) top.push([0, 1]);
  const total = top.reduce((sum, [, strength]) => sum + strength, 0);
  return Array.from({ length: 4 }, (_, i) => (top[i] ? [top[i][0], top[i][1] / total] : [0, 0]));
}

function shapeBody({ sex, height, muscle }) {
  const body = base.points.slice();
  const folder = join(dataFolder, 'targets/macrodetails');
  applyTarget(body, join(folder, `caucasian-${sex}-young.target`), 1);
  applyTarget(body, join(folder, `universal-${sex}-young-averagemuscle-averageweight.target`), 1 - muscle);
  applyTarget(body, join(folder, `universal-${sex}-young-maxmuscle-averageweight.target`), muscle);
  applyTarget(body, join(folder, `proportions/${sex}-young-averagemuscle-averageweight-idealproportions.target`), 0.5);
  const size = (points) => {
    let low = Infinity;
    let high = -Infinity;
    for (let i = 1; i < 13380 * 3; i += 3) {
      low = Math.min(low, points[i]);
      high = Math.max(high, points[i]);
    }
    return (high - low) * METRES;
  };
  const before = size(body);
  const change = height > before ? 'max' : 'min';
  const path = join(folder, `height/${sex}-young-averagemuscle-averageweight-${change}height.target`);
  const extreme = body.slice();
  applyTarget(extreme, path, 1);
  applyTarget(body, path, (height - before) / (size(extreme) - before));
  return body;
}

/** Collects corners and triangles, sharing corners that are the same in every way. */
class ModelPart {
  positions = [];
  normals = [];
  places = [];
  bones = [];
  shares = [];
  materials = [];
  triangles = [];
  known = new Map();

  add(source, faces, regionOf, material) {
    const { key, points, normals, places, weights } = source;
    for (const face of faces) {
      const region = regionOf(face);
      const { to, from } = REGIONS[region];
      const corners = face.corners.map(({ v, t }) => {
        const id = `${key}/${v}/${t}/${region}`;
        const known = this.known.get(id);
        if (known !== undefined) return known;
        const number = this.positions.length / 3;
        this.known.set(id, number);
        for (let k = 0; k < 3; k += 1) {
          this.positions.push(points[v * 3 + k]);
          this.normals.push(normals[v * 3 + k]);
        }
        for (let k = 0; k < 2; k += 1) {
          const share = (places[t * 2 + k] - from[k]) / from[k + 2];
          this.places.push((to[k] + share * to[k + 2]) / PICTURE_SIZE);
        }
        for (const [bone, strength] of weights[v]) {
          this.bones.push(bone);
          this.shares.push(strength);
        }
        this.materials.push(material);
        return number;
      });
      for (let i = 2; i < corners.length; i += 1) this.triangles.push(corners[0], corners[i - 1], corners[i]);
    }
  }
}

function dress(person) {
  const body = shapeBody(person);
  const piece = (path) => {
    const clothing = readClothing(join(packFolder, `${path}.mhclo`));
    const mesh = readObj(join(packFolder, `${path}.obj`));
    const points = fitClothing(clothing, body);
    return {
      key: path,
      points,
      places: mesh.places,
      faces: mesh.faces,
      normals: smoothNormals(points, mesh.faces),
      weights: borrowWeights(clothing, bodyWeights).map(strongest),
      hidden: clothing.hidden,
    };
  };
  const suit = piece('clothes/male_casualsuit05/male_casualsuit05');
  const boots = piece('clothes/shoes03/shoes03');
  const hair = piece(`hair/${person.hair}/${person.hair}`);
  const eyes = piece('eyes/low-poly/low-poly');
  const brows = piece(`eyebrows/${person.brow}/${person.brow}`);
  const lashes = piece('eyelashes/eyelashes01/eyelashes01');

  const bodyFaces = base.faces.filter((face) => face.group === 'body');
  const skin = {
    key: 'body',
    points: body,
    places: base.places,
    normals: smoothNormals(body, bodyFaces),
    weights: bodyWeights.map(strongest),
  };
  const covered = new Set([...suit.hidden, ...boots.hidden]);
  const placeOf = (face) => {
    const { t } = face.corners[0];
    return [base.places[t * 2], base.places[t * 2 + 1]];
  };
  const visible = bodyFaces.filter((face) => {
    const [u, v] = placeOf(face);
    // The lining of the closed mouth is never seen.
    const lining = (u < 0.16 && v > 0.35 && v < 0.47) || (u > 0.75 && v > 0.855);
    return !lining && !face.corners.every((corner) => covered.has(corner.v));
  });
  const headBones = new Set([numberOf.get('neck'), numberOf.get('head')]);
  const isHead = (face) => {
    const strength = skin.weights[face.corners[0].v].reduce((sum, [bone, share]) => sum + (headBones.has(bone) ? share : 0), 0);
    return strength > 0.5;
  };
  const skinRegion = (face) => {
    const [u, v] = placeOf(face);
    if (u > 0.636 && v > 0.175 && v < 0.855) return 'face';
    return u > 0.345 && u < 0.765 && v > 0.785 ? 'hands' : 'skin';
  };

  // The head is a part of its own, because you do not see your own head from inside it.
  const head = new ModelPart();
  head.add(skin, visible.filter(isHead), skinRegion, MATERIAL.skin);
  head.add(eyes, eyes.faces, () => 'eyes', MATERIAL.eye);
  head.add(brows, brows.faces, () => 'brows', MATERIAL.lash);
  head.add(lashes, lashes.faces, () => 'lashes', MATERIAL.lash);
  head.add(hair, hair.faces, () => 'hair', MATERIAL.hair);
  const rest = new ModelPart();
  rest.add(suit, suit.faces, () => 'suit', MATERIAL.cloth);
  rest.add(boots, boots.faces, () => 'boots', MATERIAL.leather);
  rest.add(skin, visible.filter((face) => !isHead(face)), skinRegion, MATERIAL.skin);

  // Stand on the soles of the boots, in metres.
  let sole = Infinity;
  for (let i = 1; i < boots.points.length; i += 3) sole = Math.min(sole, boots.points[i]);
  const place = (x, y, z) => [x * METRES, (y - sole) * METRES, z * METRES];
  for (const part of [head, rest]) {
    for (let i = 0; i < part.positions.length; i += 3) {
      const [x, y, z] = place(part.positions[i], part.positions[i + 1], part.positions[i + 2]);
      part.positions[i] = x;
      part.positions[i + 1] = y;
      part.positions[i + 2] = z;
    }
  }
  const joint = (name) => place(...jointPosition(skeleton, body, name));
  const bones = BONES.map(([name, source, parent]) => ({
    name,
    parent: parent === null ? -1 : numberOf.get(parent),
    at: joint(skeleton.bones[source].head),
  }));
  const eye = ['eye.L', 'eye.R'].map((name) => joint(skeleton.bones[name].head));
  const eyeLevel = eye[0].map((value, k) => (value + eye[1][k]) / 2);
  return { parts: { head, body: rest }, bones, eyeLevel };
}

/** Writes a glTF binary file: a small description followed by the raw numbers. */
function writeModel(path, { parts, bones, eyeLevel }, person) {
  const chunks = [];
  const bufferViews = [];
  const accessors = [];
  let offset = 0;
  const store = (array, type, componentType, options = {}) => {
    const bytes = Buffer.from(array.buffer, array.byteOffset, array.byteLength);
    const padding = (4 - (bytes.length % 4)) % 4;
    bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: bytes.length, ...(options.target ? { target: options.target } : {}) });
    chunks.push(bytes, Buffer.alloc(padding));
    offset += bytes.length + padding;
    const width = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 }[type];
    const accessor = { bufferView: bufferViews.length - 1, componentType, count: array.length / width, type };
    if (options.normalized) accessor.normalized = true;
    if (options.bounds) {
      accessor.min = [0, 1, 2].map((k) => array.reduce((low, value, i) => (i % 3 === k ? Math.min(low, value) : low), Infinity));
      accessor.max = [0, 1, 2].map((k) => array.reduce((high, value, i) => (i % 3 === k ? Math.max(high, value) : high), -Infinity));
    }
    accessors.push(accessor);
    return accessors.length - 1;
  };
  const FLOAT = 5126;
  const BYTE = 5121;
  const SHORT = 5123;
  const VERTICES = 34962;
  const INDICES = 34963;

  // Named apart from the bone called "head".
  const meshes = Object.entries(parts).map(([name, part]) => ({
    name: `drawn_${name}`,
    primitives: [
      {
        attributes: {
          POSITION: store(Float32Array.from(part.positions), 'VEC3', FLOAT, { target: VERTICES, bounds: true }),
          NORMAL: store(Float32Array.from(part.normals), 'VEC3', FLOAT, { target: VERTICES }),
          TEXCOORD_0: store(Float32Array.from(part.places), 'VEC2', FLOAT, { target: VERTICES }),
          JOINTS_0: store(Uint8Array.from(part.bones), 'VEC4', BYTE, { target: VERTICES }),
          WEIGHTS_0: store(Uint16Array.from(part.shares, (share) => Math.round(share * 65535)), 'VEC4', SHORT, { target: VERTICES, normalized: true }),
          _MATERIAL: store(Float32Array.from(part.materials), 'SCALAR', FLOAT, { target: VERTICES }),
        },
        indices: store(Uint16Array.from(part.triangles), 'SCALAR', SHORT, { target: INDICES }),
      },
    ],
  }));
  // Bones rest without any turn of their own, so their inverse is only a shift.
  const inverse = Float32Array.from(bones.flatMap(({ at: [x, y, z] }) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -x, -y, -z, 1]));
  const inverseBindMatrices = store(inverse, 'MAT4', FLOAT);
  const meshCount = meshes.length;
  const nodes = [
    ...meshes.map(({ name }, i) => ({ name, mesh: i, skin: 0 })),
    ...bones.map(({ name, parent, at }, i) => {
      const from = parent < 0 ? [0, 0, 0] : bones[parent].at;
      const children = bones.flatMap((bone, child) => (bone.parent === i ? [child + meshCount] : []));
      return { name, translation: at.map((value, k) => value - from[k]), ...(children.length > 0 ? { children } : {}) };
    }),
  ];
  const description = {
    asset: { version: '2.0', generator: 'TITAN WORLD tools/build-human.mjs', copyright: 'CC0, made with MakeHuman' },
    scene: 0,
    scenes: [{ nodes: [...meshes.map((_, i) => i), meshCount], extras: { eyeLevel, height: person.height } }],
    nodes,
    meshes,
    skins: [{ joints: bones.map((_, i) => i + meshCount), skeleton: meshCount, inverseBindMatrices }],
    accessors,
    bufferViews,
    buffers: [{ byteLength: offset }],
  };
  let json = Buffer.from(JSON.stringify(description));
  json = Buffer.concat([json, Buffer.alloc((4 - (json.length % 4)) % 4, 0x20)]);
  const numbers = Buffer.concat(chunks);
  const header = Buffer.alloc(20);
  header.write('glTF', 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(28 + json.length + numbers.length, 8);
  header.writeUInt32LE(json.length, 12);
  header.write('JSON', 16);
  const second = Buffer.alloc(8);
  second.writeUInt32LE(numbers.length, 0);
  second.write('BIN\0', 4);
  writeFileSync(path, Buffer.concat([header, json, second, numbers]));
}

for (const [name, person] of Object.entries(PEOPLE)) {
  const model = dress(person);
  for (const [part, { positions, triangles }] of Object.entries(model.parts)) {
    if (positions.length / 3 > 65535) throw new Error(`${name} ${part} has too many points for a 16-bit list`);
    console.log(`${name} ${part}: ${positions.length / 3} points, ${triangles.length / 3} triangles`);
  }
  console.log(`${name}: eyes at ${model.eyeLevel.map((value) => value.toFixed(3)).join(', ')}; ${model.bones.length} bones`);
  writeModel(join(target, `${name}.glb`), model, person);
}
await paintPictures({ people: PEOPLE, regions: REGIONS, size: PICTURE_SIZE, packFolder, target });
console.log(`Saved ${Object.keys(PEOPLE).length} people in ${target}`);
