import { BoxGeometry, InstancedMesh, Matrix4, MeshBasicMaterial, Vector3, type BufferGeometry, type Frustum } from 'three';
import { describe, expect, it } from 'vitest';
import { InstancedParts, type PartKind } from '../../src/rendering/InstancedParts';
import type { WallHorizon } from '../../src/rendering/WallHorizon';

/**
 * Houses, street things and the great wall have simpler shapes for further away. Going from
 * one to the next must never pop: both are drawn for a while, each in its share of the pixels.
 */
const SEES_EVERYTHING = { intersectsSphere: () => true } as unknown as Frustum;
const NO_WALL = { hides: () => false } as unknown as WallHorizon;

function box(): BufferGeometry {
  const geometry = new BoxGeometry(2, 2, 2);
  geometry.computeBoundingSphere();
  return geometry;
}

/** One thing at the origin, and a way to read how much of each shape is drawn. */
function onePart(levels: PartKind['levels']) {
  const solid = new MeshBasicMaterial();
  const fading = new MeshBasicMaterial();
  const parts = new InstancedParts([{ levels }], [{ kind: 0, matrix: new Matrix4() }], solid, fading);
  const meshes = parts.group.children as InstancedMesh[];
  // Each level adds its solid copies first, then those changing shape, if it has any.
  const levelOf = new Map<InstancedMesh, number>();
  let counted = -1;
  for (const mesh of meshes) {
    if (mesh.material === solid) counted += 1;
    levelOf.set(mesh, counted);
  }
  /** Per level: the share of pixels drawn, and whether anything drawn casts a shadow. */
  const look = (away: number): { shares: number[]; shadow: boolean } => {
    parts.update(SEES_EVERYTHING, new Vector3(away, 0, 0), 1, 40, NO_WALL);
    const shares = levels.map(() => 0);
    let shadow = false;
    for (const mesh of meshes) {
      if (mesh.count === 0) continue;
      const level = levelOf.get(mesh) ?? -1;
      if (mesh.material === solid) {
        shares[level] += 1;
      } else {
        // A negative value keeps the pixels that the shape before leaves out.
        const value = mesh.geometry.getAttribute('aFade').getX(0);
        shares[level] += value >= 0 ? value : 1 + value;
      }
      shadow ||= mesh.castShadow;
    }
    return { shares, shadow };
  };
  return { parts, look };
}

describe('things with simpler shapes further away', () => {
  it('turn from one shape into the next gradually, covering every pixel once', () => {
    const { look } = onePart([
      { geometry: box(), until: 22, castsShadow: true },
      { geometry: box(), until: 95, castsShadow: true },
      { geometry: box(), until: Infinity, castsShadow: false },
    ]);
    let before = look(0).shares;
    let biggestJump = 0;
    let blended = 0;
    for (let away = 0.25; away < 160; away += 0.25) {
      const { shares } = look(away);
      expect(shares.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 2);
      if (shares.filter((share) => share > 0.01).length > 1) blended += 1;
      shares.forEach((share, level) => {
        biggestJump = Math.max(biggestJump, Math.abs(share - before[level]));
      });
      before = shares;
    }
    console.info(`Shapes blended over ${(blended * 0.25).toFixed(1)} m; the largest change per quarter metre was ${(biggestJump * 100).toFixed(1)}% of the pixels`);
    expect(biggestJump).toBeLessThan(0.06);
    expect(blended * 0.25).toBeGreaterThan(20);
    // Near and far, a single shape.
    expect(look(5).shares).toEqual([1, 0, 0]);
    expect(look(150).shares).toEqual([0, 0, 1]);
  });

  it('fade out at the end of their range instead of vanishing', () => {
    const { look } = onePart([
      { geometry: box(), until: 20, castsShadow: true },
      { geometry: box(), until: 90, castsShadow: false },
    ]);
    let before = 1;
    let biggestJump = 0;
    for (let away = 70; away < 110; away += 0.25) {
      const total = look(away).shares.reduce((a, b) => a + b, 0);
      biggestJump = Math.max(biggestJump, Math.abs(total - before));
      before = total;
    }
    expect(biggestJump).toBeLessThan(0.06);
    expect(look(80).shares.reduce((a, b) => a + b, 0)).toBe(1);
    expect(look(105).shares.reduce((a, b) => a + b, 0)).toBe(0);
  });

  it('keep the shadow of a landmark while it can fall into the picture', () => {
    const far = box();
    const { look } = onePart([
      { geometry: box(), until: 25, castsShadow: true },
      { geometry: far, until: 72, castsShadow: true },
      { geometry: far, until: Infinity, castsShadow: false },
    ]);
    for (const away of [10, 24, 27, 40, 70]) expect(look(away).shadow).toBe(true);
    expect(look(120).shadow).toBe(false);
  });
});
