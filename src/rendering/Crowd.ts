import {
  BufferAttribute,
  DataTexture,
  DynamicDrawUsage,
  FloatType,
  Frustum,
  Group,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Matrix4,
  Mesh,
  NearestFilter,
  RGBAFormat,
  Sphere,
  type Camera,
  type Texture,
  type Vector3,
} from 'three';
import { CLIP_FRAMES, ROWS_PER_CLIP, ROWS_PER_FIGURE } from '../people/Clips';
import { BONE_SLOTS } from '../people/CrowdPoses';
import type { FigureShape, Townsfolk } from '../people/Figures';
import { figureUrl } from '../people/Figures';
import { loadPicture } from '../people/HumanModel';
import type { Townsperson } from '../people/town/Population';
import { FIGURES } from '../people/town/Residents';
import { createCrowdMaterials, createCrowdUniforms, type CrowdMaterials } from './CrowdMaterial';
import type { QualityPreset } from './QualityPresets';
import type { WallHorizon } from './WallHorizon';
import type { WorldUniforms } from './WorldShading';

/** Shapes from most to fewest triangles; each is used up to this distance in metres, the last beyond. */
const LEVEL_DISTANCES = [12, 30, 75];
const LEVELS = 4;
/** The shape that casts the shadow of each level, or -1 for none. Shadows only show outlines. */
const SHADOW_LEVELS = [2, 2, 3, -1];
/** Levels below this move smoothly and have folds in their clothes. */
const SMOOTH_LEVELS = 2;

const smoothstep = (value: number): number => {
  const t = Math.min(1, Math.max(0, value));
  return t * t * (3 - 2 * t);
};

/** Keeps every movement of every figure, for the graphics chip to read. Each row is one moment. */
export function createPoseTexture(poses: Float32Array<ArrayBuffer>): DataTexture {
  const width = BONE_SLOTS * 3;
  const texture = new DataTexture(poses, width, poses.length / (width * 4), RGBAFormat, FloatType);
  texture.magFilter = NearestFilter;
  texture.minFilter = NearestFilter;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  return texture;
}

interface Level {
  mesh: Mesh<InstancedBufferGeometry>;
  place: InstancedBufferAttribute;
  clips: InstancedBufferAttribute;
  look: InstancedBufferAttribute;
  style: InstancedBufferAttribute;
  count: number;
}

interface FigureDrawing {
  materials: CrowdMaterials;
  pictures: Texture[];
  levels: Level[];
}

interface Seen {
  person: Townsperson;
  distance: number;
}

/**
 * Draws the townspeople. Each figure has a few shapes with fewer and fewer triangles; all
 * people who use the same shape of the same figure are drawn at once, and the graphics
 * chip moves their bones (see CrowdMaterial.ts).
 */
export class Crowd {
  readonly group = new Group();
  private readonly frustum = new Frustum();
  private readonly viewProjection = new Matrix4();
  private readonly bounds = new Sphere();
  private readonly seen: Seen[] = [];
  private drawn = 0;
  private detailed = 0;

  private constructor(
    private readonly figures: FigureDrawing[],
    private readonly preset: QualityPreset,
  ) {
    for (const figure of figures) for (const { mesh } of figure.levels) this.group.add(mesh);
  }

  /**
   * @param poses made by createPoseTexture from the same townsfolk
   * @param people how many people wear each figure
   */
  static async create(
    folk: Townsfolk,
    poses: DataTexture,
    world: WorldUniforms,
    preset: QualityPreset,
    people: readonly number[],
  ): Promise<Crowd> {
    const crowd = createCrowdUniforms();
    crowd.uPoses.value = poses;
    const { textureSize } = preset.crowd;
    const figures = await Promise.all(
      FIGURES.map(async (name, index) => {
        const shape = folk.shapes.find((candidate) => candidate.name === name);
        if (!shape) throw new Error(`The townspeople file has no figure called ${name}`);
        const firstRow = folk.shapes.indexOf(shape) * ROWS_PER_FIGURE;
        const [colour, detail] = await Promise.all([
          loadPicture(figureUrl(`${name}_colour.jpg`), textureSize, true, preset.anisotropy),
          loadPicture(figureUrl(`${name}_detail.jpg`), textureSize, false, preset.anisotropy),
        ]);
        const neck = shape.bones.find((bone) => bone.name === 'neck')?.at;
        if (!neck) throw new Error(`The figure ${name} has no neck`);
        const materials = createCrowdMaterials(world, crowd, { colour, detail, firstRow, neck });
        return { materials, pictures: [colour, detail], levels: createLevels(shape, materials, people[index] ?? 0, preset) };
      }),
    );
    return new Crowd(figures, preset);
  }

  /** People drawn in the last picture, and how many of them in detail. */
  get counts(): { drawn: number; detailed: number } {
    return { drawn: this.drawn, detailed: this.detailed };
  }

  /** Chooses who is drawn, and how, for the next picture. */
  update(people: readonly Townsperson[], camera: Camera, viewer: Vector3, horizon: WallHorizon | null): void {
    const { preset, seen, bounds } = this;
    const { detailed: mostDetailed, simple: mostSimple, distance: reach } = preset.crowd;
    this.viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.viewProjection);

