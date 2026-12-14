import RAPIER from '@dimforge/rapier3d-compat';
import type { TreeIndex } from '../world/TreeIndex';
import { TREE_STRIDE } from '../world/landscape/ForestPlacement';
import type { PhysicsManager } from './PhysicsManager';

/** Trunks this close to a walker are solid. */
const REACH = 46;
/** Look again after moving this far. The difference to REACH is the safety margin. */
const STEP = 16;

/**
 * Makes tree trunks solid near the player only. The region has tens of thousands of
 * trees, and nobody can bump into one that is hundreds of metres away.
 */
export class TreeTrunks {
  private readonly solid = new Map<number, RAPIER.Collider>();
  private centreX = Infinity;
  private centreZ = Infinity;

  constructor(
    private readonly physics: PhysicsManager,
    private readonly index: TreeIndex,
  ) {}

  get count(): number {
    return this.solid.size;
  }

  /** @returns true if the set of solid trunks changed */
  update(x: number, z: number): boolean {
    if (Math.hypot(x - this.centreX, z - this.centreZ) < STEP) return false;
    this.centreX = x;
    this.centreZ = z;
    const wanted = new Set<number>();
    this.index.forEachNear(x, z, REACH, (tree) => wanted.add(tree));
    for (const [tree, collider] of this.solid) {
      if (wanted.has(tree)) continue;
      this.physics.remove(collider);
      this.solid.delete(tree);
    }
    const { trees } = this.index;
    for (const tree of wanted) {
      if (this.solid.has(tree)) continue;
      const o = tree * TREE_STRIDE;
      const halfHeight = this.index.heightOf(tree) * 0.3;
      const description = RAPIER.ColliderDesc.cylinder(halfHeight, this.index.trunkRadiusOf(tree) * 1.05)
        .setTranslation(trees[o], trees[o + 1] + halfHeight - 0.3, trees[o + 2])
        .setFriction(0.6);
      this.solid.set(tree, this.physics.addStatic(description, 'tree'));
    }
    return true;
  }
}
