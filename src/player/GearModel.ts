import {
  CylinderGeometry,
  Mesh,
  MeshStandardMaterial,
  Object3D,
  type BufferGeometry,
  type Material,
} from 'three';

/** How far a body reaches at one height, at rest, in its own directions (X left, Z forwards). */
export interface Outline {
  left: number;
  right: number;
  front: number;
  back: number;
}

/** The parts of the grapple gear that are worn, made to fit one body. */
export interface GearModel {
  /** Hang this on the pelvis bone. Its parts are placed in the body's own resting directions. */
  readonly group: Object3D;
  /** Where the wires leave the reels: left, then right. */
  readonly reels: readonly [Object3D, Object3D];
  dispose(): void;
}

const LEATHER = { color: 0x2e1e12, roughness: 0.8, metalness: 0 };
const STEEL = { color: 0x5b5f63, roughness: 0.38, metalness: 0.65 };
const BRASS = { color: 0x9a7330, roughness: 0.32, metalness: 0.75 };

/**
 * An original design, not taken from any film or comic: a plain leather belt, a round steel
 * reel on each hip and one brass bottle of gas across the small of the back.
 * @param outline the body's outline at the height of the belt
 * @param beltHeight height of the belt above the soles
 * @param pelvis where the pelvis joint is at rest
 */
export function createGearModel(outline: Outline, beltHeight: number, pelvis: { x: number; y: number; z: number }): GearModel {
  const geometries: BufferGeometry[] = [];
  const materials: Material[] = [];
  const make = <T extends BufferGeometry>(geometry: T): T => {
    geometries.push(geometry);
    return geometry;
  };
  const leather = new MeshStandardMaterial(LEATHER);
  const steel = new MeshStandardMaterial(STEEL);
  const brass = new MeshStandardMaterial(BRASS);
  materials.push(leather, steel, brass);

  const group = new Object3D();
  group.name = 'grapple gear';
  group.position.set(-pelvis.x, -pelvis.y, -pelvis.z);
  const middleX = (outline.left + outline.right) / 2;
  const middleZ = (outline.front + outline.back) / 2;
  const halfWidth = (outline.left - outline.right) / 2 + 0.012;
  const halfDepth = (outline.front - outline.back) / 2 + 0.012;

  // The belt: an open band around the waist, wide enough not to sink into the clothes.
  const belt = new Mesh(make(new CylinderGeometry(1, 1, 0.05, 28, 1, true)), leather);
  belt.position.set(middleX, beltHeight, middleZ);
  belt.scale.set(halfWidth, 1, halfDepth);
  group.add(belt);

  // A reel on each hip, turning about an axis that points sideways.
  const drum = make(new CylinderGeometry(0.064, 0.064, 0.055, 20));
  drum.rotateZ(Math.PI / 2);
  const hub = make(new CylinderGeometry(0.026, 0.026, 0.07, 12));
  hub.rotateZ(Math.PI / 2);
  const reels = [1, -1].map((side) => {
    const reel = new Object3D();
    reel.position.set(middleX + side * (halfWidth + 0.035), beltHeight - 0.045, middleZ + 0.025);
    const body = new Mesh(drum, steel);
    const cap = new Mesh(hub, brass);
    body.castShadow = true;
    reel.add(body, cap);
    group.add(reel);
    return reel;
  }) as [Object3D, Object3D];

  // The gas bottle lies across the small of the back.
  const bottle = new Mesh(make(new CylinderGeometry(0.048, 0.048, 0.3, 18)), brass);
  bottle.geometry.rotateZ(Math.PI / 2);
  bottle.position.set(middleX, beltHeight + 0.015, outline.back - 0.055);
  bottle.castShadow = true;
  const valve = new Mesh(make(new CylinderGeometry(0.018, 0.018, 0.05, 10)), steel);
  valve.position.set(middleX + 0.17, beltHeight + 0.015, outline.back - 0.055);
  valve.rotation.z = Math.PI / 2;
  group.add(bottle, valve);

  return {
    group,
    reels,
    dispose(): void {
      group.removeFromParent();
      for (const geometry of geometries) geometry.dispose();
      for (const material of materials) material.dispose();
    },
  };
}
