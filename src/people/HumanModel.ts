import {
  Bone,
  LinearFilter,
  LinearMipmapLinearFilter,
  Matrix4,
  MeshBasicMaterial,
  Object3D,
  Quaternion,
  SRGBColorSpace,
  Skeleton,
  SkinnedMesh,
  Texture,
  Vector3,
  type BufferGeometry,
  type Material,
} from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { Character } from './Characters';
import { HumanSkeleton, type RestBone } from './HumanSkeleton';

/** Which shape casts the shadow. */
const SHADOW_DETAIL = 2;

export interface HumanFiles {
  scene: Object3D;
  eyes: Vector3;
  height: number;
  colour: Texture;
  detail: Texture;
}

export async function loadPicture(url: string, size: number, isColour: boolean, anisotropy: number): Promise<Texture> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Could not load ${url} (${response.status})`);
  const image = await createImageBitmap(await response.blob(), {
    resizeWidth: size,
    resizeHeight: size,
    resizeQuality: 'high',
    colorSpaceConversion: 'none',
    premultiplyAlpha: 'none',
  });
  const texture = new Texture(image);
  texture.flipY = false;
  if (isColour) texture.colorSpace = SRGBColorSpace;
  texture.magFilter = LinearFilter;
  texture.minFilter = LinearMipmapLinearFilter;
  texture.anisotropy = anisotropy;
  texture.needsUpdate = true;
  return texture;
}

/** One of several shapes with ever fewer triangles, stored one after another in a single list. */
export interface ShapeLevel {
  start: number;
  count: number;
}

/** Where each simpler shape begins in the list of triangles. */
export function readLevels(geometry: BufferGeometry): ShapeLevel[] {
  const levels = geometry.userData.levels as unknown;
  const valid = (level: Partial<ShapeLevel>): boolean => Number.isInteger(level.start) && Number.isInteger(level.count);
  if (Array.isArray(levels) && levels.length > 0 && levels.every(valid)) return levels as ShapeLevel[];
  throw new Error('The model file does not say where its simpler shapes begin');
}

function readPoint(value: unknown, what: string): Vector3 {
  if (Array.isArray(value) && value.length === 3 && value.every(Number.isFinite)) {
    return new Vector3().fromArray(value as number[]);
  }
  throw new Error(`The model file does not say where the ${what} are`);
}

/** @param pictureSize width of the pictures in pixels; smaller ones need less memory */
export async function loadHuman(character: Character, pictureSize: number, anisotropy: number): Promise<HumanFiles> {
  const url = (file: string): string => new URL(`assets/models/${file}`, document.baseURI).href;
  const [model, colour, detail] = await Promise.all([
    new GLTFLoader().loadAsync(url(`${character}.glb`)),
    loadPicture(url(`${character}_colour.jpg`), pictureSize, true, anisotropy),
    loadPicture(url(`${character}_detail.jpg`), pictureSize, false, anisotropy),
  ]);
  const { eyeLevel, height } = model.scene.userData as Record<string, unknown>;
  return {
    scene: model.scene,
    eyes: readPoint(eyeLevel, 'eyes'),
    height: typeof height === 'number' ? height : 1.75,
    colour,
    detail,
  };
}

/** A person that can be drawn: two meshes (head and body) that share one set of bones. */
export class HumanModel {
  /** Place this in the world. The body faces along its +Z. */
  readonly root = new Object3D();
  readonly skeleton: HumanSkeleton;
  private readonly bones: Bone[] = [];
  private readonly head: SkinnedMesh;
  private readonly body: SkinnedMesh;
  /** Leaves no mark in the picture, but the head still casts its shadow. */
  private readonly unseen = new MeshBasicMaterial({ colorWrite: false, depthWrite: false });
  private readonly inverse = new Quaternion();

  /**
   * @param detail which shape is drawn: 0 has every triangle, higher numbers have fewer
   */
  constructor(
    files: HumanFiles,
    private readonly material: Material,
    detail = 0,
  ) {
    const found = new Map<string, SkinnedMesh>();
    files.scene.updateMatrixWorld(true);
    files.scene.traverse((node) => {
      if (node instanceof SkinnedMesh) found.set(node.name, node);
      else if (node instanceof Bone) this.bones.push(node);
    });
    const head = found.get('drawn_head');
    const body = found.get('drawn_body');
    const hips = this.bones[0];
    if (!head || !body || !hips) throw new Error('The model file does not hold a head, a body and bones');
    this.head = head;
    this.body = body;

    const rest = this.bones.map((bone): RestBone => ({
      name: bone.name,
      parent: this.bones.indexOf(bone.parent as Bone),
      at: bone.getWorldPosition(new Vector3()),
    }));
    this.skeleton = new HumanSkeleton(rest, files.eyes);

    // Vertices name their bones by number, in the order the file lists them.
    const order = head.skeleton.bones.slice();
    const inverses = order.map((bone) => {
      const { at } = rest[this.bones.indexOf(bone)];
      return new Matrix4().makeTranslation(-at.x, -at.y, -at.z);
    });
    const shared = new Skeleton(order, inverses);
    this.root.add(hips);
    for (const mesh of [head, body]) {
      mesh.geometry = mesh.geometry.clone();
      this.chooseShapes(mesh, detail);
      mesh.material = material;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      // Bounds of the resting body say little about a swimming one, and it is nearly always in view.
      mesh.frustumCulled = false;
      this.root.add(mesh);
      mesh.bind(shared, new Matrix4());
    }
  }

  /** A shadow only shows the outline, so it is cast by a far simpler shape than the one in view. */
  private chooseShapes(mesh: SkinnedMesh, detail: number): void {
    const { geometry } = mesh;
    const levels = readLevels(geometry);
    const last = levels.length - 1;
    const seen = levels[Math.min(detail, last)];
    const shadow = levels[Math.min(Math.max(detail, SHADOW_DETAIL), last)];
    geometry.setDrawRange(seen.start, seen.count);
    mesh.onBeforeShadow = () => geometry.setDrawRange(shadow.start, shadow.count);
    mesh.onAfterShadow = () => geometry.setDrawRange(seen.start, seen.count);
  }

  /** Hangs something on a bone, so that it moves with it. */
  attach(boneName: string, object: Object3D): void {
    this.bones[this.skeleton.number(boneName)].add(object);
  }

  /**
   * How far the body reaches at one height while it rests, in its own directions. Arms are
   * left out: at rest they hang well away from the body.
   */
  outlineAt(height: number): { left: number; right: number; front: number; back: number } {
    const positions = this.body.geometry.getAttribute('position');
    const outline = { left: 0, right: 0, front: 0, back: 0 };
    for (let i = 0; i < positions.count; i += 1) {
      const x = positions.getX(i);
      if (Math.abs(positions.getY(i) - height) > 0.02 || Math.abs(x) > 0.25) continue;
      const z = positions.getZ(i);
      outline.left = Math.max(outline.left, x);
      outline.right = Math.min(outline.right, x);
      outline.front = Math.max(outline.front, z);
      outline.back = Math.min(outline.back, z);
    }
    return outline;
  }

  /** Hides the head from the viewer who looks out of it. */
  set showsHead(visible: boolean) {
    this.head.material = visible ? this.material : this.unseen;
  }

  /** Turns the drawn bones the way the skeleton is turned now. */
  applyPose(): void {
    const { turns, places, bones } = this.skeleton;
    this.bones[0].position.copy(places[0]);
    this.bones[0].quaternion.copy(turns[0]);
    for (let i = 1; i < bones.length; i += 1) {
      this.inverse.copy(turns[bones[i].parent]).invert();
      this.bones[i].quaternion.multiplyQuaternions(this.inverse, turns[i]);
    }
  }

  dispose(): void {
    this.head.geometry.dispose();
    this.body.geometry.dispose();
    this.head.skeleton.dispose();
    this.unseen.dispose();
  }
}
