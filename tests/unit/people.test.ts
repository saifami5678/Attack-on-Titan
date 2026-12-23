// @ts-expect-error The app itself runs in a browser, so the types of Node.js are not installed.
import { readFileSync } from 'node:fs';
import { Vector3 } from 'three';
import { beforeAll, describe, expect, it } from 'vitest';
import { CHARACTERS, type Character } from '../../src/people/Characters';
import type { GroundProbe } from '../../src/people/Footwork';
import { DEGREES } from '../../src/people/Gait';
import { HumanMotion, type Medium, type MotionInput } from '../../src/people/HumanMotion';
import { HumanSkeleton, type RestBone } from '../../src/people/HumanSkeleton';

const STEP = 1 / 60;

interface ModelFile {
  scenes: { extras: { eyeLevel: [number, number, number]; height: number } }[];
  nodes: { name?: string; mesh?: number; translation?: [number, number, number]; children?: number[] }[];
  meshes: { name: string; primitives: { indices: number; extras?: { levels?: { start: number; count: number }[] } }[] }[];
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

/** Steps like those of the great wall's staircases, going north (towards -z) from z = 0. */
const RISE = 0.185;
const TREAD = 0.251;
const treadAt = (z: number): number => 20 + Math.ceil(Math.max(0, -z) / TREAD - 1e-9) * RISE;
/** Feet find the steps; the body itself glides on a ramp through their inner corners. */
const staircase = {
  probe: ((_x, z) => ({ height: treadAt(z), normal: new Vector3(0, 1, 0) })) as GroundProbe,
  body: (z: number): number => 20 + (Math.max(0, -z) * RISE) / TREAD,
};
const slopeOf = (grade: number): typeof staircase => ({
  probe: (_x, z) => ({ height: 20 - z * grade, normal: new Vector3(0, 1, grade).normalize() }),
  body: (z) => 20 - z * grade,
});

/**
 * Lets somebody walk along z at a steady speed over some ground and reports every frame
 * after the first moments. Negative speeds go north.
 */
function walkOn(
  character: Character,
  ground: typeof staircase,
  speed: number,
  startZ: number,
  seconds: number,
  watch: (motion: HumanMotion, input: MotionInput) => void,
): HumanMotion {
  const skeleton = skeletons.get(character);
  if (!skeleton) throw new Error(`No skeleton for ${character}`);
  const motion = new HumanMotion(skeleton);
  const facing = speed < 0 ? 0 : Math.PI;
  const input: MotionInput = {
    position: new Vector3(0, ground.body(startZ), startZ),
    velocity: new Vector3(),
    medium: 'ground',
    facing,
    lookYaw: facing,
    lookPitch: 0,
    waterDepth: 0,
  };
  motion.reset(input, ground.probe);
  for (let t = 0; t < seconds; t += STEP) {
    input.velocity.z += (speed - input.velocity.z) * (1 - Math.exp(-8 * STEP));
    input.position.z += input.velocity.z * STEP;
    input.position.y = ground.body(input.position.z);
    motion.update(STEP, input, ground.probe);
    if (t > 1.5) watch(motion, input);
  }
  return motion;
}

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
      // Every triangle of the full shape; simpler shapes for distance and shadows follow it.
      const primitives = model.meshes.flatMap((mesh) => mesh.primitives);
      const full = primitives.map(({ extras }) => extras?.levels?.[0]?.count ?? 0);
      expect(full.every((count) => count > 0)).toBe(true);
      expect(full.reduce((sum, count) => sum + count, 0) / 3).toBeLessThan(35_000);
      for (const { indices, extras } of primitives) {
        const levels = extras?.levels ?? [];
        expect(levels.length).toBeGreaterThan(2);
        const last = levels[levels.length - 1];
        expect(last.start + last.count).toBe(model.accessors[indices].count);
      }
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

