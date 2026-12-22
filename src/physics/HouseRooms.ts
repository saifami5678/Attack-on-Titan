import type RAPIER from '@dimforge/rapier3d-compat';
import type { HousePlaces } from '../world/HousePlaces';
import { interiorSolids } from '../world/structures/HouseInteriors';
import type { PhysicsManager } from './PhysicsManager';

/** Houses whose ground plan comes this close to a walker have rooms that can be walked into. */
const REACH = 26;
/** Look again after moving this far. The difference to REACH is the safety margin. */
const STEP = 6;

/**
 * Far from the player a house's ground floor is one solid block. Near the player the block
 * makes way for walls with doorways, a floor, inner walls and furniture, so that houses can
 * be entered. A town has hundreds of houses, and rooms for all of them would cost time and
 * memory for nothing.
 */
export class HouseRooms {
  private readonly hollow = new Map<number, RAPIER.Collider[]>();
  private centreX = Infinity;
  private centreZ = Infinity;

  constructor(
    private readonly physics: PhysicsManager,
    private readonly houses: HousePlaces,
  ) {}

  /** Number of houses that can be walked into at the moment. */
  get count(): number {
    return this.hollow.size;
  }

  isOpen(house: number): boolean {
    return this.hollow.has(house);
  }

  /** @returns true if the set of houses with rooms changed */
  update(x: number, z: number): boolean {
    if (Math.hypot(x - this.centreX, z - this.centreZ) < STEP) return false;
    this.centreX = x;
    this.centreZ = z;
    const wanted = new Set<number>();
    this.houses.forEachNear(x, z, REACH, ({ number }) => wanted.add(number));
    for (const [house, colliders] of this.hollow) {
      if (wanted.has(house)) continue;
      for (const collider of colliders) this.physics.remove(collider);
      const block = this.physics.groundFloorOf(house);
      if (block) this.physics.setSolid(block, true);
      this.hollow.delete(house);
    }
    for (const house of wanted) {
      if (this.hollow.has(house)) continue;
      const block = this.physics.groundFloorOf(house);
      if (!block) continue;
      const placed = this.houses.list[house];
      const colliders = this.physics.addStructures(interiorSolids(placed.type, placed.matrix), false);
      this.physics.setSolid(block, false);
      this.hollow.set(house, colliders);
    }
    return true;
  }

  dispose(): void {
    for (const [house, colliders] of this.hollow) {
      for (const collider of colliders) this.physics.remove(collider);
      const block = this.physics.groundFloorOf(house);
      if (block) this.physics.setSolid(block, true);
    }
    this.hollow.clear();
  }
}
