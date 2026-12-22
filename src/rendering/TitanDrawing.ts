import {
  BufferAttribute,
  DoubleSide,
  DynamicDrawUsage,
  Frustum,
  Group,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Matrix4,
  Mesh,
  MeshDepthMaterial,
  MeshLambertMaterial,
  MeshStandardMaterial,
  RGBADepthPacking,
  Sphere,
  type Camera,
  type DataTexture,
  type IUniform,
  type Material,
  type Vector3,
} from 'three';
import { CLIP_FRAMES, FALL_LYING, ROWS_PER_CLIP, ROWS_PER_TITAN, TITAN_CLIP } from '../people/Clips';
import type { FigureShape } from '../people/Figures';
import { MOST_TITANS, TITAN_COLOURS, type Titan } from '../titans/TitanSystem';
import { FADE, POSE_FUNCTIONS, createCrowdUniforms, poseDefines, type CrowdUniforms } from './CrowdMaterial';
import type { QualityPreset } from './QualityPresets';
import type { WallHorizon } from './WallHorizon';
import { applyWorldShading, replaceOnce, type WorldUniforms } from './WorldShading';

/**
 * Each shape is used while a Titan looks no bigger than a person would at this many metres,
 * so a Titan ten metres tall keeps its finest shape five times further away. The last
 * shape is used beyond.
 */
const LEVEL_DISTANCES = [9, 24, 70];
const LEVELS = 4;
/** The shape that casts the shadow of each level. */
const SHADOW_LEVELS = [2, 2, 3, 3];
/** Levels below this move smoothly. */
const SMOOTH_LEVELS = 2;
/** At most this many Titans are drawn with the finest shape at once. */
const FINEST = 2;
/** Titans further away than this are lost in the haze. */
const FURTHEST = 3200;

const smoothstep = (value: number): number => {
  const t = Math.min(1, Math.max(0, value));
  return t * t * (3 - 2 * t);
};

/**
 * Where the middle of a Titan's body is, as shares of its height above and ahead of its
 * feet, and how far the body reaches from there. It moves forwards and down as the Titan
 * falls on its face.
 * @param fallen how far the falling movement has come, 0 to 1, or 0 for one that stands
 */
export function bodyBounds(fallen: number): { up: number; ahead: number; reach: number } {
  const lying = smoothstep(fallen / FALL_LYING);
  return { up: 0.5 - 0.3 * lying, ahead: 0.15 * lying, reach: 0.62 + 0.03 * lying };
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
  materials: Material[];
  levels: Level[];
}

/** Seen by the vertex shader: per Titan, the colour of its skin. */
const COLOUR_VERTEX = /* glsl */ `
varying vec3 vSkin;
varying float vStuff;
`;

const COLOUR_FRAGMENT = /* glsl */ `
varying vec3 vSkin;
varying float vStuff;
varying float vShown;
`;

/**
 * Draws the Titans with the same baked movements and shader skinning as the townspeople
 * (see Crowd.ts and CrowdMaterial.ts). Their skin is smooth and a little glossy, like a
 * mannequin's; the eyes are dark and glassy.
 */
export class TitanDrawing {
  readonly group = new Group();
  private readonly frustum = new Frustum();
  private readonly viewProjection = new Matrix4();
  private readonly bounds = new Sphere();
  private readonly seen: { titan: Titan; distance: number }[] = [];
  private drawn = 0;

  constructor(
    shapes: readonly FigureShape[],
    poses: DataTexture,
    world: WorldUniforms,
    private readonly preset: QualityPreset,
  ) {
    const crowd = createCrowdUniforms();
    crowd.uPoses.value = poses;
    this.figures = shapes.map((shape, index) => {
      const neck = shape.bones.find((bone) => bone.name === 'neck')?.at;
      if (!neck) throw new Error(`The Titan ${shape.name} has no neck`);
      const own = { uFirstRow: { value: index * ROWS_PER_TITAN }, uNeck: { value: neck.clone() } };
      const near = createSkinMaterial(world, crowd, own, true, preset.richGround);
      const far = createSkinMaterial(world, crowd, own, false, false);
      const shadow = createShadowMaterial(crowd, own);
      return { materials: [near, far, shadow], levels: createLevels(shape, near, far, shadow) };
    });
    for (const figure of this.figures) for (const { mesh } of figure.levels) this.group.add(mesh);
  }

