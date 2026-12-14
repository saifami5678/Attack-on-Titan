// @ts-expect-error The app itself runs in a browser, so the types of Node.js are not installed.
import { readFileSync } from 'node:fs';
import { Vector3 } from 'three';
import { beforeAll, describe, expect, it } from 'vitest';
import { CHARACTERS, type Character } from '../../src/people/Characters';
import type { GroundProbe } from '../../src/people/Footwork';
import { HumanMotion, type Medium, type MotionInput } from '../../src/people/HumanMotion';
import { HumanSkeleton, type RestBone } from '../../src/people/HumanSkeleton';

const STEP = 1 / 60;

interface ModelFile {
  scenes: { extras: { eyeLevel: [number, number, number]; height: number } }[];
  nodes: { name?: string; mesh?: number; translation?: [number, number, number]; children?: number[] }[];
  meshes: { name: string; primitives: { indices: number }[] }[];
  accessors: { count: number }[];
  skins: { joints: number[] }[];
}

/** Reads the description inside a model file, without the drawing data that follows it. */
function readModel(character: Character): ModelFile {
  const file = readFileSync(new URL(`../../public/assets/models/${character}.glb`, import.meta.url));
  expect(file.toString('latin1', 0, 4)).toBe('glTF');
  return JSON.parse(file.toString('utf8', 20, 20 + file.readUInt32LE(12))) as ModelFile;
}

function readSkeleton(model: ModelFile): HumanSkeleton {
  const bones: RestBone[] = [];
  const visit = (node: number, parent: number, from: Vector3): void => {
    const { name = '', translation = [0, 0, 0], children = [] } = model.nodes[node];
    const at = from.clone().add(new Vector3(...translation));
    bones.push({ name, parent, at });
    const own = bones.length - 1;
    for (const child of children) visit(child, own, at);
  };
  const { joints } = model.skins[0];
  const children = new Set(joints.flatMap((joint) => model.nodes[joint].children ?? []));
  const root = joints.find((joint) => !children.has(joint));
  if (root === undefined) throw new Error('The model has no first bone');
  visit(root, -1, new Vector3());
  return new HumanSkeleton(bones, new Vector3(...model.scenes[0].extras.eyeLevel));
}

const skeletons = new Map<Character, HumanSkeleton>();
beforeAll(() => {
  for (const character of CHARACTERS) skeletons.set(character, readSkeleton(readModel(character)));
});

/** A gently rising, uneven hillside. */
const hillside: GroundProbe = (x, z) => ({
  height: 20 + z * -0.08 + Math.sin(x * 0.7) * 0.05,
  normal: new Vector3(0, 1, 0.08).normalize(),
});

/** Lets somebody move north for a while and reports every frame. */
function move(
  character: Character,
  speed: number,
  seconds: number,
  watch: (motion: HumanMotion, input: MotionInput, seconds: number) => void,
  medium: Medium = 'ground',
): HumanMotion {
  const skeleton = skeletons.get(character);
  if (!skeleton) throw new Error(`No skeleton for ${character}`);
  const motion = new HumanMotion(skeleton);
  const input: MotionInput = {
    position: new Vector3(0, 20, 0),
    velocity: new Vector3(),
    medium,
    facing: 0,
    lookYaw: 0,
    lookPitch: 0,
    waterDepth: medium === 'water' ? 1.5 : 0,
  };
  motion.reset(input, hillside);
  for (let t = 0; t < seconds; t += STEP) {
    input.velocity.z += (-speed - input.velocity.z) * (1 - Math.exp(-8 * STEP));
    input.position.addScaledVector(input.velocity, STEP);
    if (medium === 'ground') input.position.y = hillside(0, input.position.z, 20)?.height ?? 20;
    motion.update(STEP, input, hillside);
    if (t > 2) watch(motion, input, t);
  }
  return motion;
}

describe('the model files', () => {
  it('hold people of natural size with a full set of bones', () => {
    const heights: Readonly<Record<Character, [number, number]>> = { woman: [1.6, 1.75], man: [1.72, 1.87] };
    for (const character of CHARACTERS) {
      const model = readModel(character);
      const { height, eyeLevel } = model.scenes[0].extras;
      expect(height).toBeGreaterThan(heights[character][0]);
      expect(height).toBeLessThan(heights[character][1]);
      // Eyes lie about 11 cm below the crown.
      expect(height - eyeLevel[1]).toBeGreaterThan(0.08);
      expect(height - eyeLevel[1]).toBeLessThan(0.17);
      expect(model.meshes.map(({ name }) => name).sort()).toEqual(['drawn_body', 'drawn_head']);
      expect(model.skins[0].joints.length).toBeGreaterThan(50);
      const corners = model.meshes.flatMap(({ primitives }) => primitives.map(({ indices }) => model.accessors[indices].count));
      expect(corners.reduce((sum, count) => sum + count, 0) / 3).toBeLessThan(35_000);
      // Legs make up a little less than half of a person.
      const skeleton = readSkeleton(model);
      const share = (skeleton.legLength + skeleton.legs[0].ankleHeight) / height;
      expect(share).toBeGreaterThan(0.48);
      expect(share).toBeLessThan(0.56);
    }
  });
});

