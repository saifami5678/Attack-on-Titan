import type { Direction } from '../simulation/Celestial';
import { HEIGHTMAP_SIZE, SAMPLE_SPACING } from './TerrainGenerator';

/** Shadow samples per side: every second height sample, i.e. one every 8 metres. */
export const SHADOW_STRIDE = 2;
const STRIDE = SHADOW_STRIDE;
export const SHADOW_MAP_SIZE = (HEIGHTMAP_SIZE - 1) / STRIDE + 1;
const CELL = SAMPLE_SPACING * STRIDE;

/** Slightly larger than the real sun so shadow edges soften the way haze softens them. */
const LIGHT_ANGULAR_RADIUS = 0.011;
/** Ignores tiny self-shadowing caused by rounding. */
const BIAS = 0.6;

/**
 * Works out which parts of the land lie in the shadow of mountains.
 *
 * It sweeps across the map away from the light, carrying the height of the shadow
 * "ceiling" along and lowering it at the slope of the light rays. One pass covers
 * the whole 4 km region in a few milliseconds, whereas ordinary shadow maps can
 * only cover a small area sharply.
 *
 * @param direction unit vector pointing towards the light
 * @param obstacles tops of walls and buildings, one per shadow sample. They throw shadows
 *   on the ground around them, while the result still describes light at ground level.
 * @returns one byte per sample: 0 = fully shadowed, 255 = fully lit
 */
export function computeTerrainShadow(
  heights: Float32Array,
  direction: Direction,
  obstacles?: Float32Array,
): Uint8Array<ArrayBuffer> {
  const size = SHADOW_MAP_SIZE;
  const result = new Uint8Array(size * size);
  const horizontal = Math.hypot(direction.x, direction.z);
  if (direction.y <= 0) return result;
  if (horizontal < 1e-4) return result.fill(255);

  const elevation = Math.atan2(direction.y, horizontal);
  const steepTan = Math.tan(Math.min(1.55, elevation + LIGHT_ANGULAR_RADIUS));
  const shallowTan = Math.tan(Math.max(0.0005, elevation - LIGHT_ANGULAR_RADIUS));

  // Sweep along whichever axis the light mostly follows.
  const alongX = Math.abs(direction.x) >= Math.abs(direction.z);
  const major = alongX ? direction.x : direction.z;
  const minor = alongX ? direction.z : direction.x;
  const drift = minor / Math.abs(major);
  const stepLength = CELL * Math.sqrt(1 + drift * drift);
  const steepDrop = stepLength * steepTan;
  const shallowDrop = stepLength * shallowTan;

  const start = major > 0 ? size - 1 : 0;
  const advance = major > 0 ? -1 : 1;
  const majorStep = alongX ? STRIDE : STRIDE * HEIGHTMAP_SIZE;
  const minorStep = alongX ? STRIDE * HEIGHTMAP_SIZE : STRIDE;
  const outMajor = alongX ? 1 : size;
  const outMinor = alongX ? size : 1;

  // Shadow ceilings cast by the top edge (steep) and bottom edge (shallow) of the light.
  let steepLine = new Float32Array(size).fill(-1e9);
  let shallowLine = new Float32Array(size).fill(-1e9);
  let nextSteep = new Float32Array(size);
  let nextShallow = new Float32Array(size);

  for (let m = 0, line = start; m < size; m += 1, line += advance) {
    for (let n = 0; n < size; n += 1) {
      const height = heights[line * majorStep + n * minorStep];
      const from = Math.min(size - 1, Math.max(0, n + drift));
      const n0 = Math.min(size - 2, Math.floor(from));
      const f = from - n0;
      const steep = steepLine[n0] * (1 - f) + steepLine[n0 + 1] * f - steepDrop;
      const shallow = shallowLine[n0] * (1 - f) + shallowLine[n0 + 1] * f - shallowDrop;

      const raised = height + BIAS;
      let lit = 1;
      if (raised < shallow) lit = raised <= steep ? 0 : (raised - steep) / (shallow - steep);
      result[line * outMajor + n * outMinor] = Math.round(lit * lit * (3 - 2 * lit) * 255);

      const obstacle = obstacles ? obstacles[line * outMajor + n * outMinor] : height;
      const top = obstacle > height ? obstacle : height;
      nextSteep[n] = top > steep ? top : steep;
      nextShallow[n] = top > shallow ? top : shallow;
    }
    let swap = steepLine;
    steepLine = nextSteep;
    nextSteep = swap;
    swap = shallowLine;
    shallowLine = nextShallow;
    nextShallow = swap;
  }
  return result;
}