  it('bends the knees as people do: folded in the air, nearly straight under the weight', () => {
    const knee = (motion: HumanMotion, side: number): number => {
      const name = side === 0 ? 'left' : 'right';
      const [hip, bend, ankle] = ['thigh', 'shin', 'foot'].map((bone) => motion.skeleton.places[motion.skeleton.number(`${name}_${bone}`)]);
      const thigh = bend.clone().sub(hip).normalize();
      const shin = ankle.clone().sub(bend).normalize();
      return Math.acos(Math.min(1, thigh.dot(shin))) / DEGREES;
    };
    for (const character of CHARACTERS) {
      // Running: never a straight leg in the air, the heel high behind in mid-swing, and
      // still a bent knee just before the foot lands.
      let straightest = Infinity;
      let folded = 0;
      let landing = Infinity;
      move(character, 5.1, 6, (motion) => {
        motion.footwork.feet.forEach((foot, side) => {
          if (foot.planted) return;
          const angle = knee(motion, side);
          if (foot.progress > 0.05 && foot.progress < 0.97) straightest = Math.min(straightest, angle);
          if (foot.progress > 0.3 && foot.progress < 0.5) folded = Math.max(folded, angle);
          if (foot.progress > 0.88 && foot.progress < 0.97) landing = Math.min(landing, angle);
        });
      });
      expect(straightest, `${character}: the straightest running leg in the air`).toBeGreaterThan(15);
      expect(folded, `${character}: the running knee in mid-swing`).toBeGreaterThan(90);
      expect(landing, `${character}: the running knee before landing`).toBeGreaterThan(15);
      // Walking: the swinging knee bends to clear the ground; the standing one is almost
      // straight while the body passes over it.
      let swing = 0;
      let standing = Infinity;
      move(character, 1.5, 6, (motion) => {
        motion.footwork.feet.forEach((foot, side) => {
          if (!foot.planted) swing = Math.max(swing, knee(motion, side));
          else if (!motion.footwork.feet[1 - side].planted) standing = Math.min(standing, knee(motion, side));
        });
      });
      expect(swing, `${character}: the walking knee in the swing`).toBeGreaterThan(50);
      expect(standing, `${character}: the walking knee under the weight`).toBeLessThan(10);
    }
  });

  it("keeps a runner's feet apart, so that the legs never cross", () => {
    for (const character of CHARACTERS) {
      let closest = Infinity;
      walkOn(character, slopeOf(0), -5.1, 0, 6, (motion) => {
        motion.footwork.feet.forEach((foot, side) => {
          // Facing north, the body's left lies towards -x.
          if (foot.planted) closest = Math.min(closest, (side === 0 ? -1 : 1) * foot.spot.x);
        });
      });
      expect(closest, character).toBeGreaterThan(0.025);
    }
  });