  private readonly figures: FigureDrawing[];

  /** Titans drawn in the last picture. */
  get count(): number {
    return this.drawn;
  }

  /** Chooses which Titans are drawn, and how, for the next picture. */
  update(titans: readonly Titan[], camera: Camera, viewer: Vector3, horizon: WallHorizon | null): void {
    const { seen, bounds } = this;
    this.viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.viewProjection);
    seen.length = 0;
    for (const titan of titans) {
      if (!titan.active || titan.shown <= 0.002) continue;
      const distance = Math.hypot(titan.x - viewer.x, titan.y + titan.height / 2 - viewer.y, titan.z - viewer.z);
      if (distance > FURTHEST) continue;
      const { up, ahead, reach } = bodyBounds(titan.now === TITAN_CLIP.fall ? titan.nowTime : 0);
      bounds.center.set(
        titan.x - Math.sin(titan.yaw) * ahead * titan.height,
        titan.y + up * titan.height,
        titan.z - Math.cos(titan.yaw) * ahead * titan.height,
      );
      bounds.radius = reach * titan.height + 1;
      if (!this.frustum.intersectsSphere(bounds)) continue;
      if (horizon?.hides(titan.x, titan.z, 0.3 * titan.height, titan.y + titan.height)) continue;
      seen.push({ titan, distance });
    }
    seen.sort((a, b) => a.distance - b.distance);

    for (const figure of this.figures) for (const level of figure.levels) level.count = 0;
    let finest = 0;
    for (const { titan, distance } of seen) {
      let level = LEVEL_DISTANCES.findIndex((limit) => distance / titan.size < limit);
      if (level < 0) level = LEVELS - 1;
      level = Math.max(level, this.preset.personDetail);
      if (level === 0 && finest >= FINEST) level = 1;
      if (level === 0) finest += 1;
      write(this.figures[titan.figure].levels[level], titan);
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
  }

  dispose(): void {
    for (const { materials, levels } of this.figures) {
      for (const { mesh } of levels) mesh.geometry.dispose();
      for (const material of materials) material.dispose();
    }
  }
}

function createLevels(shape: FigureShape, near: Material, far: Material, shadow: MeshDepthMaterial): Level[] {
  const shared = {
    position: new BufferAttribute(shape.positions, 3),
    normal: new BufferAttribute(shape.normals, 4, true),
    aDetail: new BufferAttribute(shape.details, 4, true),
    aJoints: new BufferAttribute(shape.joints, 4),
    aShares: new BufferAttribute(shape.shares, 4, true),
  };
  const index = new BufferAttribute(shape.triangles, 1);
  return shape.levels.map(({ start, count }, level) => {
    const geometry = new InstancedBufferGeometry();
    geometry.setIndex(index);
    for (const [name, attribute] of Object.entries(shared)) geometry.setAttribute(name, attribute);
    const perTitan = (name: string): InstancedBufferAttribute => {
      const attribute = new InstancedBufferAttribute(new Float32Array(MOST_TITANS * 4), 4);
      attribute.setUsage(DynamicDrawUsage);
      geometry.setAttribute(name, attribute);
      return attribute;
    };
    const drawing = { place: perTitan('aPlace'), clips: perTitan('aClips'), look: perTitan('aLook'), style: perTitan('aStyle') };
    geometry.setDrawRange(start, count);
    geometry.instanceCount = 0;
    const mesh = new Mesh(geometry, level < SMOOTH_LEVELS ? near : far);
    mesh.name = `Titan ${shape.name} ${level}`;
    mesh.frustumCulled = false;
    mesh.visible = false;
    mesh.receiveShadow = true;
    mesh.castShadow = true;
    mesh.customDepthMaterial = shadow;
    const outline = shape.levels[SHADOW_LEVELS[level]];
    mesh.onBeforeShadow = () => geometry.setDrawRange(outline.start, outline.count);
    mesh.onAfterShadow = () => geometry.setDrawRange(start, count);
    return { mesh, ...drawing, count: 0 };
  });
}

