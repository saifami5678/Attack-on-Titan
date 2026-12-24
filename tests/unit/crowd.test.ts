// @ts-expect-error The app itself runs in a browser, so the types of Node.js are not installed.
import { readFileSync } from 'node:fs';
import { Matrix4, Vector3 } from 'three';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  CLIP,
  CLIP_COUNT,
  CLIP_FRAMES,
  FALL_KNEES,
  FALL_LAST,
  FALL_LYING,
  REACH_LOWEST,
  ROWS_PER_CLIP,
  TITAN_CLIP,
  TITAN_CLIP_COUNT,
} from '../../src/people/Clips';
import {
  bakePoses,
  FLOATS_PER_ROW,
  REACH_HAND,
  TOOL_SLOT,
  type BakedPoses,
  type BodyKind,
  type FigureBody,
} from '../../src/people/CrowdPoses';
import { readFigures, type FigureFile, type FigureShape } from '../../src/people/Figures';
import { EYE_STEP, bodyBounds } from '../../src/rendering/TitanDrawing';
import { TITAN_EYE_COLOURS } from '../../src/titans/TitanSystem';

function loadFigures(kind: BodyKind = 'townsperson'): FigureShape[] {
  const [folder, file] = kind === 'titan' ? ['titans', 'titans'] : ['townspeople', 'townspeople'];
  const description = JSON.parse(readFileSync(`public/assets/models/${folder}/${file}.json`, 'utf8')) as FigureFile;
  const bytes = readFileSync(`public/assets/models/${folder}/${file}.bin`) as Uint8Array;
  const copy = new Uint8Array(bytes.length);
  copy.set(bytes);
  return readFigures(description, copy.buffer);
}

const bodyOf = (figure: FigureShape, kind: BodyKind = 'townsperson'): FigureBody => ({
  kind,
  bones: figure.bones.map(({ name, parent, at }) => ({ name, parent, at: at.toArray() })),
  eyes: figure.eyes.toArray(),
  tool: figure.tool,
  elderly: figure.elderly,
});

/** The matrix that a bone has in one row of a movement. */
function boneMatrix(poses: BakedPoses, row: number, bone: number): Matrix4 {
  const at = row * FLOATS_PER_ROW + bone * 12;
  const r = poses.rows.subarray(at, at + 12);
  return new Matrix4().set(r[0], r[1], r[2], r[3], r[4], r[5], r[6], r[7], r[8], r[9], r[10], r[11], 0, 0, 0, 1);
}

/** Where a resting point of a figure is in one row, following one bone only. */
const posed = (poses: BakedPoses, row: number, bone: number, point: Vector3): Vector3 =>
  point.clone().applyMatrix4(boneMatrix(poses, row, bone));

