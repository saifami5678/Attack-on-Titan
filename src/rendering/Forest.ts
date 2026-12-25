import {
  DynamicDrawUsage,
  Frustum,
  Group,
  InstancedMesh,
  Matrix4,
  Quaternion,
  Sphere,
  Vector3,
  Vector4,
  type BufferGeometry,
  type Camera,
  type DataArrayTexture,
  type MeshDepthMaterial,
  type MeshLambertMaterial,
  type WebGLRenderer,
} from 'three';
import type { TreeIndex } from '../world/TreeIndex';
import { createTreeGeometry } from '../world/TreeShapes';
import { TREE_KINDS, TREE_STRIDE } from '../world/landscape/ForestPlacement';
import type { QualityPreset } from './QualityPresets';
import { TreeImpostors } from './TreeImpostors';
import {
  createTreeDepthMaterial,
  createTreeMaterial,
  treeWidth,
  type TreeUniforms,
} from './TreeMaterial';
import { MOVE_LIMIT, TURN_LIMIT, viewRoom } from './ViewMargin';
import type { WallHorizon } from './WallHorizon';
import type { WorldUniforms } from './WorldShading';

/** Solid trees turn into flat pictures over the last part of their range. */
const FADE_SHARE = 0.16;
const UP = new Vector3(0, 1, 0);

/** The exact placement of one tree. */
export function treeMatrix(trees: Float32Array, index: number, out: Matrix4): Matrix4 {
  const o = index * TREE_STRIDE;
  const size = trees[o + 3];
  const width = size * treeWidth(trees[o + 4]);
  return out.compose(
    new Vector3(trees[o], trees[o + 1], trees[o + 2]),
    new Quaternion().setFromAxisAngle(UP, trees[o + 4]),
    new Vector3(width, size, width),
  );
}

/** Draws trees as solid shapes nearby and as flat pictures further away. */
export class Forest {
  readonly group = new Group();
  private readonly detailed: InstancedMesh[] = [];
  private readonly simple: InstancedMesh[] = [];
  private readonly shapes: BufferGeometry[] = [];
  private readonly materials: MeshLambertMaterial[];
  private readonly depthMaterial: MeshDepthMaterial;
  private readonly impostors: TreeImpostors;
  private readonly own: TreeUniforms;
  private readonly frustum = new Frustum();
  private readonly viewProjection = new Matrix4();
  private readonly sphere = new Sphere();
  private readonly matrix = new Matrix4();
  private readonly lastPosition = new Vector3(Infinity, 0, 0);
  private readonly lastRotation = new Quaternion();
  private lastZoom = 0;
  private solidCount = 0;

  constructor(
    uniforms: WorldUniforms,
    texture: DataArrayTexture,
    private readonly index: TreeIndex,
    private readonly preset: QualityPreset,
  ) {
    uniforms.uTreeReach.value = preset.treeDistance;
    const solid = preset.solidTreeDistance;
    this.own = {
      uTreePictures: { value: texture },
      uTreeFade: { value: new Vector4(solid * (1 - FADE_SHARE), solid, 1, 0) },
    };
    this.materials = [
      createTreeMaterial(uniforms, this.own, false, preset.simpleLeaves),
      createTreeMaterial(uniforms, this.own, true, preset.simpleLeaves),
    ];
    this.depthMaterial = createTreeDepthMaterial(uniforms, this.own);

    const room = (radius: number): number => Math.ceil((Math.PI * radius * radius) / 45 + 20);
    for (let kind = 0; kind < TREE_KINDS; kind += 1) {
      const near = createTreeGeometry(kind, true);
      this.shapes.push(near);
      this.detailed.push(this.createMesh(near, 0, room(preset.detailedTreeDistance)));
      this.simple.push(this.createMesh(createTreeGeometry(kind, false), 1, room(solid)));
    }
    this.impostors = new TreeImpostors(uniforms, this.own, this.shapes, index.trees, preset);
    this.group.add(this.impostors.group);
  }

  private createMesh(geometry: BufferGeometry, level: 0 | 1, capacity: number): InstancedMesh {
    const mesh = new InstancedMesh(geometry, this.materials[level], capacity);
    mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    mesh.count = 0;
    mesh.frustumCulled = false;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.customDepthMaterial = this.depthMaterial;
    // Trees hide much of what is behind them, so drawing them early saves work.
    mesh.renderOrder = -1.5 + level * 0.1;
    this.group.add(mesh);
    return mesh;
  }

  get counts(): { solid: number; total: number } {
    return { solid: this.solidCount, total: this.index.count };
  }

  /** Call just before drawing. Only the first call does anything. */
  prepare(renderer: WebGLRenderer): void {
    this.impostors.prepare(renderer);
  }

  update(camera: Camera, viewer: Vector3, zoom: number, horizon: WallHorizon): void {
    const turned = Math.abs(this.lastRotation.dot(camera.quaternion));
    if (
      this.lastPosition.distanceToSquared(viewer) < MOVE_LIMIT * MOVE_LIMIT &&
      turned > TURN_LIMIT &&
      Math.abs(this.lastZoom - zoom) < 0.001
    ) {
      return;
    }
    this.lastPosition.copy(viewer);
    this.lastRotation.copy(camera.quaternion);
    this.lastZoom = zoom;
    this.own.uTreeFade.value.z = zoom;

    this.impostors.update(camera, viewer, horizon);
    this.viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.viewProjection);
    for (const mesh of [...this.detailed, ...this.simple]) mesh.count = 0;

    const { trees } = this.index;
    const { detailedTreeDistance, solidTreeDistance, shadowRange } = this.preset;
    // Zooming in makes trees look closer, so they must be solid further out.
    const reach = Math.min(solidTreeDistance / Math.max(zoom, 0.01), solidTreeDistance * 3);
    const visible: { tree: number; distance: number }[] = [];
    this.index.forEachNear(viewer.x, viewer.z, reach, (tree, flat) => {
      const o = tree * TREE_STRIDE;
      const size = trees[o + 3];
      const distance = Math.hypot(flat, trees[o + 1] - viewer.y) * zoom;
      if (distance > solidTreeDistance) return;
      this.sphere.center.set(trees[o], trees[o + 1] + 9 * size, trees[o + 2]);
      // The margin keeps shadows of trees just outside the picture.
      this.sphere.radius = 11 * size + (flat < shadowRange ? 14 : 0) + viewRoom(flat);
      if (horizon.hides(trees[o], trees[o + 2], 8 * size, trees[o + 1] + 24 * size)) return;
      if (this.frustum.intersectsSphere(this.sphere)) visible.push({ tree, distance });
    });
    // Nearest first: whatever they hide then costs nothing to draw.
    visible.sort((a, b) => a.distance - b.distance);
    for (const { tree, distance } of visible) {
      const kind = trees[tree * TREE_STRIDE + 5];
      const mesh = (distance < detailedTreeDistance ? this.detailed : this.simple)[kind];
      if (mesh.count >= mesh.instanceMatrix.count) continue;
      mesh.setMatrixAt(mesh.count, treeMatrix(trees, tree, this.matrix));
      mesh.count += 1;
    }
    this.solidCount = visible.length;
    for (const mesh of [...this.detailed, ...this.simple]) {
      mesh.visible = mesh.count > 0;
      if (mesh.visible) mesh.instanceMatrix.needsUpdate = true;
    }
  }

  dispose(): void {
    for (const mesh of [...this.detailed, ...this.simple]) {
      mesh.geometry.dispose();
      mesh.dispose();
    }
    for (const material of this.materials) material.dispose();
    this.depthMaterial.dispose();
    this.impostors.dispose();
  }
}
