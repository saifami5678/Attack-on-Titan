import {
  DynamicDrawUsage,
  Group,
  InstancedBufferAttribute,
  InstancedMesh,
  Sphere,
  Vector3,
  type BufferGeometry,
  type Frustum,
  type Material,
  type Matrix4,
} from 'three';
import { viewRoom } from './ViewMargin';
import type { WallHorizon } from './WallHorizon';

/** One thing that is repeated many times, with simpler shapes for further away. */
export interface PartKind {
  levels: {
    geometry: BufferGeometry;
    /** Metres up to which this shape is used. Beyond the last one the thing is not drawn. */
    until: number;
    castsShadow: boolean;
    /** Turns into the next shape at once instead of gradually, because from there the two look alike. */
    sudden?: boolean;
  }[];
}

export interface PlacedPart {
  kind: number;
  matrix: Matrix4;
}

/**
 * Where two different shapes meet, both are drawn for a stretch on either side of the
 * meeting point, each in a complementary share of the pixels, so that one turns into the
 * other instead of popping: this share of the distance, but at least FADE_LEAST metres.
 * A last shape that ends at some distance fades out the same way.
 */
const FADE_SHARE = 0.1;
const FADE_LEAST = 3;

interface LevelDrawing {
  solid: InstancedMesh;
  /** Copies that are changing shape, with how much of each is drawn; null if this shape never changes gradually. */
  fading: InstancedMesh | null;
  fade: InstancedBufferAttribute | null;
}

/** Draws many copies of a few shapes, choosing a level of detail for each copy. */
export class InstancedParts {
  readonly group = new Group();
  private readonly drawings: LevelDrawing[][];
  /** Per kind and level: half the stretch over which the shape turns into the next one; 0 for none. */
  private readonly bands: number[][];
  private readonly centres: Vector3[];
  private readonly radii: number[];
  private readonly tops: number[];
  private readonly sphere = new Sphere();
  /**
   * One copy for changing shape stays in the scene even when empty: Three.js prepares the
   * shaders only of things that are shown, and this one must be ready behind the menu, or
   * the first change of shape would stall the picture.
   */
  private primer: InstancedMesh | null = null;
  private shown = 0;
  /** Copies drawn with the first shape at the last update, by their number in `parts`. */
  private finest: number[] = [];