describe('townspeople', () => {
  let figures: FigureShape[];
  const baked = new Map<string, BakedPoses>();
  const bake = (name: string): { figure: FigureShape; poses: BakedPoses } => {
    const figure = figures.find((candidate) => candidate.name === name);
    if (!figure) throw new Error(`No figure called ${name}`);
    if (!baked.has(name)) baked.set(name, bakePoses(bodyOf(figure)));
    return { figure, poses: baked.get(name) as BakedPoses };
  };

  beforeAll(() => {
    figures = loadFigures();
  });

  it('come in nine figures with simpler shapes for distance', () => {
    expect(figures.map(({ name }) => name)).toHaveLength(9);
    for (const figure of figures) {
      const counts = figure.levels.map(({ count }) => count);
      expect(counts).toHaveLength(4);
      // Each level has fewer triangles than the one before.
      counts.slice(1).forEach((count, i) => expect(count).toBeLessThan(counts[i]));
      const points = figure.positions.length / 3;
      expect(figure.joints.length).toBe(points * 4);
      expect(Math.max(...figure.triangles)).toBeLessThan(points);
      // Every bone a point follows exists, including the tool's.
      expect(Math.max(...figure.joints)).toBeLessThanOrEqual(TOOL_SLOT);
    }
  });

  it('have movements that are finite and join up into loops', () => {
    const { poses } = bake('labourer');
    expect(poses.rows.every(Number.isFinite)).toBe(true);
    for (let clip = 0; clip < CLIP_COUNT; clip += 1) {
      const first = clip * ROWS_PER_CLIP;
      const last = first + CLIP_FRAMES;
      for (let i = 0; i < FLOATS_PER_ROW; i += 1) {
        expect(poses.rows[last * FLOATS_PER_ROW + i]).toBeCloseTo(poses.rows[first * FLOATS_PER_ROW + i], 5);
      }
    }
  });

  it('walk with a natural stride, the left foot down at the start, and run with longer strides', () => {
    const { figure, poses } = bake('labourer');
    // About 1.3 to 1.5 m per two steps at 1.3 m/s for a man of 1.78 m.
    expect(poses.stride).toBeGreaterThan(1.2);
    expect(poses.stride).toBeLessThan(1.7);
    // Running at 3.4 m/s takes about 2 to 3 m per two steps.
    expect(poses.runStride).toBeGreaterThan(1.9);
    expect(poses.runStride).toBeLessThan(3.2);
    const foot = (side: string, row: number): Vector3 => {
      const bone = figure.bones.findIndex(({ name }) => name === `${side}_foot`);
      return posed(poses, row, bone, figure.bones[bone].at);
    };
    const ankle = figure.bones.find(({ name }) => name === 'left_foot')?.at.y ?? 0;
    const start = CLIP.walk * ROWS_PER_CLIP;
    // The left heel touches down ahead of the body; the right foot pushes off behind it.
    expect(foot('left', start).z).toBeGreaterThan(0.15);
    expect(foot('right', start).z).toBeLessThan(-0.1);
    expect(foot('left', start).y).toBeLessThan(ankle + 0.06);
    // Half a round later the feet have changed places.
    expect(foot('right', start + CLIP_FRAMES / 2).z).toBeGreaterThan(0.15);
  });

  it('hold their tools in their hands', () => {
    const tip = new Vector3(0, 1.31, 0);
    const butt = new Vector3(0, -1.15, 0);
    {
      const { figure, poses } = bake('guard');
      const hand = figure.bones.findIndex(({ name }) => name === 'right_hand');
      for (const clip of [CLIP.walk, CLIP.stand, CLIP.talk]) {
        for (let frame = 0; frame < CLIP_FRAMES; frame += 8) {
          const row = clip * ROWS_PER_CLIP + frame;
          const top = posed(poses, row, TOOL_SLOT, tip);
          const bottom = posed(poses, row, TOOL_SLOT, butt);
          // An upright spear, taller than the guard, that never goes into the ground.
          expect(top.y - bottom.y).toBeGreaterThan(2.3);
          expect(bottom.y).toBeGreaterThan(0.02);
          expect(top.y).toBeGreaterThan(figure.height);
          const grip = posed(poses, row, hand, figure.bones[hand].at);
          const middle = posed(poses, row, TOOL_SLOT, new Vector3(0, -0.22, 0));
          expect(grip.distanceTo(middle)).toBeLessThan(0.15);
        }
      }
    }
    {
      const { figure, poses } = bake('farmer');
      const blade = new Vector3(0, 0.71, 0.1);
      const strikes = Array.from({ length: CLIP_FRAMES }, (_, frame) => posed(poses, CLIP.hoe * ROWS_PER_CLIP + frame, TOOL_SLOT, blade).y);
      // The blade goes up above the head and comes down to the soil.
      expect(Math.max(...strikes)).toBeGreaterThan(figure.height * 0.75);
      expect(Math.min(...strikes)).toBeLessThan(0.45);
    }
  });
});