describe('walking and running', () => {
  it('never lets a standing foot slide', () => {
    for (const character of CHARACTERS) {
      for (const speed of [0.8, 1.5, 3, 5.1]) {
        const before = [0, 1].map(() => ({ planted: false, spot: new Vector3() }));
        let worst = 0;
        move(character, speed, 6, (motion) => {
          motion.footwork.feet.forEach((foot, side) => {
            if (foot.planted && before[side].planted) worst = Math.max(worst, foot.spot.distanceTo(before[side].spot));
            before[side].planted = foot.planted;
            before[side].spot.copy(foot.spot);
          });
        });
        expect(worst, `${character} at ${speed} m/s`).toBeLessThan(1e-9);
      }
    }
  });

  it('puts the drawn foot where the planted foot is', () => {
    for (const character of CHARACTERS) {
      for (const speed of [1.5, 5.1]) {
        let worst = 0;
        move(character, speed, 5, (motion, input) => {
          motion.footwork.feet.forEach((foot, side) => {
            // While the whole sole is on the ground. Later the heel rises and the ankle with it.
            if (!foot.planted || Math.abs(foot.pitch) > 0.02) return;
            const bone = motion.skeleton.number(side === 0 ? 'left_foot' : 'right_foot');
            const drawn = motion.toWorld(motion.skeleton.places[bone], input.position, new Vector3());
            worst = Math.max(worst, drawn.distanceTo(foot.ankle));
          });
        });
        expect(worst, `${character} at ${speed} m/s`).toBeLessThan(0.03);
      }
    }
  });

  it('takes as many steps per minute as people do', () => {
    const steps = (speed: number): number => {
      let count = 0;
      const down = [true, true];
      move('man', speed, 12, (motion) => {
        motion.footwork.feet.forEach((foot, side) => {
          if (foot.planted && !down[side]) count += 1;
          down[side] = foot.planted;
        });
      });
      return count * 6;
    };
    expect(steps(1.5)).toBeGreaterThan(105);
    expect(steps(1.5)).toBeLessThan(135);
    expect(steps(5.1)).toBeGreaterThan(150);
    expect(steps(5.1)).toBeLessThan(190);
  });

  it('always keeps a foot on the ground while walking, but flies between steps while running', () => {
    const airborne = (speed: number): number => {
      let frames = 0;
      let total = 0;
      move('woman', speed, 6, (motion) => {
        total += 1;
        if (motion.footwork.feet.every((foot) => !foot.planted)) frames += 1;
      });
      return frames / total;
    };
    expect(airborne(1.5)).toBe(0);
    expect(airborne(5.1)).toBeGreaterThan(0.15);
    expect(airborne(5.1)).toBeLessThan(0.6);
  });

  it('keeps the eyes at a natural height and the head up', () => {
    for (const [speed, medium] of [[0, 'ground'], [1.5, 'ground'], [5.1, 'ground'], [2, 'air'], [1, 'water'], [0, 'water']] as const) {
      move('woman', speed, 5, (motion) => {
        const eyes = motion.eyes(new Vector3());
        expect(Number.isFinite(eyes.x + eyes.y + eyes.z)).toBe(true);
        expect(eyes.y, `${medium} at ${speed}`).toBeGreaterThan(1.3);
        expect(eyes.y, `${medium} at ${speed}`).toBeLessThan(1.75);
      }, medium);
    }
  });

  it('turns the body towards the way it goes', () => {
    const motion = move('woman', 0, 3, () => {});
    const input: MotionInput = {
      position: new Vector3(0, 20, 0),
      velocity: new Vector3(1.5, 0, 0),
      medium: 'ground',
      facing: -Math.PI / 2,
      lookYaw: -Math.PI / 2,
      lookPitch: 0,
      waterDepth: 0,
    };
    for (let i = 0; i < 90; i += 1) {
      input.position.addScaledVector(input.velocity, STEP);
      motion.update(STEP, input, hillside);
    }
    expect(motion.yaw).toBeCloseTo(-Math.PI / 2, 1);
  });
});