  it('turns the palms towards the thighs while walking', () => {
    for (const character of CHARACTERS) {
      const sides = ['left', 'right'] as const;
      const facing: number[] = [];
      walkOn(character, slopeOf(0), -1.5, 0, 5, (motion) => {
        const { skeleton } = motion;
        sides.forEach((side, i) => {
          const hand = skeleton.rest(`${side}_hand`);
          const palm = skeleton.rest(`${side}_finger21`).clone().sub(hand)
            .cross(skeleton.rest(`${side}_finger51`).clone().sub(hand)).normalize();
          if (palm.dot(new Vector3(i === 0 ? -1 : 1, -1, 0)) < 0) palm.negate();
          palm.applyQuaternion(skeleton.turns[skeleton.number(`${side}_hand`)]);
          // Towards the middle of the body: -x for the left hand, +x for the right one.
          facing.push(palm.x * (i === 0 ? -1 : 1));
        });
      });
      const average = facing.reduce((sum, value) => sum + value, 0) / facing.length;
      expect(average, character).toBeGreaterThan(0.6);
      expect(Math.min(...facing), character).toBeGreaterThan(0.2);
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

describe('stairs and hills', () => {
  it('puts the part of each foot that carries the weight on one step, going up and down', () => {
    for (const character of CHARACTERS) {
      for (const [speed, startZ, label] of [[-0.8, 1, 'up'], [0.8, -14, 'down']] as const) {
        let worstHeight = 0;
        let onEdge = 0;
        let planted = 0;
        walkOn(character, staircase, speed, startZ, 12, (motion) => {
          for (const foot of motion.footwork.feet) {
            if (!foot.planted || foot.spot.z > -0.1) continue;
            planted += 1;
            worstHeight = Math.max(worstHeight, Math.abs(foot.spot.y - treadAt(foot.spot.z)));
            const forward = -Math.cos(foot.yaw);
            // Going up, the heel may hang over the edge, but the toes keep off the next step.
            const toes = motion.skeleton.legs[0].ballDistance + 0.05;
            const [back, front] = speed < 0 ? [0.015, toes + 0.01] : [0.08, 0.12];
            if (treadAt(foot.spot.z - forward * back) !== treadAt(foot.spot.z + forward * front)) onEdge += 1;
          }
        });
        expect(planted, `${character} ${label}`).toBeGreaterThan(100);
        expect(worstHeight, `${character} ${label}`).toBeLessThan(0.005);
        expect(onEdge / planted, `${character} ${label}`).toBeLessThan(0.03);
      }
    }
  });

  it('takes shorter steps uphill, and leans into the hill', () => {
    const measure = (grade: number): { stride: number; lean: number } => {
      let steps = 0;
      let lean = 0;
      let frames = 0;
      const down = [true, true];
      const travelled = { from: NaN, to: NaN };
      walkOn('man', slopeOf(grade), -1.2, 0, 8, (motion, input) => {
        if (Number.isNaN(travelled.from)) travelled.from = input.position.z;
        travelled.to = input.position.z;
        motion.footwork.feet.forEach((foot, side) => {
          if (foot.planted && !down[side]) steps += 1;
          down[side] = foot.planted;
        });
        lean += motion.eyes(new Vector3()).z;
        frames += 1;
      });
      return { stride: Math.abs(travelled.to - travelled.from) / steps, lean: lean / frames };
    };
    const flat = measure(0);
    const hill = measure(0.3);
    expect(flat.stride).toBeGreaterThan(0.6);
    expect(hill.stride).toBeLessThan(flat.stride * 0.8);
    expect(hill.lean).toBeGreaterThan(flat.lean + 0.04);
  });
});

describe('changes of pace, stairs and side steps', () => {
  /**
   * Moves somebody as the player's controller does: the velocity eases towards the wanted one,
   * firmly on the ground and faster when stopping. Reports every frame from `from` seconds on.
   * `step` is the time between pictures; `facesTravel` turns the body the way it moves, as the
   * game does in third person, instead of the way it wants to go.
   */
  const drive = (
    character: Character,
    ground: typeof staircase,
    startZ: number,
    seconds: number,
    want: (t: number) => [number, number],
    watch: (motion: HumanMotion, input: MotionInput, t: number) => void,
    from = 0,
    facing?: number,
    { step = STEP, facesTravel = false }: { step?: number; facesTravel?: boolean } = {},
  ): HumanMotion => {
    const skeleton = skeletons.get(character);
    if (!skeleton) throw new Error(`No skeleton for ${character}`);
    const motion = new HumanMotion(skeleton);
    const [wx0, wz0] = want(0);
    const input: MotionInput = {
      position: new Vector3(0, ground.body(startZ), startZ),
      velocity: new Vector3(),
      medium: 'ground',
      facing: facing ?? (Math.hypot(wx0, wz0) > 0.1 ? Math.atan2(-wx0, -wz0) : 0),
      lookYaw: 0,
      lookPitch: 0,
      waterDepth: 0,
    };
    motion.reset(input, ground.probe);
    for (let t = 0; t < seconds; t += step) {
      const [wx, wz] = want(t);
      const wanting = Math.hypot(wx, wz) > 0.01;
      const ease = 1 - Math.exp(-(wanting ? 8 : 10) * step);
      input.velocity.x += (wx - input.velocity.x) * ease;
      input.velocity.z += (wz - input.velocity.z) * ease;
      if (facesTravel) {
        if (Math.hypot(input.velocity.x, input.velocity.z) > 0.25) input.facing = Math.atan2(-input.velocity.x, -input.velocity.z);
      } else if (facing === undefined && wanting) input.facing = Math.atan2(-wx, -wz);
      input.lookYaw = input.facing;
      input.position.x += input.velocity.x * step;
      input.position.z += input.velocity.z * step;
      input.position.y = ground.body(input.position.z);
      motion.update(step, input, ground.probe);
      if (t >= from) watch(motion, input, t);
    }
    return motion;
  };
  const flat = slopeOf(0);
  const north = (speed: number): [number, number] => [0, -speed];
  const pelvisHeight = (motion: HumanMotion): number => motion.skeleton.places[motion.skeleton.number('pelvis')].y;

  /** The tips of the toes and the back of the heel of each foot, in the world, near the sole. */
  const soleEnds = (motion: HumanMotion, input: MotionInput): { tip: Vector3; heel: Vector3 }[] =>
    (['left', 'right'] as const).map((side) => {
      const { skeleton } = motion;
      const footBone = skeleton.number(`${side}_foot`);
      const toeBone = skeleton.number(`${side}_toes`);
      const tip = new Vector3(0, 0.012 - skeleton.rest(`${side}_toes`).y, 0.05)
        .applyQuaternion(skeleton.turns[toeBone])
        .add(skeleton.places[toeBone]);
      const heel = new Vector3(0, 0.012 - skeleton.rest(`${side}_foot`).y, -0.065)
        .applyQuaternion(skeleton.turns[footBone])
        .add(skeleton.places[footBone]);
      return {
        tip: motion.toWorld(tip, input.position, new Vector3()),
        heel: motion.toWorld(heel, input.position, new Vector3()),
      };
    });

  it('stops from a run with short quick steps, without sinking, and ends with the feet together', () => {
    for (const character of CHARACTERS) {
      let lowest = Infinity;
      let standing = 0;
      const motion = drive(character, flat, 0, 4.4, (t) => north(t < 2.6 ? 5.1 : 0), (m, _input, t) => {
        if (t < 0.1) standing = pelvisHeight(m);
        if (t > 2.4) lowest = Math.min(lowest, pelvisHeight(m));
      });
      // A runner's hips are a little lower than a walker's; a lunge would sink them much more.
      expect(lowest / standing, character).toBeGreaterThan(0.88);
      const [left, right] = motion.footwork.feet;
      expect(left.planted && right.planted, character).toBe(true);
      expect(left.spot.distanceTo(right.spot), character).toBeLessThan(0.4);
    }
  });


  it('turns round into a run without crouching after the foot left behind, even at 20 pictures a second', () => {
    // The controller turns a run round in less than a tenth of a second; the foot on the
    // ground is soon far behind. It must push off rather than pull the hips down after it.
    for (const character of CHARACTERS) {
      for (const step of [STEP, 1 / 20]) {
        for (const before of [1.5, 5.1]) {
          let lowest = Infinity;
          let standing = 0;
          drive(character, flat, 0, 4.4, (t) => north(t < 2.4 ? before : -5.1), (m, _input, t) => {
            if (t < 0.1) standing = pelvisHeight(m);
            if (t >= 2.2) lowest = Math.min(lowest, pelvisHeight(m));
          }, 0, undefined, { step, facesTravel: true });
          expect(lowest, `${character}, ${before} m/s at ${Math.round(1 / step)} pictures a second`).toBeGreaterThan(standing * 0.85);
        }
      }
    }
  });
  it('never moves a foot by a jump when starting, stopping, speeding up or turning', () => {
    const plans: [string, (t: number) => [number, number]][] = [
      ['starting to run', (t) => north(t < 0.5 ? 0 : 5.1)],
      ['stopping a run', (t) => north(t < 2.6 ? 5.1 : 0)],
      ['breaking into a run', (t) => north(t < 2.6 ? 1.5 : 5.1)],
      ['turning while running', (t) => (t < 2.6 ? north(5.1) : [-5.1, 0])],
    ];
    for (const character of CHARACTERS) {
      for (const [label, want] of plans) {
        let fastest = 0;
        const last: (Vector3 | null)[] = [null, null];
        drive(character, flat, 0, 4.2, want, (motion, input) => {
          (['left_foot', 'right_foot'] as const).forEach((name, side) => {
            const ankle = motion.toWorld(motion.skeleton.places[motion.skeleton.number(name)], input.position, new Vector3());
            const before = last[side];
            if (before) fastest = Math.max(fastest, ankle.distanceTo(before));
            last[side] = ankle;
          });
        }, 0.3);
        // A running foot moves up to about twice as fast as the body: 16 cm in a sixtieth of a second.
        expect(fastest, `${character}, ${label}`).toBeLessThan(0.2);
      }
    }
  });

  it('takes one stair with each step and keeps toes and heels off the edges', () => {
    // Speeds on the wall's stairs, as the player's controller gives them: walking and running.
    const cases = [
      ['walking up', -0.77, 1.5, 8.5, 1, 0.01],
      ['walking down', 1.0, -9.5, 7, 1, 0.01],
      ['running up', -2.6, 1.5, 3.8, 2, 0.01],
      ['running down', 3.4, -9.9, 3, 2, 0.05],
    ] as const;
    for (const character of CHARACTERS) {
      for (const [label, speed, startZ, seconds, stairs, slack] of cases) {
        let lowest = Infinity;
        const landed: number[] = [];
        const down = [true, true];
        drive(character, staircase, startZ, seconds, () => [0, speed], (motion, input) => {
          if (input.position.z > -0.6 || input.position.z < -9.4) return;
          const ends = soleEnds(motion, input);
          motion.footwork.feet.forEach((foot, side) => {
            for (const point of [ends[side].tip, ends[side].heel]) lowest = Math.min(lowest, point.y - treadAt(point.z));
            if (foot.planted && !down[side]) landed.push(Math.round((treadAt(foot.spot.z) - 20) / RISE));
            down[side] = foot.planted;
          });
        }, 1.2);
        const climbed = landed.slice(1).map((stair, i) => Math.abs(stair - landed[i]));
        expect(landed.length, `${character}, ${label}`).toBeGreaterThan(4);
        expect(climbed.every((count) => count === stairs), `${character}, ${label}: ${landed.join(' ')}`).toBe(true);
        expect(lowest, `${character}, ${label}`).toBeGreaterThan(-slack);
      }
    }
  });

  it('side-steps without crossing the legs while walking', () => {
    for (const character of CHARACTERS) {
      // First person: the hips turn at most 48 degrees towards the way the body goes.
      const facing = 48 * DEGREES;
      let crossed = 0;
      drive(character, flat, 0, 5, () => [-1.5, 0], (motion) => {
        const [left, right] = motion.footwork.feet.map((foot) => (foot.planted ? foot.spot : foot.ankle));
        // The body's left, in the world.
        const apart = (left.x - right.x) * -Math.cos(facing) + (left.z - right.z) * Math.sin(facing);
        if (apart < 0.05) crossed += 1;
      }, 1.5, facing);
      expect(crossed, character).toBe(0);
    }
  });
});

describe('riding the wires of the grapple gear', () => {
  const flat: GroundProbe = () => ({ height: 0, normal: new Vector3(0, 1, 0) });

  /**
   * The body after two seconds carried through the air at a steady velocity, facing north:
   * how far the trunk leans forwards (degrees, from the pelvis to the neck), and where each
   * ankle is from the pelvis, in the body's own directions (Z forwards).
   */
  const rideAt = (
    character: Character,
    velocity: Vector3,
    medium: Medium = 'air',
  ): { lean: number; ankles: Vector3[]; legLength: number; steps: number } => {
    const skeleton = skeletons.get(character);
    if (!skeleton) throw new Error(`No skeleton for ${character}`);
    let steps = 0;
    const motion = new HumanMotion(skeleton, () => (steps += 1));
    const input: MotionInput = {
      position: new Vector3(0, medium === 'air' ? 30 : 0, 0),
      velocity: velocity.clone(),
      medium,
      facing: 0,
      lookYaw: 0,
      lookPitch: 0,
      waterDepth: 0,
      harness: 1,
    };
    motion.reset(input, flat);
    for (let t = 0; t < 2; t += STEP) {
      input.position.addScaledVector(input.velocity, STEP);
      motion.update(STEP, input, flat);
    }
    const at = (name: string): Vector3 => skeleton.places[skeleton.number(name)].clone();
    const pelvis = at('pelvis');
    const trunk = at('neck').sub(pelvis);
    return {
      lean: Math.atan2(trunk.z, trunk.y) / DEGREES,
      ankles: ['left_foot', 'right_foot'].map((name) => at(name).sub(pelvis)),
      legLength: skeleton.legLength,
      steps,
    };
  };

  it('lies forwards with the legs trailing in fast level flight, nearly straight', () => {
    for (const character of CHARACTERS) {
      const { lean, ankles, legLength } = rideAt(character, new Vector3(0, 0, -16));
      expect(lean, character).toBeGreaterThan(28);
      expect(lean, character).toBeLessThan(60);
      for (const ankle of ankles) {
        expect(ankle.z, `${character}: the feet trail behind`).toBeLessThan(-0.35 * legLength);
        expect(ankle.length(), `${character}: the knees are nearly straight`).toBeGreaterThan(0.85 * legLength);
      }
    }
  });

  it('hangs upright with the legs below when still, or when pulled steeply up', () => {
    for (const character of CHARACTERS) {
      for (const [label, velocity] of [['hanging', new Vector3(0, 0, 0)], ['pulled up', new Vector3(0, 12, -3)]] as const) {
        const { lean, ankles, legLength } = rideAt(character, velocity);
        expect(Math.abs(lean), `${character}, ${label}`).toBeLessThan(20);
        for (const ankle of ankles) {
          expect(Math.abs(ankle.z), `${character}, ${label}: the feet are below`).toBeLessThan(0.3 * legLength);
          expect(ankle.y, `${character}, ${label}`).toBeLessThan(-0.75 * legLength);
        }
      }
    }
  });

  it('skims with the feet in front, without steps, when a wire drags the body along the ground', () => {
    for (const character of CHARACTERS) {
      const { lean, ankles, legLength, steps } = rideAt(character, new Vector3(0, 0, -14), 'ground');
      expect(lean, character).toBeLessThan(0);
      expect(steps, character).toBe(0);
      for (const ankle of ankles) expect(ankle.z, `${character}: the feet are in front`).toBeGreaterThan(0.15 * legLength);
    }
  });
});

describe('changes of movement', () => {
  const flat: GroundProbe = () => ({ height: 20, normal: new Vector3(0, 1, 0) });

  /**
   * Height of the eyes above the feet in every frame of a change of movement, as the player's
   * body would make it: the speed eases towards what the keys ask for, and the body faces
   * where it goes. The change happens after 3 seconds.
   */
  const eyeHeights = (character: Character, before: number, after: number, turn: number): { steady: number[]; changing: number[] } => {
    const skeleton = skeletons.get(character);
    if (!skeleton) throw new Error(`No skeleton for ${character}`);
    const motion = new HumanMotion(skeleton);
    const input: MotionInput = {
      position: new Vector3(0, 20, 0),
      velocity: new Vector3(),
      medium: 'ground',
      facing: 0,
      lookYaw: 0,
      lookPitch: 0,
      waterDepth: 0,
    };
    motion.reset(input, flat);
    const heights = { steady: [] as number[], changing: [] as number[] };
    for (let t = 0; t < 5; t += STEP) {
      const changed = t > 3;
      const speed = changed ? after : before;
      const heading = changed ? turn : 0;
      const ease = 1 - Math.exp(-8 * STEP);
      input.velocity.x += (-Math.sin(heading) * speed - input.velocity.x) * ease;
      input.velocity.z += (-Math.cos(heading) * speed - input.velocity.z) * ease;
      input.position.addScaledVector(input.velocity, STEP);
      if (Math.hypot(input.velocity.x, input.velocity.z) > 0.15) {
        input.facing = Math.atan2(-input.velocity.x, -input.velocity.z);
        input.lookYaw = input.facing;
      }
      motion.update(STEP, input, flat);
      if (t > 1.5) (changed ? heights.changing : heights.steady).push(motion.eyes(new Vector3()).y);
    }
    return heights;
  };

  it('turns and slows down with quick steps, instead of sinking into a lunge', () => {
    for (const character of CHARACTERS) {
      const walking = Math.min(...eyeHeights(character, 1.5, 1.5, 0).steady);
      // Braking hard from a run also leans the body back a little, which lowers the eyes.
      for (const [label, before, after, turn, limit] of [
        ['a quarter turn', 1.5, 1.5, Math.PI / 2, 0.08],
        ['turning back', 1.5, 1.5, Math.PI, 0.08],
        ['a run slowing to a walk', 5.25, 1.5, 0, 0.18],
      ] as const) {
        // Runners carry their eyes lower than walkers; neither should sink much further.
        const { steady, changing } = eyeHeights(character, before, after, turn);
        const sinking = Math.min(walking, ...steady) - Math.min(...changing);
        expect(sinking, `${character}, ${label}`).toBeLessThan(limit);
      }
    }
  });
});
