/**
 * The parts that all people of this world have in common: shaping a body from the open
 * MakeHuman data (CC0), dressing it and attaching it to a simplified skeleton. Used by
 * build-human.mjs (the player) and build-townspeople.mjs (everybody else).
 */
import { basename, join } from 'node:path';
import { MeshoptSimplifier } from 'three/examples/jsm/libs/meshopt_simplifier.module.js';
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

/** What a surface is made of, for the shader. */
export const MATERIAL = { skin: 0, cloth: 1, leather: 2, hair: 3, eye: 4, lash: 5, wood: 6, iron: 7 };

/**
 * The bones that move, named after the MakeHuman bone where each one starts, with the
 * bone they hang on. All other bones are merged into the nearest one listed here.
 */
export const BONES = [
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

/** Reads the base body, its skeleton and which bone moves which point. */
export function openHumanData(folder) {
  const base = readObj(join(folder, '3dobjs/base.obj'));
  return {
    folder,
    base,
    skeleton: readSkeleton(join(folder, 'rigs/default.mhskel')),
    bodyWeights: readWeights(join(folder, 'rigs/default_weights.mhw'), base.points.length / 3),
  };
}

const boneNumber = new Map(BONES.map(([, source], i) => [source, i]));
export const numberOf = new Map(BONES.map(([name], i) => [name, i]));
/** The moving bone that takes over the work of any MakeHuman bone. */
function movingBone(skeleton, name) {
  for (let at = name; at; at = skeleton.bones[at].parent) {
    const number = boneNumber.get(at);
    if (number !== undefined) return number;
    const [stem, letter] = at.split('.');
    if (MERGED[stem]) return numberOf.get(`${letter === 'L' ? 'left' : 'right'}_${MERGED[stem]}`);
  }
  return 0;
}

/** The four strongest bones of a point, adding up to 1. */
export function strongest(skeleton, weights) {
  const merged = new Map();
  for (const [name, strength] of weights) {
    const bone = movingBone(skeleton, name);
    merged.set(bone, (merged.get(bone) ?? 0) + strength);
  }
  const top = [...merged].sort((a, b) => b[1] - a[1]).slice(0, 4);
  if (top.length === 0) top.push([0, 1]);
  const total = top.reduce((sum, [, strength]) => sum + strength, 0);
  return Array.from({ length: 4 }, (_, i) => (top[i] ? [top[i][0], top[i][1] / total] : [0, 0]));
}

/**
 * @param person sex, height in metres and muscle (0 to 1), and if wanted: origin, age (0 is
 *   25 years, 1 is 90 years) and weight (-1 thin to 1 heavy)
 */
export function shapeBody(data, { sex, height, muscle, origin = 'caucasian', age = 0, weight = 0 }) {
  const body = data.base.points.slice();
  const folder = join(data.folder, 'targets/macrodetails');
  const extra = Math.abs(weight);
  for (const [years, share] of [['young', 1 - age], ['old', age]]) {
    applyTarget(body, join(folder, `${origin}-${sex}-${years}.target`), share);
    // Strong bodies are only known for young people.
    const strong = years === 'young' ? muscle : 0;
    const shape = (name, part) => applyTarget(body, join(folder, `universal-${sex}-${years}-${name}.target`), share * part);
    shape('averagemuscle-averageweight', (1 - strong) * (1 - extra));
    if (strong > 0) shape('maxmuscle-averageweight', strong * (1 - extra));
    if (extra > 0) shape(`averagemuscle-${weight > 0 ? 'max' : 'min'}weight`, extra);
  }
  applyTarget(body, join(folder, `proportions/${sex}-young-averagemuscle-averageweight-idealproportions.target`), 0.5 * (1 - age));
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
  const path = join(folder, `height/${sex}-${age > 0.5 ? 'old' : 'young'}-averagemuscle-averageweight-${change}height.target`);
  const extreme = body.slice();
  applyTarget(extreme, path, 1);
  applyTarget(body, path, (height - before) / (size(extreme) - before));
  return body;
}

/** Fits a piece of clothing, hair or an eye to a body. */
export function fitPiece(data, body, packFolder, path) {
  const clothing = readClothing(join(packFolder, `${path}.mhclo`));
  // The file with the shape stands beside this one, but may have another name.
  const mesh = readObj(join(packFolder, path, '..', clothing.shape ?? `${basename(path)}.obj`));
  const points = fitClothing(clothing, body);
  return {
    key: path,
    points,
    places: mesh.places,
    faces: mesh.faces,
    normals: smoothNormals(points, mesh.faces),
    weights: borrowWeights(clothing, data.bodyWeights).map((weights) => strongest(data.skeleton, weights)),
    hidden: clothing.hidden,
  };
}

/** The bare body, and which part of the combined picture each of its faces uses. */
export function skinPiece(data, body) {
  const { base } = data;
  const faces = base.faces.filter((face) => face.group === 'body');
  const placeOf = (face) => {
    const { t } = face.corners[0];
    return [base.places[t * 2], base.places[t * 2 + 1]];
  };
  return {
    key: 'body',
    points: body,
    places: base.places,
    normals: smoothNormals(body, faces),
    weights: data.bodyWeights.map((weights) => strongest(data.skeleton, weights)),
    faces: faces.filter((face) => {
      const [u, v] = placeOf(face);
      // The lining of the closed mouth is never seen.
      return !((u < 0.16 && v > 0.35 && v < 0.47) || (u > 0.75 && v > 0.855));
    }),
    regionOf: (face) => {
      const [u, v] = placeOf(face);
      if (u > 0.636 && v > 0.175 && v < 0.855) return 'face';
      return u > 0.345 && u < 0.765 && v > 0.785 ? 'hands' : 'skin';
    },
  };
}

/** Collects corners and triangles, sharing corners that are the same in every way. */
export class ModelPart {
  positions = [];
  normals = [];
  places = [];
  bones = [];
  shares = [];
  materials = [];
  triangles = [];
  known = new Map();

  /**
   * @param regions where each picture goes in the combined one
   * @param pictureSize width of the combined picture
   */
  constructor(regions, pictureSize) {
    this.regions = regions;
    this.pictureSize = pictureSize;
  }

  add(source, faces, regionOf, material) {
    const { key, points, normals, places, weights } = source;
    for (const face of faces) {
      const region = regionOf(face);
      const { to, from } = this.regions[region];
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
          this.places.push((to[k] + share * to[k + 2]) / this.pictureSize);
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

/**
 * Moves the finished parts so that the person stands on the soles of the shoes, in metres.
 * Returns where the joints and the eyes are.
 */
export function standUp(data, body, shoes, parts) {
  let sole = Infinity;
  for (let i = 1; i < shoes.points.length; i += 3) sole = Math.min(sole, shoes.points[i]);
  const place = (x, y, z) => [x * METRES, (y - sole) * METRES, z * METRES];
  for (const part of parts) {
    for (let i = 0; i < part.positions.length; i += 3) {
      const [x, y, z] = place(part.positions[i], part.positions[i + 1], part.positions[i + 2]);
      part.positions[i] = x;
      part.positions[i + 1] = y;
      part.positions[i + 2] = z;
    }
  }
  const { skeleton } = data;
  const joint = (name) => place(...jointPosition(skeleton, body, name));
  const bones = BONES.map(([name, source, parent]) => ({
    name,
    parent: parent === null ? -1 : numberOf.get(parent),
    at: joint(skeleton.bones[source].head),
  }));
  const eye = ['eye.L', 'eye.R'].map((name) => joint(skeleton.bones[name].head));
  return { bones, eyeLevel: eye[0].map((value, k) => (value + eye[1][k]) / 2) };
}

/**
 * Finds fewer triangles between the same points, for people seen from further away or only
 * as a shadow. Each level says which share of the triangles it keeps and how far it may stray
 * from the original shape. All levels follow one another in a single list; the model says where each begins.
 */
export async function addSimplerLevels(part, levels) {
  await MeshoptSimplifier.ready;
  const positions = Float32Array.from(part.positions);
  const count = positions.length / 3;
  // Points that differ in these are kept apart: which way they face, and their place in the picture.
  const traits = new Float32Array(count * 5);
  for (let i = 0; i < count; i += 1) {
    traits.set(part.normals.slice(i * 3, i * 3 + 3), i * 5);
    traits.set(part.places.slice(i * 2, i * 2 + 2), i * 5 + 3);
  }
  const full = Uint32Array.from(part.triangles);
  const lists = [full];
  for (const { keep, error } of levels) {
    const wanted = Math.floor((full.length * keep) / 3) * 3;
    const [simpler] = MeshoptSimplifier.simplifyWithAttributes(
      full, positions, 3, traits, 5, [0.5, 0.5, 0.5, 1, 1], null, wanted, error, ['Permissive', 'Prune'],
    );
    lists.push(simpler);
  }
  part.levels = [];
  part.triangles = [];
  for (const list of lists) {
    part.levels.push({ start: part.triangles.length, count: list.length });
    for (const index of list) part.triangles.push(index);
  }
}
