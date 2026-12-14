import { TREE_KINDS_INFO } from './TreeShapes';
import { REGION_SIZE } from './WorldCoordinates';
import { TREE_STRIDE } from './landscape/ForestPlacement';

interface Vector3Like {
  x: number;
  y: number;
  z: number;
}

/** Distance along a ray to a ball of radius 1 around the origin, or null if it misses. */
function raySphere(x: number, y: number, z: number, dx: number, dy: number, dz: number): number | null {
  const a = dx * dx + dy * dy + dz * dz;
  const b = x * dx + y * dy + z * dz;
  const root = b * b - a * (x * x + y * y + z * z - 1);
  if (a < 1e-12 || root < 0) return null;
  const distance = (-b - Math.sqrt(root)) / a;
  return distance > 0 ? distance : null;
}

const CELL = 32;
const CELLS = Math.ceil(REGION_SIZE / CELL);

/** Finds the trees near a spot without looking through the whole forest. */
export class TreeIndex {
  /** Trees of cell i are listed in `order` from starts[i] to starts[i + 1]. */
  private readonly starts = new Int32Array(CELLS * CELLS + 1);
  private readonly order: Int32Array;

  constructor(readonly trees: Float32Array) {
    const count = trees.length / TREE_STRIDE;
    const cellOf = new Int32Array(count);
    for (let i = 0; i < count; i += 1) {
      cellOf[i] = this.cellAt(trees[i * TREE_STRIDE], trees[i * TREE_STRIDE + 2]);
      this.starts[cellOf[i] + 1] += 1;
    }
    for (let i = 0; i < CELLS * CELLS; i += 1) this.starts[i + 1] += this.starts[i];
    const next = this.starts.slice();
    this.order = new Int32Array(count);
    for (let i = 0; i < count; i += 1) {
      this.order[next[cellOf[i]]] = i;
      next[cellOf[i]] += 1;
    }
  }

  get count(): number {
    return this.trees.length / TREE_STRIDE;
  }

  private cellAt(x: number, z: number): number {
    const limit = (value: number): number =>
      Math.min(CELLS - 1, Math.max(0, Math.floor((value + REGION_SIZE / 2) / CELL)));
    return limit(z) * CELLS + limit(x);
  }

  /** Calls `visit` for every tree whose foot lies within `radius` metres. */
  forEachNear(x: number, z: number, radius: number, visit: (tree: number, distance: number) => void): void {
    const { trees, starts, order } = this;
    const first = (value: number): number => Math.max(0, Math.floor((value - radius + REGION_SIZE / 2) / CELL));
    const last = (value: number): number =>
      Math.min(CELLS - 1, Math.floor((value + radius + REGION_SIZE / 2) / CELL));
    for (let row = first(z); row <= last(z); row += 1) {
      for (let column = first(x); column <= last(x); column += 1) {
        const cell = row * CELLS + column;
        for (let i = starts[cell]; i < starts[cell + 1]; i += 1) {
          const tree = order[i];
          const distance = Math.hypot(trees[tree * TREE_STRIDE] - x, trees[tree * TREE_STRIDE + 2] - z);
          if (distance <= radius) visit(tree, distance);
        }
      }
    }
  }

  /**
   * Finds the first tree that a line of sight meets, treating each one as a trunk with
   * a rounded crown. Gaps between leaves are ignored.
   */
  firstOnRay(origin: Vector3Like, direction: Vector3Like, reach: number): { tree: number; distance: number } | null {
    const { trees } = this;
    const level = Math.hypot(direction.x, direction.z);
    const stride = CELL;
    const seen = new Set<number>();
    let best: { tree: number; distance: number } | null = null;
    const consider = (tree: number): void => {
      if (seen.has(tree)) return;
      seen.add(tree);
      const o = tree * TREE_STRIDE;
      const info = TREE_KINDS_INFO[trees[o + 5]];
      const height = this.heightOf(tree);
      const bare = height * info.bare;
      const x = origin.x - trees[o];
      const y = origin.y - trees[o + 1];
      const z = origin.z - trees[o + 2];
      // The crown: an ellipsoid, measured in units of its own radii.
      const wide = info.spread * trees[o + 3] * 0.8;
      const tall = (height - bare) / 2;
      const crown = raySphere(
        x / wide, (y - bare - tall) / tall, z / wide,
        direction.x / wide, direction.y / tall, direction.z / wide,
      );
      // The trunk: an upright cylinder without ends.
      const radius = this.trunkRadiusOf(tree);
      const trunk = raySphere(x / radius, 0, z / radius, direction.x / radius, 0, direction.z / radius);
      const trunkHeight = trunk === null ? -1 : y + direction.y * trunk;
      const onTrunk = trunk !== null && trunkHeight > 0 && trunkHeight < bare + tall ? trunk : Infinity;
      const distance = Math.min(crown ?? Infinity, onTrunk);
      if (distance < (best?.distance ?? reach)) best = { tree, distance };
    };
    for (let along = 0; along <= reach * level + stride; along += stride) {
      const t = level > 1e-6 ? along / level : 0;
      this.forEachNear(origin.x + direction.x * t, origin.z + direction.z * t, stride, consider);
      const found = best as { distance: number } | null;
      if (level <= 1e-6 || (found && found.distance * level < along)) break;
    }
    return best;
  }

  nameOf(tree: number): string {
    return TREE_KINDS_INFO[this.trees[tree * TREE_STRIDE + 5]].name;
  }

  heightOf(tree: number): number {
    return TREE_KINDS_INFO[this.trees[tree * TREE_STRIDE + 5]].height * this.trees[tree * TREE_STRIDE + 3];
  }

  trunkRadiusOf(tree: number): number {
    return TREE_KINDS_INFO[this.trees[tree * TREE_STRIDE + 5]].trunkRadius * this.trees[tree * TREE_STRIDE + 3];
  }
}
