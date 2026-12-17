/**
 * The movements that townspeople play. Each is calculated once by this project's own
 * movement code (see CrowdPoses.ts) and then repeated, so a crowd costs almost nothing.
 */
export const CLIP = { walk: 0, stand: 1, talk: 2, tend: 3, hoe: 4 } as const;
export type Clip = (typeof CLIP)[keyof typeof CLIP];
export const CLIP_COUNT = 5;

/** Pictures per round of each movement. One more row repeats the first, so the round closes. */
export const CLIP_FRAMES = 32;
export const ROWS_PER_CLIP = CLIP_FRAMES + 1;
export const ROWS_PER_FIGURE = ROWS_PER_CLIP * CLIP_COUNT;

/** Seconds per round. Walking instead goes by the distance walked. */
export const CLIP_SECONDS: Readonly<Record<Clip, number>> = { 0: 1, 1: 8, 2: 6.4, 3: 5, 4: 2.4 };

/** Speed at which the walk was calculated, in metres per second. */
export const WALKING_SPEED = 1.3;
