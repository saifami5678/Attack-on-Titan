import {
  BufferAttribute,
  BufferGeometry,
  ConeGeometry,
  LineBasicMaterial,
  LineSegments,
  Mesh,
  MeshStandardMaterial,
  Object3D,
  Vector3,
} from 'three';
import type { Hook } from '../player/GrappleGear';

const UP = new Vector3(0, 1, 0);

/**
 * The wires and hook heads of the grapple gear. A wire is drawn as a line, which stays one
 * pixel wide however far away it is, so that it never flickers in and out of view.
 */
export class GearDrawing {
  readonly group = new Object3D();
  private readonly lineMaterial = new LineBasicMaterial({ color: 0x3a3c3e });
  private readonly headMaterial = new MeshStandardMaterial({ color: 0x55595d, roughness: 0.4, metalness: 0.7 });
  private readonly headShape = new ConeGeometry(0.035, 0.13, 8);
  private readonly wires: { line: LineSegments; points: BufferAttribute; head: Mesh }[];
  private readonly direction = new Vector3();

  constructor() {
    this.group.name = 'grapple gear wires';
    this.wires = [0, 1].map(() => {
      const points = new BufferAttribute(new Float32Array(6), 3);
      const geometry = new BufferGeometry();
      geometry.setAttribute('position', points);
      const line = new LineSegments(geometry, this.lineMaterial);
      // The wire moves every frame and is mostly near the viewer; bounds would only cost time.
      line.frustumCulled = false;
      const head = new Mesh(this.headShape, this.headMaterial);
      line.visible = false;
      head.visible = false;
      this.group.add(line, head);
      return { line, points, head };
    });
  }

  /**
   * @param reels where each wire leaves its reel on the drawn body, or null when there is no body
   */
  update(hooks: readonly Hook[], reels: readonly (Vector3 | null)[]): void {
    hooks.forEach((hook, i) => {
      const { line, points, head } = this.wires[i];
      const reel = reels[i];
      const shown = hook.state !== 'stowed' && reel !== null;
      line.visible = shown;
      head.visible = shown;
      if (!shown || !reel) return;
      points.setXYZ(0, reel.x, reel.y, reel.z);
      points.setXYZ(1, hook.head.x, hook.head.y, hook.head.z);
      points.needsUpdate = true;
      head.position.copy(hook.head);
      const direction = this.direction.subVectors(hook.head, reel);
      if (direction.lengthSq() > 1e-6) head.quaternion.setFromUnitVectors(UP, direction.normalize());
    });
  }

  dispose(): void {
    this.group.removeFromParent();
    for (const { line } of this.wires) line.geometry.dispose();
    this.lineMaterial.dispose();
    this.headMaterial.dispose();
    this.headShape.dispose();
  }
}