    seen.length = 0;
    for (const person of people) {
      if (person.shown <= 0.002) continue;
      const distance = Math.hypot(person.x - viewer.x, person.y - viewer.y, person.z - viewer.z);
      if (distance > reach) continue;
      const { size } = person.resident.looks;
      bounds.center.set(person.x, person.y + 0.95 * size, person.z);
      bounds.radius = 1.45 * size;
      if (!this.frustum.intersectsSphere(bounds)) continue;
      if (horizon?.hides(person.x, person.z, 1.2, person.y + 2.7 * size)) continue;
      seen.push({ person, distance });
    }
    seen.sort((a, b) => a.distance - b.distance);

    for (const figure of this.figures) for (const level of figure.levels) level.count = 0;
    let detailed = 0;
    let simple = 0;
    for (const { person, distance } of seen) {
      let level = LEVEL_DISTANCES.findIndex((limit) => distance < limit);
      if (level < 0) level = LEVELS - 1;
      level = Math.max(level, preset.personDetail);
      if (level < SMOOTH_LEVELS && detailed >= mostDetailed) level = SMOOTH_LEVELS;
      if (level === SMOOTH_LEVELS && simple >= mostSimple) level = SMOOTH_LEVELS + 1;
      const { levels } = this.figures[person.resident.looks.figure];
      while (level < LEVELS - 1 && levels[level].count >= levels[level].place.count) level += 1;
      const target = levels[level];
      if (target.count >= target.place.count) continue;
      if (level < SMOOTH_LEVELS) detailed += 1;
      else if (level === SMOOTH_LEVELS) simple += 1;
      write(target, person);
    }
    for (const figure of this.figures) {
      for (const level of figure.levels) {
        const { mesh, count } = level;
        mesh.visible = count > 0;
        mesh.geometry.instanceCount = count;
        if (count === 0) continue;
        for (const attribute of [level.place, level.clips, level.look, level.style]) {
          attribute.clearUpdateRanges();
          attribute.addUpdateRange(0, count * 4);
          attribute.needsUpdate = true;
        }
      }
    }
    this.drawn = seen.length;
    this.detailed = detailed;
  }

  dispose(): void {
    for (const { materials, pictures, levels } of this.figures) {
      for (const { mesh } of levels) mesh.geometry.dispose();
      materials.near.dispose();
      materials.far.dispose();
      materials.shadow.dispose();
      for (const picture of pictures) picture.dispose();
    }
  }
}

/** One mesh per shape of a figure. They share the figure's points, and each keeps its own list of people. */
function createLevels(shape: FigureShape, materials: CrowdMaterials, people: number, preset: QualityPreset): Level[] {
  const shared = {
    position: new BufferAttribute(shape.positions, 3),
    // Four numbers each, of which the shader reads three. Without "normal" Three.js would shade flat.
    normal: new BufferAttribute(shape.normals, 4, true),
    aDetail: new BufferAttribute(shape.details, 4, true),
    aJoints: new BufferAttribute(shape.joints, 4),
    aShares: new BufferAttribute(shape.shares, 4, true),
  };
  const index = new BufferAttribute(shape.triangles, 1);
  const { detailed, simple } = preset.crowd;
  return shape.levels.map(({ start, count }, level) => {
    const room = Math.max(1, Math.min(people, level < SMOOTH_LEVELS ? detailed : level === SMOOTH_LEVELS ? simple : people));
    const geometry = new InstancedBufferGeometry();
    geometry.setIndex(index);
    for (const [name, attribute] of Object.entries(shared)) geometry.setAttribute(name, attribute);
    const perPerson = (name: string): InstancedBufferAttribute => {
      const attribute = new InstancedBufferAttribute(new Float32Array(room * 4), 4);
      attribute.setUsage(DynamicDrawUsage);
      geometry.setAttribute(name, attribute);
      return attribute;
    };
    const drawing = {
      place: perPerson('aPlace'),
      clips: perPerson('aClips'),
      look: perPerson('aLook'),
      style: perPerson('aStyle'),
    };
    geometry.setDrawRange(start, count);
    geometry.instanceCount = 0;
    const mesh = new Mesh(geometry, level < SMOOTH_LEVELS ? materials.near : materials.far);
    mesh.name = `${shape.name} ${level}`;
    mesh.frustumCulled = false;
    mesh.visible = false;
    mesh.receiveShadow = true;
    const shadow = shape.levels[SHADOW_LEVELS[level]];
    mesh.castShadow = shadow !== undefined;
    mesh.customDepthMaterial = materials.shadow;
    if (shadow) {
      mesh.onBeforeShadow = () => geometry.setDrawRange(shadow.start, shadow.count);
      mesh.onAfterShadow = () => geometry.setDrawRange(start, count);
    }
    return { mesh, ...drawing, count: 0 };
  });
}

function write(level: Level, person: Townsperson): void {
  const i = level.count * 4;
  level.count += 1;
  const { looks } = person.resident;
  const row = (clip: number, time: number): number => clip * ROWS_PER_CLIP + Math.min(0.9999, Math.max(0, time)) * CLIP_FRAMES;
  level.place.array.set([person.x, person.y, person.z, person.yaw], i);
  level.clips.array.set([row(person.now, person.nowTime), row(person.before, person.beforeTime), smoothstep(person.change), looks.size], i);
  level.look.array.set([person.headYaw, person.headPitch, person.slopeX, person.slopeZ], i);
  level.style.array.set([looks.top, looks.bottom, looks.hair, person.shown], i);
}
