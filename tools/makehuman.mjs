/**
 * Reads the open MakeHuman data (CC0): the base body, body-shape targets, the skeleton
 * and clothes that are attached to the body. Used by build-human.mjs.
 */
import { readFileSync } from 'node:fs';

/** Body measurements in MakeHuman's files are in decimetres. */
export const METRES = 0.1;

/**
 * A mesh file. Faces list corners as { v, t }: the numbers of a point and of a place in
 * the picture. The picture's origin is moved to its top left, as glTF expects.
 */
export function readObj(path) {
  const points = [];
  const places = [];
  const faces = [];
  let group = '';
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const [kind, ...rest] = line.trim().split(/\s+/);
    if (kind === 'v') points.push(...rest.slice(0, 3).map(Number));
    else if (kind === 'vt') places.push(Number(rest[0]), 1 - Number(rest[1]));
    else if (kind === 'g') group = rest.join(' ');
    else if (kind === 'f') {
      const corners = rest.map((text) => {
        const [v, t] = text.split('/').map((value) => Number(value) - 1);
        return { v, t };
      });
      faces.push({ group, corners });
    }
  }
  return { points: Float64Array.from(points), places: Float64Array.from(places), faces };
}

/** Adds a share of a body-shape target to the points. */
export function applyTarget(points, path, share) {
  if (share === 0) return;
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (line.startsWith('#') || line.trim() === '') continue;
    const [index, x, y, z] = line.trim().split(/\s+/).map(Number);
    points[index * 3] += x * share;
    points[index * 3 + 1] += y * share;
    points[index * 3 + 2] += z * share;
  }
}

/**
 * A piece of clothing, hair or an eye. Every point hangs on a triangle of the body, so it
 * follows any body shape and can borrow that triangle's bones.
 */
export function readClothing(path) {
  const scales = [];
  const bindings = [];
  const hidden = new Set();
  let section = '';
  let depth = 50;
  let shape = null;
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const text = line.trim();
    if (text === '' || text.startsWith('#')) continue;
    const words = text.split(/\s+/);
    if (/^[xyz]_scale$/.test(words[0])) {
      scales['xyz'.indexOf(words[0][0])] = words.slice(1).map(Number);
    } else if (words[0] === 'z_depth') {
      depth = Number(words[1]);
    } else if (words[0] === 'obj_file') {
      shape = words[1];
    } else if (words[0] === 'verts') {
      section = 'verts';
    } else if (words[0] === 'delete_verts') {
      section = 'hidden';
    } else if (/^[a-z]/i.test(words[0])) {
      // Other settings, such as the name of the material, may stand anywhere.
      continue;
    } else if (section === 'verts') {
      const numbers = words.map(Number);
      bindings.push(
        numbers.length === 1
          ? { corners: [numbers[0], numbers[0], numbers[0]], shares: [1, 0, 0], offset: [0, 0, 0] }
          : { corners: numbers.slice(0, 3), shares: numbers.slice(3, 6), offset: numbers.slice(6, 9) },
      );
    } else if (section === 'hidden') {
      for (const [, from, to] of text.matchAll(/(\d+)(?:\s*-\s*(\d+))?/g)) {
        for (let i = Number(from); i <= Number(to ?? from); i += 1) hidden.add(i);
      }
    }
  }
  return { scales, bindings, hidden, depth, shape };
}

/** Where the points of a piece of clothing end up on this particular body. */
export function fitClothing(clothing, body) {
  const scale = [0, 1, 2].map((axis) => {
    const entry = clothing.scales[axis];
    if (!entry) return 1;
    const [a, b, reference] = entry;
    return Math.abs(body[a * 3 + axis] - body[b * 3 + axis]) / reference;
  });
  const points = new Float64Array(clothing.bindings.length * 3);
  clothing.bindings.forEach(({ corners, shares, offset }, i) => {
    for (let axis = 0; axis < 3; axis += 1) {
      let value = offset[axis] * scale[axis];
      for (let c = 0; c < 3; c += 1) value += body[corners[c] * 3 + axis] * shares[c];
      points[i * 3 + axis] = value;
    }
  });
  return points;
}

/** Bone influences per point, as a list of Maps from bone name to strength. */
export function readWeights(path, count) {
  const { weights } = JSON.parse(readFileSync(path, 'utf8'));
  const result = Array.from({ length: count }, () => new Map());
  for (const [bone, entries] of Object.entries(weights)) {
    for (const [index, strength] of entries) if (strength > 0) result[index]?.set(bone, strength);
  }
  return result;
}

/** Clothing moves with the body beneath it. */
export function borrowWeights(clothing, bodyWeights) {
  return clothing.bindings.map(({ corners, shares }) => {
    const mixed = new Map();
    corners.forEach((corner, i) => {
      const share = Math.max(0, shares[i]);
      for (const [bone, strength] of bodyWeights[corner]) {
        mixed.set(bone, (mixed.get(bone) ?? 0) + strength * share);
      }
    });
    return mixed;
  });
}

export function readSkeleton(path) {
  const { bones, joints } = JSON.parse(readFileSync(path, 'utf8'));
  return { bones, joints };
}

/** A joint sits in the middle of the body points listed for it. */
export function jointPosition(skeleton, body, name) {
  const list = skeleton.joints[name];
  if (!list) throw new Error(`The skeleton has no joint called ${name}`);
  const at = [0, 0, 0];
  for (const index of list) for (let axis = 0; axis < 3; axis += 1) at[axis] += body[index * 3 + axis] / list.length;
  return at;
}

/** Smooth surface directions, one per point. */
export function smoothNormals(points, faces) {
  const normals = new Float64Array(points.length);
  const at = (v) => [points[v * 3], points[v * 3 + 1], points[v * 3 + 2]];
  for (const { corners } of faces) {
    for (let i = 2; i < corners.length; i += 1) {
      const [a, b, c] = [at(corners[0].v), at(corners[i - 1].v), at(corners[i].v)];
      const u = b.map((value, k) => value - a[k]);
      const w = c.map((value, k) => value - a[k]);
      const n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
      for (const { v } of [corners[0], corners[i - 1], corners[i]]) for (let k = 0; k < 3; k += 1) normals[v * 3 + k] += n[k];
    }
  }
  for (let i = 0; i < normals.length; i += 3) {
    const length = Math.hypot(normals[i], normals[i + 1], normals[i + 2]) || 1;
    for (let k = 0; k < 3; k += 1) normals[i + k] /= length;
  }
  return normals;
}
