import { describe, expect, it } from 'vitest';
import { HumanPose } from '../../src/people/HumanPose';
import { Knives, SLASH_SECONDS, STRIKE_AT, type Hand } from '../../src/player/Knives';

const STEP = 1 / 60;

/** Runs the knives for a while, pressing the slash key at the given seconds. */
function play(knives: Knives, seconds: number, presses: number[]): { swings: [number, Hand][]; strikes: [number, Hand][] } {
  const swings: [number, Hand][] = [];
  const strikes: [number, Hand][] = [];
  let time = 0;
  knives.onSwing = (hand) => swings.push([time, hand]);
  knives.onStrike = (hand) => strikes.push([time, hand]);
  const waiting = [...presses];
  for (let i = 0; i < Math.round(seconds / STEP); i += 1) {
    time = i * STEP;
    while (waiting.length > 0 && waiting[0] <= time + 1e-9) {
      waiting.shift();
      knives.slash();
    }
    knives.step(STEP);
  }
  return { swings, strikes };
}

describe('the knives', () => {
  it('slash in turn, one hand after the other, and cut once in each slash', () => {
    const knives = new Knives();
    const { swings, strikes } = play(knives, 3, [0, 1, 2]);
    expect(swings.map(([, hand]) => hand)).toEqual([1, 0, 1]);
    expect(strikes.map(([, hand]) => hand)).toEqual([1, 0, 1]);
    strikes.forEach(([time], i) => {
      const started = swings[i][0];
      expect(time - started).toBeGreaterThan(STRIKE_AT * SLASH_SECONDS - 2 * STEP);
      expect(time - started).toBeLessThan(STRIKE_AT * SLASH_SECONDS + 2 * STEP);
    });
    expect(knives.phase).toBeNull();
  });

  it('keep a slash asked for too early, and start it once the one before allows', () => {
    const knives = new Knives();
    // Pressed four times in quick succession: no more than one slash waits.
    const { swings, strikes } = play(knives, 2, [0, 0.05, 0.1, 0.15]);
    expect(swings).toHaveLength(2);
    expect(strikes).toHaveLength(2);
    const gap = swings[1][0] - swings[0][0];
    expect(gap).toBeGreaterThan(0.5 * SLASH_SECONDS);
    expect(gap).toBeLessThan(SLASH_SECONDS);
  });

  it('move the slashing arm out to the side, then forwards and across, and back again', () => {
    const knives = new Knives();
    const at = (seconds: number): HumanPose => {
      knives.stop();
      knives.hand = 0;
      knives.slash();
      knives.step(seconds);
      const pose = new HumanPose();
      knives.shape(pose);
      return pose;
    };
    const resting = new HumanPose();
    knives.stop();
    knives.shape(resting);
    // Still: only the fingers close round the handles.
    expect(resting.arms.every((arm) => arm.fist > 0.85)).toBe(true);
    expect(resting.arms[1].upper.toArray()).toEqual(new HumanPose().arms[1].upper.toArray());
    // The right hand slashes first (the left one slashed "last").
    const lifted = at(0.25 * SLASH_SECONDS);
    const right = (pose: HumanPose) => pose.arms[1];
    expect(right(lifted).upper.y).toBeGreaterThan(0);
    expect(right(lifted).upper.x).toBeLessThan(-0.3);
    const striking = at(STRIKE_AT * SLASH_SECONDS);
    expect(right(striking).upper.normalize().z).toBeGreaterThan(0.8);
    const through = at(0.66 * SLASH_SECONDS);
    // Across the body: the right forearm points to the left.
    expect(right(through).fore.x).toBeGreaterThan(0.3);
    const done = at(0.999 * SLASH_SECONDS);
    expect(right(done).upper.angleTo(new HumanPose().arms[1].upper)).toBeLessThan(0.05);
  });
});
