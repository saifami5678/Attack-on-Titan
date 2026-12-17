/**
 * Builds the player's two bodies from the open MakeHuman data (CC0): shapes a body, dresses
 * it, attaches it to a simplified skeleton and writes one model file per person, plus one
 * picture that holds skin, clothes and hair together.
 *
 * The finished files are part of the project, so this only needs to run again to change
 * them:   node tools/build-human.mjs <MakeHuman data folder> <asset pack folder>
 * The original files are listed in public/assets/models/SOURCES.md.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MATERIAL, ModelPart, addSimplerLevels, fitPiece, numberOf, openHumanData, shapeBody, skinPiece, standUp } from './human-builder.mjs';
import { paintPictures } from './human-pictures.mjs';

const [, , dataFolder, packFolder] = process.argv;
if (!dataFolder || !packFolder) throw new Error('Give the MakeHuman data folder and the asset pack folder');
const target = fileURLToPath(new URL('../public/assets/models/', import.meta.url));
mkdirSync(target, { recursive: true });
const data = openHumanData(dataFolder);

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

function dress(person) {
  const body = shapeBody(data, person);
  const piece = (path) => fitPiece(data, body, packFolder, path);
  const suit = piece('clothes/male_casualsuit05/male_casualsuit05');
  const boots = piece('clothes/shoes03/shoes03');
  const hair = piece(`hair/${person.hair}/${person.hair}`);
  const eyes = piece('eyes/low-poly/low-poly');
  const brows = piece(`eyebrows/${person.brow}/${person.brow}`);
  const lashes = piece('eyelashes/eyelashes01/eyelashes01');
  const skin = skinPiece(data, body);

  const covered = new Set([...suit.hidden, ...boots.hidden]);
  const visible = skin.faces.filter((face) => !face.corners.every((corner) => covered.has(corner.v)));
  const headBones = new Set([numberOf.get('neck'), numberOf.get('head')]);
  const isHead = (face) => {
    const strength = skin.weights[face.corners[0].v].reduce((sum, [bone, share]) => sum + (headBones.has(bone) ? share : 0), 0);
    return strength > 0.5;
  };

  // The head is a part of its own, because you do not see your own head from inside it.
  const head = new ModelPart(REGIONS, PICTURE_SIZE);
  head.add(skin, visible.filter(isHead), skin.regionOf, MATERIAL.skin);
  head.add(eyes, eyes.faces, () => 'eyes', MATERIAL.eye);
  head.add(brows, brows.faces, () => 'brows', MATERIAL.lash);
  head.add(lashes, lashes.faces, () => 'lashes', MATERIAL.lash);
  head.add(hair, hair.faces, () => 'hair', MATERIAL.hair);
  const rest = new ModelPart(REGIONS, PICTURE_SIZE);
  rest.add(suit, suit.faces, () => 'suit', MATERIAL.cloth);
  rest.add(boots, boots.faces, () => 'boots', MATERIAL.leather);
  rest.add(skin, visible.filter((face) => !isHead(face)), skin.regionOf, MATERIAL.skin);
  return { parts: { head, body: rest }, ...standUp(data, body, boots, [head, rest]) };
}

/** Share of the triangles that each simpler level keeps, and how far it may stray from the original shape. */
const LEVELS = [
  { keep: 0.36, error: 0.01 },
  { keep: 0.1, error: 0.03 },
  { keep: 0.022, error: 0.12 },
];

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
        extras: { levels: part.levels },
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
  for (const [label, part] of Object.entries(model.parts)) {
    const points = part.positions.length / 3;
    if (points > 65535) throw new Error(`${name} ${label} has too many points for a 16-bit list`);
    await addSimplerLevels(part, LEVELS);
    console.log(`${name} ${label}: ${points} points, ${part.levels.map(({ count }) => count / 3).join(' / ')} triangles`);
  }
  console.log(`${name}: eyes at ${model.eyeLevel.map((value) => value.toFixed(3)).join(', ')}; ${model.bones.length} bones`);
  writeModel(join(target, `${name}.glb`), model, person);
}
await paintPictures({ people: PEOPLE, regions: REGIONS, size: PICTURE_SIZE, packFolder, target });
console.log(`Saved ${Object.keys(PEOPLE).length} people in ${target}`);
