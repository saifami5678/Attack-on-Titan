import { describe, expect, it } from 'vitest';
import { BUTTON_TAPS, TAP_KEYS, buttonChanges } from '../../src/input/InputManager';

/** Plays a list of `buttons` values, as pointer events report them, and records what is held after each. */
function follow(events: number[]): number[][] {
  const held = new Set<number>();
  return events.map((buttons) => {
    const { pressed, released } = buttonChanges(held, buttons);
    for (const button of released) held.delete(button);
    for (const button of pressed) held.add(button);
    return [...held].sort();
  });
}

describe('mouse buttons', () => {
  it('notices the second button pressed while the first is held, and each one let go', () => {
    // Left down; right added (the browser sends only a movement); left let go first (a
    // movement again); right let go (the only "pointerup").
    expect(follow([1, 3, 2, 0])).toEqual([[0], [0, 2], [2], []]);
  });

  it('notices the buttons in the other order too', () => {
    expect(follow([2, 3, 1, 0])).toEqual([[2], [0, 2], [0], []]);
  });

  it('reports no change while the buttons stay the same', () => {
    expect(buttonChanges(new Set([0, 2]), 3)).toEqual({ pressed: [], released: [] });
  });

  it('knows the middle button, whose bit is 4', () => {
    expect(buttonChanges(new Set(), 4)).toEqual({ pressed: [1], released: [] });
  });
});

describe('the knives', () => {
  it('slash at F and at the middle mouse button, and nothing else does', () => {
    expect(TAP_KEYS.KeyF).toBe('slash');
    expect(BUTTON_TAPS[1]).toBe('slash');
    expect(Object.entries(TAP_KEYS).filter(([, action]) => action === 'slash')).toHaveLength(1);
    // The hooks keep the left and right buttons.
    expect(BUTTON_TAPS[0]).toBe('inspect');
    expect(BUTTON_TAPS[2]).toBeUndefined();
  });
});
