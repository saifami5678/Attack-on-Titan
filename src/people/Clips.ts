/**
 * The movements that townspeople and Titans play. Each is calculated once by this project's
 * own movement code (see CrowdPoses.ts) and then repeated, so a crowd costs almost nothing.
 */
export const CLIP = { walk: 0, stand: 1, talk: 2, tend: 3, hoe: 4, run: 5 } as const;
export type Clip = (typeof CLIP)[keyof typeof CLIP];
export const CLIP_COUNT = 6;

/** Pictures per round of each movement. One more row repeats the first, so the round closes. */
export const CLIP_FRAMES = 32;
export const ROWS_PER_CLIP = CLIP_FRAMES + 1;
export const ROWS_PER_FIGURE = ROWS_PER_CLIP * CLIP_COUNT;

/** Seconds per round. Walking and running instead go by the distance covered. */
export const CLIP_SECONDS: Readonly<Record<Clip, number>> = { 0: 1, 1: 8, 2: 6.4, 3: 5, 4: 2.4, 5: 1 };

/** Speeds at which the walk and the run were calculated, in metres per second. */
export const WALKING_SPEED = 1.3;
export const RUNNING_SPEED = 3.4;

/**
 * The movements of a Titan. Reaching bends down for something on the ground and comes back
 * up. Falling sinks to the knees and then forwards onto the ground, where it stays: unlike
 * the others it is no round, and is never played past FALL_LAST.
 */
export const TITAN_CLIP = { walk: 0, stand: 1, reach: 2, fall: 3 } as const;
export type TitanClip = (typeof TITAN_CLIP)[keyof typeof TITAN_CLIP];
export const TITAN_CLIP_COUNT = 4;
export const ROWS_PER_TITAN = ROWS_PER_CLIP * TITAN_CLIP_COUNT;
export const TITAN_CLIP_SECONDS: Readonly<Record<TitanClip, number>> = { 0: 1, 1: 9, 2: 3.2, 3: 2.2 };
/** Share of the reaching movement after which the hand is lowest. */
export const REACH_LOWEST = 0.45;
/**
 * The last picture of a round repeats the first, so that a round closes. Falling must stop
 * one picture earlier, lying on the ground; it lies still from FALL_LYING on.
 */
export const FALL_LAST = (CLIP_FRAMES - 1) / CLIP_FRAMES;
export const FALL_LYING = 0.85;
/** Shares of falling at which the knees, and then the body, come down on the ground. */
export const FALL_KNEES = 0.3;
export const FALL_BODY = 0.72;
/**
 * Speed of a Titan's walk as calculated, at the size of a person: slow and heavy. A Titan
 * of size s walks at this speed times the square root of s, as a big animal would.
 */
export const TITAN_WALKING_SPEED = 1.15;
