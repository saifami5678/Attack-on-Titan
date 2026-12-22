import {
  BoxGeometry,
  CylinderGeometry,
  ExtrudeGeometry,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  Object3D,
  Shape,
  SphereGeometry,
  Vector3,
  type BufferGeometry,
  type Material,
} from 'three';
import { SIDES, type HumanSkeleton } from '../people/HumanSkeleton';

/** The two knives, made to sit in one body's hands. */
export interface KnifeModels {
  /** Hang the first on the left hand bone and the second on the right one. */
  readonly knives: readonly [Object3D, Object3D];
  dispose(): void;
}

const STEEL = { color: 0xb4b9be, roughness: 0.28, metalness: 0.85 };
const WOOD = { color: 0x35231a, roughness: 0.72, metalness: 0 };
const BRASS = { color: 0x9a7330, roughness: 0.32, metalness: 0.75 };

/** Length of the handle, and how far the blade reaches beyond it. */
const HANDLE = 0.105;
const BLADE = 0.235;

/**
 * An original design, not taken from any film or comic: a short, single-edged steel blade
 * with a straight back that curves down to the point, a small brass guard and a dark wooden
 * handle with a brass cap. The handle lies across the palm, the blade coming out on the side
 * of the thumb, as a knife is held to cut.
 */
export function createKnifeModels(skeleton: HumanSkeleton): KnifeModels {
  const geometries: BufferGeometry[] = [];
  const make = <T extends BufferGeometry>(geometry: T): T => {
    geometries.push(geometry);
    return geometry;
  };
  const steel = new MeshStandardMaterial(STEEL);
  const wood = new MeshStandardMaterial(WOOD);
  const brass = new MeshStandardMaterial(BRASS);
  const materials: Material[] = [steel, wood, brass];

  // Built along +Z (towards the point), the back of the blade up (+Y), its flat sides facing X.
  const handle = make(new CylinderGeometry(0.0165, 0.015, HANDLE, 12));
  handle.rotateX(Math.PI / 2);
  handle.scale(0.78, 1, 1);
  const guard = make(new BoxGeometry(0.012, 0.048, 0.011));
  guard.translate(0, 0.004, HANDLE / 2 + 0.0055);
  const cap = make(new SphereGeometry(0.0175, 12, 8));
  cap.scale(0.8, 1, 0.55);
  cap.translate(0, 0, -HANDLE / 2 - 0.004);
  const outline = new Shape();
  outline.moveTo(0, 0.0165);
  outline.lineTo(BLADE - 0.05, 0.0165);
  outline.quadraticCurveTo(BLADE - 0.012, 0.015, BLADE, -0.004);
  outline.quadraticCurveTo(BLADE - 0.05, -0.021, BLADE - 0.11, -0.019);
  outline.lineTo(0.012, -0.0165);
  outline.lineTo(0, -0.012);
  outline.closePath();
  const thickness = 0.0035;
  const blade = make(new ExtrudeGeometry(outline, { depth: thickness, bevelEnabled: false, curveSegments: 6 }));
  // The outline is drawn with its length along X; turn that to +Z, and centre its thickness.
  blade.rotateY(-Math.PI / 2);
  blade.translate(thickness / 2, 0, HANDLE / 2 + 0.011);

  const knives = SIDES.map((side) => {
    const hand = skeleton.rest(`${side}_hand`);
    const index = skeleton.rest(`${side}_finger21`);
    const middle = skeleton.rest(`${side}_finger31`);
    const little = skeleton.rest(`${side}_finger51`);
    // The palm faces down and towards the body while the arms are held away (as in PoseSolver).
    const palm = index.clone().sub(hand).cross(little.clone().sub(hand)).normalize();
    if (palm.dot(new Vector3(side === 'left' ? -1 : 1, -1, 0)) < 0) palm.negate();
    // Across the palm from the little finger to the index finger: the blade comes out there.
    const along = index.clone().sub(little);
    along.addScaledVector(palm, -along.dot(palm)).normalize();
    // The edge faces the way the fingers point; the back of the blade the other way.
    const fingers = middle.clone().sub(hand);
    const back = fingers.addScaledVector(along, -fingers.dot(along)).normalize().negate();
    const flat = new Vector3().crossVectors(back, along);
    const grip = hand.clone().lerp(middle, 0.6).addScaledVector(palm, 0.028);

    const knife = new Object3D();
    knife.name = `${side} knife`;
    knife.matrixAutoUpdate = false;
    knife.matrix.copy(new Matrix4().makeBasis(flat, back, along).setPosition(grip.sub(hand)));
    for (const [geometry, material] of [[handle, wood], [guard, brass], [cap, brass], [blade, steel]] as const) {
      const part = new Mesh(geometry, material);
      part.castShadow = true;
      knife.add(part);
    }
    return knife;
  }) as [Object3D, Object3D];

  return {
    knives,
    dispose() {
      for (const knife of knives) knife.removeFromParent();
      for (const geometry of geometries) geometry.dispose();
      for (const material of materials) material.dispose();
    },
  };
}