  /** @param fadingMaterial the same look, drawing only the share of pixels that `aFade` asks for */
  constructor(
    private readonly kinds: readonly PartKind[],
    private readonly parts: readonly PlacedPart[],
    material: Material,
    fadingMaterial: Material,
  ) {
    const counts = new Array<number>(kinds.length).fill(0);
    for (const { kind } of parts) counts[kind] += 1;
    this.bands = kinds.map(({ levels }) =>
      levels.map(({ until, geometry }, level) => {
        const next = levels[level + 1];
        if (!Number.isFinite(until) || next?.geometry === geometry || levels[level].sudden) return 0;
        return Math.max(FADE_LEAST, until * FADE_SHARE);
      }),
    );
    this.drawings = kinds.map(({ levels }, kind) => {
      const capacity = Math.max(1, counts[kind]);
      const changing = new Set<BufferGeometry>();
      return levels.map(({ geometry, castsShadow }, level) => {
        const solid = this.createMesh(geometry, material, capacity, castsShadow);
        const fadesIn = level > 0 && this.bands[kind][level - 1] > 0;
        if (!fadesIn && this.bands[kind][level] === 0) return { solid, fading: null, fade: null };
        // The share drawn is kept with the shape, so two levels that change may not share one.
        if (changing.has(geometry)) throw new Error('Two levels that change gradually share one shape');
        changing.add(geometry);
        const fade = new InstancedBufferAttribute(new Float32Array(capacity), 1);
        fade.setUsage(DynamicDrawUsage);
        geometry.setAttribute('aFade', fade);
        const fading = this.createMesh(geometry, fadingMaterial, capacity, castsShadow);
        this.primer ??= fading;
        return { solid, fading, fade };
      });
    });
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

  private createMesh(geometry: BufferGeometry, material: Material, capacity: number, castsShadow: boolean): InstancedMesh {
    const mesh = new InstancedMesh(geometry, material, capacity);
    mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    mesh.count = 0;
    mesh.frustumCulled = false;
    mesh.castShadow = castsShadow;
    mesh.receiveShadow = true;
    // Buildings hide much of what is behind them, so drawing them early saves work.
    mesh.renderOrder = -2;
    this.group.add(mesh);
    return mesh;
  }

  get visible(): number {
    return this.shown;
  }

  /** Copies drawn with the first shape, by their number in the list given at the start. */
  get drawnFinest(): readonly number[] {
    return this.finest;
  }

  /**
   * @param shadowRange things this close also cast shadows into the picture from just outside it
   * @param keepFinest copies drawn with the first shape wherever they are, if seen at all
   */
  update(
    frustum: Frustum,
    viewer: Vector3,
    zoom: number,
    shadowRange: number,
    horizon: WallHorizon,
    keepFinest?: ReadonlySet<number>,
  ): void {
    for (const levels of this.drawings) {
      for (const { solid, fading } of levels) {
        solid.count = 0;
        if (fading) fading.count = 0;
      }
    }
    this.shown = 0;
    this.finest = [];
    for (let i = 0; i < this.parts.length; i += 1) {
      const centre = this.centres[i];
      const away = centre.distanceTo(viewer);
      const { kind, matrix } = this.parts[i];
      const distance = Math.max(0, away - this.radii[i] * 0.8) * zoom;
      const { levels } = this.kinds[kind];
      const bands = this.bands[kind];
      const kept = keepFinest?.has(i) ?? false;
      const level = kept ? 0 : levels.findIndex(({ until }, k) => distance < until + bands[k]);
      if (level < 0) continue;
      this.sphere.center.copy(centre);
      this.sphere.radius = this.radii[i] + (away < shadowRange * 1.6 ? this.radii[i] * 1.5 : 0) + viewRoom(away);
      if (!frustum.intersectsSphere(this.sphere)) continue;
      if (horizon.hides(centre.x, centre.z, this.radii[i], this.tops[i])) continue;
      const drawings = this.drawings[kind];
      const band = bands[level];
      const until = levels[level].until;
      if (level === 0) this.finest.push(i);
      if (band > 0 && distance > until - band && !kept) {
        // Changing shape: this level keeps a falling share of the pixels, the next one the rest.
        const share = Math.min(0.999, Math.max(0.001, (until + band - distance) / (2 * band)));
        this.place(drawings[level], matrix, share);
        if (level + 1 < drawings.length) this.place(drawings[level + 1], matrix, -share);
      } else {
        this.place(drawings[level], matrix, null);
      }
      this.shown += 1;
    }
    for (const levels of this.drawings) {
      for (const { solid, fading, fade } of levels) {
        solid.visible = solid.count > 0;
        if (solid.visible) solid.instanceMatrix.needsUpdate = true;
        if (!fading || !fade) continue;
        fading.visible = fading.count > 0 || fading === this.primer;
        if (fading.count === 0) continue;
        fading.instanceMatrix.needsUpdate = true;
        fade.needsUpdate = true;
      }
    }
  }

  /** @param share of the pixels to draw (see StructureMaterial's `aFade`), or null for all */
  private place(drawing: LevelDrawing, matrix: Matrix4, share: number | null): void {
    const { solid, fading, fade } = drawing;
    if (share === null || !fading || !fade) {
      solid.setMatrixAt(solid.count, matrix);
      solid.count += 1;
      return;
    }
    fading.setMatrixAt(fading.count, matrix);
    fade.setX(fading.count, share);
    fading.count += 1;
  }

  dispose(): void {
    for (const levels of this.drawings) {
      for (const { solid, fading } of levels) {
        solid.geometry.dispose();
        solid.dispose();
        fading?.dispose();
      }
    }
  }
}