describe('Titans', () => {
  let figures: FigureShape[];
  const baked = new Map<string, BakedPoses>();
  const bake = (figure: FigureShape): BakedPoses => {
    if (!baked.has(figure.name)) baked.set(figure.name, bakePoses(bodyOf(figure, 'titan')));
    return baked.get(figure.name) as BakedPoses;
  };

  beforeAll(() => {
    figures = loadFigures('titan');
  });

  it('come in eight figures without clothes or tools, with eyes, eyebrows and mostly hair', () => {
    expect(figures.map(({ name }) => name)).toEqual([
      'lanky',
      'heavy',
      'broad',
      'aged',
      'slight',
      'longarmed',
      'bigheaded',
      'stooped',
    ]);
    const file = JSON.parse(readFileSync('public/assets/models/titans/titans.json', 'utf8')) as { eyes: string[]; eyeStep: number };
    expect(file.eyes).toHaveLength(TITAN_EYE_COLOURS);
    expect(file.eyeStep).toBeCloseTo(EYE_STEP, 6);
    for (const figure of figures) {
      expect(figure.tool).toBeNull();
      const counts = figure.levels.map(({ count }) => count);
      expect(counts).toHaveLength(4);
      counts.slice(1).forEach((count, i) => expect(count).toBeLessThan(counts[i]));
      // Skin (0), hair (3) unless bald, eyes (4) and eyebrows (5).
      const points = figure.details.length / 4;
      const surfaces = new Set(Array.from({ length: points }, (_, i) => figure.details[i * 4 + 2]));
      expect([...surfaces].sort()).toEqual(figure.bald ? [0, 4, 5] : [0, 3, 4, 5]);
      // The eyes point at the first eye colour in the shared picture.
      for (let i = 0; i < points; i += 1) {
        if (figure.details[i * 4 + 2] !== 4) continue;
        const u = figure.details[i * 4] / 65535;
        const v = figure.details[i * 4 + 1] / 65535;
        expect(u).toBeGreaterThanOrEqual(0);
        expect(u).toBeLessThanOrEqual(EYE_STEP + 1e-4);
        expect(v).toBeGreaterThanOrEqual(0.5 - 1e-4);
        expect(v).toBeLessThanOrEqual(0.5 + EYE_STEP + 1e-4);
      }
      // Some skin is redder, some has veins, and the lips are marked above one half.
      const skin = Array.from({ length: points }, (_, i) => i).filter((i) => figure.details[i * 4 + 2] === 0);
      const red = skin.map((i) => figure.details[i * 4] / 65535);
      expect(red.filter((value) => value > 0.5).length).toBeGreaterThan(20);
      expect(red.filter((value) => value > 0.1 && value <= 0.5).length).toBeGreaterThan(100);
      expect(skin.filter((i) => figure.details[i * 4 + 1] / 65535 > 0.5).length).toBeGreaterThan(100);
      expect(figure.height).toBeGreaterThan(1.5);
      expect(figure.height).toBeLessThan(2.1);
    }
    // Old figures for grey hair.
    expect(figures.some(({ elderly }) => elderly)).toBe(true);
  });

  it('walk in loops, and reach down to the ground in front with the right hand while the feet stay put', () => {
    for (const figure of figures) {
      const poses = bake(figure);
      expect(poses.rows.every(Number.isFinite)).toBe(true);
      expect(poses.rows.length).toBe(TITAN_CLIP_COUNT * ROWS_PER_CLIP * FLOATS_PER_ROW);
      expect(poses.stride).toBeGreaterThan(1);
      expect(poses.stride).toBeLessThan(1.8);
      expect(poses.runStride).toBe(0);
      for (let clip = 0; clip < TITAN_CLIP_COUNT; clip += 1) {
        const first = clip * ROWS_PER_CLIP;
        const last = first + CLIP_FRAMES;
        for (let i = 0; i < FLOATS_PER_ROW; i += 12) {
          expect(poses.rows[last * FLOATS_PER_ROW + i]).toBeCloseTo(poses.rows[first * FLOATS_PER_ROW + i], 5);
        }
      }
      const bone = (name: string): number => figure.bones.findIndex((candidate) => candidate.name === name);
      const at = (name: string, frame: number): Vector3 =>
        posed(poses, TITAN_CLIP.reach * ROWS_PER_CLIP + frame, bone(name), figure.bones[bone(name)].at);
      const lowest = Math.round(REACH_LOWEST * CLIP_FRAMES);
      const size = figure.eyes.y / 1.63;
      const hand = at('right_hand', lowest);
      // The hand comes down in front, near where the Titan code expects it.
      expect(hand.y).toBeLessThan(at('right_hand', 0).y - 0.25 * size);
      expect(hand.z).toBeGreaterThan(0.3 * size);
      expect(hand.distanceTo(new Vector3(REACH_HAND.x, REACH_HAND.y, REACH_HAND.z).multiplyScalar(size))).toBeLessThan(0.3 * size);
      const ankle = figure.bones[bone('left_foot')].at.y;
      for (const side of ['left', 'right']) expect(at(`${side}_foot`, lowest).y).toBeLessThan(ankle + 0.05);
    }
  });
  it('fall to their knees, then forwards on their faces, and stay within what is drawn', () => {
    for (const figure of figures) {
      const poses = bake(figure);
      const size = figure.eyes.y / 1.63;
      const height = figure.height;
      const bone = (name: string): number => figure.bones.findIndex((candidate) => candidate.name === name);
      const at = (name: string, frame: number): Vector3 =>
        posed(poses, TITAN_CLIP.fall * ROWS_PER_CLIP + frame, bone(name), figure.bones[bone(name)].at);
      const knees = Math.round(FALL_KNEES * CLIP_FRAMES);
      const lying = Math.round(FALL_LYING * CLIP_FRAMES);
      const last = Math.floor(FALL_LAST * CLIP_FRAMES);
      const standingHead = at('head', 0).y;
      const report = (frame: number): string =>
        ['pelvis', 'head', 'left_shin', 'left_foot', 'right_hand']
          .map((name) => `${name} ${at(name, frame).toArray().map((v) => (v / size).toFixed(2)).join(',')}`)
          .join('  ');
      console.info(`${figure.name} kneeling: ${report(knees)}`);
      console.info(`${figure.name} lying: ${report(lying)}`);
      // On its knees: the knees on the ground, the body still upright.
      for (const side of ['left', 'right']) expect(at(`${side}_shin`, knees).y).toBeLessThan(0.16 * size);
      expect(at('head', knees).y).toBeGreaterThan(0.6 * standingHead);
      // Lying on its face, the head well ahead of the feet, nothing under the ground.
      for (const frame of [lying, last]) {
        expect(at('head', frame).y).toBeLessThan(0.4 * size);
        expect(at('pelvis', frame).y).toBeLessThan(0.3 * size);
        expect(at('head', frame).z - at('left_foot', frame).z).toBeGreaterThan(0.75 * height);
        let lowest = { name: '', y: Infinity };
        figure.bones.forEach(({ name, at: rest }, i) => {
          const y = posed(poses, TITAN_CLIP.fall * ROWS_PER_CLIP + frame, i, rest).y / size;
          if (y < lowest.y) lowest = { name, y };
        });
        console.info(`${figure.name} frame ${frame}: lowest joint ${lowest.name} at ${lowest.y.toFixed(3)}`);
        expect(lowest.y).toBeGreaterThan(0);
      }
      // Every joint stays inside the sphere that decides whether the Titan is drawn.
      let furthest = -Infinity;
      let where = '';
      for (let frame = 0; frame <= last; frame += 1) {
        const { up, ahead, reach } = bodyBounds(frame / CLIP_FRAMES);
        const middle = new Vector3(0, up * height, ahead * height);
        for (let i = 0; i < figure.bones.length; i += 1) {
          const joint = posed(poses, TITAN_CLIP.fall * ROWS_PER_CLIP + frame, i, figure.bones[i].at);
          const beyond = joint.distanceTo(middle) / height - reach;
          if (beyond > furthest) {
            furthest = beyond;
            where = `${figure.bones[i].name} in frame ${frame} at ${joint.toArray().map((v) => v.toFixed(2)).join(',')}`;
          }
        }
      }
      console.info(`${figure.name}: the joint nearest the edge of the drawn sphere is ${(-furthest).toFixed(3)} heights inside: ${where}`);
      expect(furthest).toBeLessThan(-0.06);
    }
  });
});