function write(level: Level, titan: Titan): void {
  const i = level.count * 4;
  level.count += 1;
  const row = (clip: number, time: number): number => clip * ROWS_PER_CLIP + Math.min(0.9999, Math.max(0, time)) * CLIP_FRAMES;
  const [r, g, b] = TITAN_COLOURS[titan.colour];
  level.place.array.set([titan.x, titan.y, titan.z, titan.yaw], i);
  level.clips.array.set([row(titan.now, titan.nowTime), row(titan.before, titan.beforeTime), smoothstep(titan.change), titan.size], i);
  level.look.array.set([titan.headYaw, titan.headPitch, titan.slopeX, titan.slopeZ], i);
  level.style.array.set([r, g, b, titan.shown], i);
}

/** Surfaces as numbered by tools/build-titans.mjs: skin 0, eye 4. */
function createSkinMaterial(
  world: WorldUniforms,
  crowd: CrowdUniforms,
  own: Record<string, IUniform>,
  close: boolean,
  glossy: boolean,
): MeshStandardMaterial | MeshLambertMaterial {
  const material = glossy
    ? new MeshStandardMaterial({ roughness: 0.45, metalness: 0, side: DoubleSide })
    : new MeshLambertMaterial({ side: DoubleSide });
  material.name = close ? 'Titan' : 'Distant Titan';
  material.defines = poseDefines(close);
  material.onBeforeCompile = (shader) => {
    applyWorldShading(shader, world, { fragmentFunctions: COLOUR_FRAGMENT, airFromVertex: true });
    Object.assign(shader.uniforms, crowd, own);
    let vertex = shader.vertexShader;
    vertex = replaceOnce(vertex, '#include <common>', `#include <common>\n${POSE_FUNCTIONS}\n${COLOUR_VERTEX}`);
    vertex = replaceOnce(
      vertex,
      '#include <beginnormal_vertex>',
      /* glsl */ `vec3 crowdPoint;
	vec3 objectNormal;
	crowdPose( crowdPoint, objectNormal );
	vSkin = aStyle.rgb;
	vStuff = aDetail.z * 65535.0;`,
    );
    vertex = replaceOnce(vertex, '#include <begin_vertex>', 'vec3 transformed = crowdPoint;');
    shader.vertexShader = vertex;

    let fragment = shader.fragmentShader;
    fragment = replaceOnce(
      fragment,
      '#include <map_fragment>',
      /* glsl */ `${FADE}
	bool eye = abs( floor( vStuff + 0.5 ) - 4.0 ) < 0.5;
	diffuseColor.rgb = eye ? vec3( 0.025, 0.022, 0.02 ) : vSkin;`,
    );
    if (glossy) {
      fragment = replaceOnce(fragment, '#include <roughnessmap_fragment>', 'float roughnessFactor = eye ? 0.08 : 0.42;');
    }
    fragment = replaceOnce(
      fragment,
      '#include <normal_fragment_begin>',
      /* glsl */ `
	vec3 normal = normalize( vNormal ) * ( gl_FrontFacing ? 1.0 : -1.0 );
	vec3 nonPerturbedNormal = normal;`,
    );
    fragment = replaceOnce(
      fragment,
      '#include <aomap_fragment>',
      'reflectedLight.indirectDiffuse += diffuseColor.rgb * ( lampLight( vWorldPoint, 1.0 ) + streetBounce( 0.5 ) );',
    );
    shader.fragmentShader = fragment;
  };
  material.customProgramCacheKey = () => `titan-${close ? 'near' : 'far'}-${glossy ? 'glossy' : 'matt'}`;
  return material;
}

function createShadowMaterial(crowd: CrowdUniforms, own: Record<string, IUniform>): MeshDepthMaterial {
  const material = new MeshDepthMaterial({ depthPacking: RGBADepthPacking, side: DoubleSide });
  material.name = 'Titan shadow';
  material.defines = poseDefines(false);
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, crowd, own);
    shader.vertexShader = replaceOnce(shader.vertexShader, '#include <common>', `#include <common>\n${POSE_FUNCTIONS}`);
    shader.vertexShader = replaceOnce(
      shader.vertexShader,
      '#include <begin_vertex>',
      'vec3 transformed;\n\tvec3 crowdFacing;\n\tcrowdPose( transformed, crowdFacing );',
    );
    shader.fragmentShader = replaceOnce(shader.fragmentShader, '#include <common>', '#include <common>\nvarying float vShown;');
    shader.fragmentShader = replaceOnce(
      shader.fragmentShader,
      '#include <clipping_planes_fragment>',
      `#include <clipping_planes_fragment>${FADE}`,
    );
  };
  material.customProgramCacheKey = () => 'titan-shadow';
  return material;
}
