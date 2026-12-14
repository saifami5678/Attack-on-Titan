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
  type Material,
} from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { Character } from './Characters';
import { HumanSkeleton, type RestBone } from './HumanSkeleton';

export interface HumanFiles {
  scene: Object3D;
  eyes: Vector3;
  height: number;
  colour: Texture;
  detail: Texture;
}

async function loadPicture(url: string, size: number, isColour: boolean, anisotropy: number): Promise<Texture> {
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

  constructor(
    files: HumanFiles,
    private readonly material: Material,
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
      mesh.material = material;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      // Bounds of the resting body say little about a swimming one, and it is nearly always in view.
      mesh.frustumCulled = false;
      this.root.add(mesh);
      mesh.bind(shared, new Matrix4());
    }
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
