// @ts-expect-error The app itself runs in a browser, so the types of Node.js are not installed.
import { readFileSync } from 'node:fs';
import { Matrix4, Vector3 } from 'three';
import { beforeAll, describe, expect, it } from 'vitest';
import { CLIP, CLIP_COUNT, CLIP_FRAMES, ROWS_PER_CLIP } from '../../src/people/Clips';
import { bakePoses, FLOATS_PER_ROW, TOOL_SLOT, type BakedPoses, type FigureBody } from '../../src/people/CrowdPoses';
import { readFigures, type FigureFile, type FigureShape } from '../../src/people/Figures';

const FOLDER = 'public/assets/models/townspeople/';

function loadFigures(): FigureShape[] {
  const description = JSON.parse(readFileSync(`${FOLDER}townspeople.json`, 'utf8')) as FigureFile;
  const bytes = readFileSync(`${FOLDER}townspeople.bin`) as Uint8Array;
  const copy = new Uint8Array(bytes.length);
  copy.set(bytes);
  return readFigures(description, copy.buffer);
}

const bodyOf = (figure: FigureShape): FigureBody => ({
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

  it('walk with a natural stride, the left foot down at the start', () => {
    const { figure, poses } = bake('labourer');
    // About 1.3 to 1.5 m per two steps at 1.3 m/s for a man of 1.78 m.
    expect(poses.stride).toBeGreaterThan(1.2);
    expect(poses.stride).toBeLessThan(1.7);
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
