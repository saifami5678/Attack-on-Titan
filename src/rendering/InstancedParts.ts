import {
  DynamicDrawUsage,
  Group,
  InstancedMesh,
  Sphere,
  Vector3,
  type BufferGeometry,
  type Frustum,
  type Material,
  type Matrix4,
} from 'three';
import type { WallHorizon } from './WallHorizon';

/** One thing that is repeated many times, with simpler shapes for further away. */
export interface PartKind {
  levels: {
    geometry: BufferGeometry;
    /** Metres up to which this shape is used. Beyond the last one the thing is not drawn. */
    until: number;
    castsShadow: boolean;
  }[];
}

export interface PlacedPart {
  kind: number;
  matrix: Matrix4;
}

/** Draws many copies of a few shapes, choosing a level of detail for each copy. */
export class InstancedParts {
  readonly group = new Group();
  private readonly meshes: InstancedMesh[][];
  private readonly centres: Vector3[];
  private readonly radii: number[];
  private readonly tops: number[];
  private readonly sphere = new Sphere();
  private shown = 0;

  constructor(
    private readonly kinds: readonly PartKind[],
    private readonly parts: readonly PlacedPart[],
    material: Material,
  ) {
    const counts = new Array<number>(kinds.length).fill(0);
    for (const { kind } of parts) counts[kind] += 1;
    this.meshes = kinds.map(({ levels }, kind) =>
      levels.map(({ geometry, castsShadow }) => {
        const mesh = new InstancedMesh(geometry, material, Math.max(1, counts[kind]));
        mesh.instanceMatrix.setUsage(DynamicDrawUsage);
        mesh.count = 0;
        mesh.frustumCulled = false;
        mesh.castShadow = castsShadow;
        mesh.receiveShadow = true;
        // Buildings hide much of what is behind them, so drawing them early saves work.
        mesh.renderOrder = -2;
        this.group.add(mesh);
        return mesh;
      }),
    );
    this.centres = [];
    this.radii = [];
    this.tops = [];
    const corner = new Vector3();
    for (const { kind, matrix } of parts) {
      const { geometry } = kinds[kind].levels[0];
      const sphere = geometry.boundingSphere ?? new Sphere(new Vector3(), 1);
      if (!geometry.boundingBox) geometry.computeBoundingBox();
      this.centres.push(sphere.center.clone().applyMatrix4(matrix));
      this.radii.push(sphere.radius);
      // Things people built stand upright, so the top of the shape is the top of the thing.
      this.tops.push(corner.copy(geometry.boundingBox?.max ?? sphere.center).applyMatrix4(matrix).y);
    }
  }

  get visible(): number {
    return this.shown;
  }

  /** @param shadowRange things this close also cast shadows into the picture from just outside it */
  update(frustum: Frustum, viewer: Vector3, zoom: number, shadowRange: number, horizon: WallHorizon): void {
    for (const levels of this.meshes) for (const mesh of levels) mesh.count = 0;
    this.shown = 0;
    for (let i = 0; i < this.parts.length; i += 1) {
      const centre = this.centres[i];
      const away = centre.distanceTo(viewer);
      const { kind, matrix } = this.parts[i];
      const distance = Math.max(0, away - this.radii[i] * 0.8) * zoom;
      const level = this.kinds[kind].levels.findIndex(({ until }) => distance < until);
      if (level < 0) continue;
      this.sphere.center.copy(centre);
      this.sphere.radius = this.radii[i] + (away < shadowRange * 1.6 ? this.radii[i] * 1.5 : 0);
      if (!frustum.intersectsSphere(this.sphere)) continue;
      if (horizon.hides(centre.x, centre.z, this.radii[i], this.tops[i])) continue;
      const mesh = this.meshes[kind][level];
      mesh.setMatrixAt(mesh.count, matrix);
      mesh.count += 1;
      this.shown += 1;
    }
    for (const levels of this.meshes) {
      for (const mesh of levels) {
        mesh.visible = mesh.count > 0;
        if (mesh.visible) mesh.instanceMatrix.needsUpdate = true;
      }
    }
  }

  dispose(): void {
    for (const levels of this.meshes) {
      for (const mesh of levels) {
        mesh.geometry.dispose();
        mesh.dispose();
      }
    }
  }
}
