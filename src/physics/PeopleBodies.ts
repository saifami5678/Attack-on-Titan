import RAPIER from '@dimforge/rapier3d-compat';
import type { Townsperson } from '../people/town/Population';
import type { PhysicsManager } from './PhysicsManager';

/** People this close to the player are solid. */
const REACH = 7;
/** At most this many at once; nobody is surrounded by more in a market. */
const MOST = 14;
const RADIUS = 0.24;
/** Moving a body by less than this, in metres, is not worth telling the physics engine. */
const NUDGE = 0.015;

/**
 * Makes the townspeople near the player solid, as upright capsules that follow them. The
 * player cannot walk through them; they themselves already walk around the player.
 */
export class PeopleBodies {
  private readonly solid = new Map<Townsperson, RAPIER.Collider>();
  private readonly near: Townsperson[] = [];

  constructor(private readonly physics: PhysicsManager) {}

  get count(): number {
    return this.solid.size;
  }

  update(people: readonly Townsperson[], x: number, z: number): void {
    const { near } = this;
    near.length = 0;
    for (const person of people) {
      if (person.shown < 0.5 || Math.abs(person.x - x) > REACH || Math.abs(person.z - z) > REACH) continue;
      if (Math.hypot(person.x - x, person.z - z) < REACH) near.push(person);
    }
    if (near.length > MOST) {
      near.sort((a, b) => Math.hypot(a.x - x, a.z - z) - Math.hypot(b.x - x, b.z - z));
      near.length = MOST;
    }
    for (const [person, collider] of this.solid) {
      if (near.includes(person)) continue;
      this.physics.remove(collider);
      this.solid.delete(person);
    }
    for (const person of near) {
      const height = 1.68 * person.resident.looks.size;
      const middle = { x: person.x, y: person.y + height / 2, z: person.z };
      const collider = this.solid.get(person);
      if (!collider) {
        const description = RAPIER.ColliderDesc.capsule(height / 2 - RADIUS, RADIUS)
          .setTranslation(middle.x, middle.y, middle.z)
          .setFriction(0.2);
        this.solid.set(person, this.physics.addStatic(description, 'person'));
        continue;
      }
      const now = collider.translation();
      if (Math.abs(now.x - middle.x) + Math.abs(now.y - middle.y) + Math.abs(now.z - middle.z) > NUDGE) {
        this.physics.move(collider, middle);
      }
    }
  }

  clear(): void {
    for (const collider of this.solid.values()) this.physics.remove(collider);
    this.solid.clear();
  }
}
