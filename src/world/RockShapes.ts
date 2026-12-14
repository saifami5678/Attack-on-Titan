import { BufferAttribute, BufferGeometry, IcosahedronGeometry, Vector3 } from 'three';
import { SeededRandom } from './WorldSeed';

/**
 * Original boulder shapes, made by "chiselling": start with a ball and slice it with
 * random flat cuts, then roughen the result. Rocks really do break along flat
 * planes, which is why this looks more convincing than a lumpy ball.
 */
interface RockRecipe {
  cuts: { direction: Vector3; distance: number }[];
  bumps: { direction: Vector3; frequency: number; phase: number; size: number }[];
  stretch: Vector3;
}

function createRecipe(variant: number): RockRecipe {
  const random = new SeededRandom(5000 + variant * 977);
  const direction = (): Vector3 => {
    const y = random.range(-1, 1);
    const angle = random.next() * Math.PI * 2;
    const flat = Math.sqrt(1 - y * y);
    return new Vector3(Math.cos(angle) * flat, y, Math.sin(angle) * flat);
  };
  return {
    cuts: Array.from({ length: 15 }, () => ({
      direction: direction(),
      distance: random.range(0.6, 0.92),
    })),
    bumps: Array.from({ length: 14 }, (_, i) => {
      const frequency = 2.2 * Math.pow(1.36, i);
      return {
        direction: direction(),
        frequency,
        phase: random.next() * Math.PI * 2,
        size: 0.075 / Math.pow(frequency, 0.85),
      };
    }),
    stretch: new Vector3(random.range(0.85, 1.2), random.range(0.62, 0.86), random.range(0.8, 1.1)),
  };
}

/** Distance from the rock's centre to its surface in a given direction. */
function rockRadius(recipe: RockRecipe, direction: Vector3): number {
  // A soft minimum rounds the edge where two cuts meet, like weathering does.
  const SHARPNESS = 22;
  let sum = Math.exp(-SHARPNESS);
  for (const cut of recipe.cuts) {
    const facing = direction.dot(cut.direction);
    if (facing > 0.05) sum += Math.exp((-SHARPNESS * cut.distance) / facing);
  }
  let radius = -Math.log(sum) / SHARPNESS;
  for (const bump of recipe.bumps) {
    radius += Math.sin(direction.dot(bump.direction) * bump.frequency * 3 + bump.phase) * bump.size;
  }
  return radius;
}

function surfacePoint(recipe: RockRecipe, direction: Vector3, out: Vector3): Vector3 {
  return out.copy(direction).multiplyScalar(rockRadius(recipe, direction)).multiply(recipe.stretch);
}

/**
 * @param detail subdivisions; higher is smoother. Every level of the same variant
 * follows the same outline, so switching between them is hard to notice.
 */
export function createRockGeometry(variant: number, detail: number): BufferGeometry {
  const recipe = createRecipe(variant);
  const source = new IcosahedronGeometry(1, detail).getAttribute('position');
  const positions = new Float32Array(source.count * 3);
  const normals = new Float32Array(source.count * 3);
  const direction = new Vector3();
  const point = new Vector3();
  const side = new Vector3();
  const other = new Vector3();
  const pointA = new Vector3();
  const pointB = new Vector3();
  const nudged = new Vector3();
  const NUDGE = 0.035;
  for (let i = 0; i < source.count; i += 1) {
    direction.fromBufferAttribute(source as BufferAttribute, i).normalize();
    surfacePoint(recipe, direction, point);
    side.set(0, 1, 0);
    if (Math.abs(direction.y) > 0.9) side.set(1, 0, 0);
    side.cross(direction).normalize();
    other.crossVectors(direction, side);
    surfacePoint(recipe, nudged.copy(direction).addScaledVector(side, NUDGE).normalize(), pointA);
    surfacePoint(recipe, nudged.copy(direction).addScaledVector(other, NUDGE).normalize(), pointB);
    pointA.sub(point);
    pointB.sub(point);
    pointA.cross(pointB).normalize();
    positions.set([point.x, point.y, point.z], i * 3);
    normals.set([pointA.x, pointA.y, pointA.z], i * 3);
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new BufferAttribute(normals, 3));
  geometry.computeBoundingSphere();
  return geometry;
}

/** Corner points for the simplified shape used by physics. */
export function createRockCollisionPoints(variant: number): Float32Array {
  const geometry = createRockGeometry(variant, 2);
  const points = geometry.getAttribute('position').array as Float32Array;
  geometry.dispose();
  return points;
}
