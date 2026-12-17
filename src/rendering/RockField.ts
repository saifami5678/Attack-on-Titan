import {
  DynamicDrawUsage,
  Euler,
  Frustum,
  Group,
  InstancedMesh,
  Matrix4,
  MeshLambertMaterial,
  MeshStandardMaterial,
  Quaternion,
  Sphere,
  Vector3,
  type Camera,
  type IUniform,
} from 'three';
import { ROCK_STRIDE, ROCK_VARIANTS } from '../world/RockPlacement';
import { createRockGeometry } from '../world/RockShapes';
import type { QualityPreset } from './QualityPresets';
import { GROUND_TEXTURE_PARS, type MaterialTextures } from './TerrainMaterial';
import { applyWorldShading, replaceOnce, type WorldUniforms } from './WorldShading';

/** Subdivision levels from near to far, and the size-relative distance where each ends. */
const DETAIL_LEVELS = [
  { subdivisions: 11, until: 16 },
  { subdivisions: 4, until: 60 },
  { subdivisions: 1, until: Infinity },
] as const;

/** Rebuild the visible list when the camera moves or turns more than this. */
const MOVE_LIMIT = 0.8;
const TURN_LIMIT = 0.9998;

const ROCK_FUNCTIONS = /* glsl */ `
${GROUND_TEXTURE_PARS}
uniform sampler2D uSurface;
varying vec3 vRockPoint;
varying vec3 vRockNormal;
varying float vRockBase;
`;

/** The exact placement of one boulder; physics uses the same function. */
export function rockMatrix(rocks: Float32Array, index: number, out: Matrix4): Matrix4 {
  const o = index * ROCK_STRIDE;
  const rotation = new Quaternion().setFromEuler(
    new Euler(rocks[o + 5], rocks[o + 4], rocks[o + 6], 'YXZ'),
  );
  return out.compose(
    new Vector3(rocks[o], rocks[o + 1], rocks[o + 2]),
    rotation,
    new Vector3().setScalar(rocks[o + 3]),
  );
}

export class RockField {
  readonly group = new Group();
  /** meshes[variant][detail level] */
  private readonly meshes: InstancedMesh[][] = [];
  private readonly matrices: Matrix4[] = [];
  private readonly material: MeshStandardMaterial | MeshLambertMaterial;
  private readonly frustum = new Frustum();
  private readonly viewProjection = new Matrix4();
  private readonly sphere = new Sphere();
  private readonly lastPosition = new Vector3(Infinity, 0, 0);
  private readonly lastRotation = new Quaternion();
  private lastFieldOfView = 0;
  private visibleCount = 0;

  constructor(
    uniforms: WorldUniforms,
    textures: MaterialTextures,
    private readonly rocks: Float32Array,
    private readonly preset: QualityPreset,
  ) {
    const count = rocks.length / ROCK_STRIDE;
    const perVariant = new Array<number>(ROCK_VARIANTS).fill(0);
    for (let i = 0; i < count; i += 1) {
      this.matrices.push(rockMatrix(rocks, i, new Matrix4()));
      perVariant[rocks[i * ROCK_STRIDE + 7]] += 1;
    }
    this.material = this.createMaterial(uniforms, textures, preset.richGround);
    for (let variant = 0; variant < ROCK_VARIANTS; variant += 1) {
      this.meshes.push(
        DETAIL_LEVELS.map(({ subdivisions }, level) => {
          const mesh = new InstancedMesh(
            createRockGeometry(variant, subdivisions),
            this.material,
            Math.max(1, perVariant[variant]),
          );
          mesh.instanceMatrix.setUsage(DynamicDrawUsage);
          mesh.count = 0;
          mesh.frustumCulled = false;
          mesh.castShadow = level < 2;
          mesh.receiveShadow = true;
          this.group.add(mesh);
          return mesh;
        }),
      );
    }
  }

  get total(): number {
    return this.matrices.length;
  }

  get visible(): number {
    return this.visibleCount;
  }

  private createMaterial(
    uniforms: WorldUniforms,
    textures: MaterialTextures,
    rich: boolean,
  ): MeshStandardMaterial | MeshLambertMaterial {
    const material = rich ? new MeshStandardMaterial({ roughness: 0.9, metalness: 0 }) : new MeshLambertMaterial();
    material.name = 'Rock';
    const own: Record<string, IUniform> = {
      uGroundColour: { value: textures.colour },
      uGroundDetail: { value: textures.detail },
      uGroundTints: { value: textures.tints },
    };
    material.onBeforeCompile = (shader) => {
      applyWorldShading(shader, uniforms, { fragmentFunctions: ROCK_FUNCTIONS, airFromVertex: !rich });
      Object.assign(shader.uniforms, own);

      let vertex = shader.vertexShader;
      vertex = replaceOnce(
        vertex,
        '#include <common>',
        '#include <common>\nvarying vec3 vRockPoint;\nvarying vec3 vRockNormal;\nvarying float vRockBase;',
      );
      vertex = replaceOnce(
        vertex,
        '#include <begin_vertex>',
        /* glsl */ `#include <begin_vertex>
	// Measured in metres on the rock itself, so the texture is the same size on every rock.
	float rockSize = length( instanceMatrix[ 0 ].xyz );
	vRockPoint = position * rockSize + instanceMatrix[ 3 ].xyz * 0.37;
	vRockNormal = normal;
	vRockBase = position.y;`,
      );
      shader.vertexShader = vertex;

      let fragment = shader.fragmentShader;
      fragment = replaceOnce(
        fragment,
        '#include <map_fragment>',
        /* glsl */ `
	vec3 worldUp = transformNormalByInverseViewMatrix( normalize( vNormal ), viewMatrix );
	vec3 facing = pow( abs( normalize( vRockNormal ) ), vec3( 6.0 ) );
	facing /= facing.x + facing.y + facing.z;
	vec3 q = vRockPoint / 3.1;
	vec3 qx = dFdx( q );
	vec3 qy = dFdy( q );
	vec4 rockColour = vec4( 0.0 );
	vec4 rockDetail = vec4( 0.0 );
	float rockWeight = 0.0;
	if ( facing.x > 0.12 ) {
		rockColour += textureGrad( uGroundColour, vec3( q.zy, 3.0 ), qx.zy, qy.zy ) * facing.x;
		rockDetail += textureGrad( uGroundDetail, vec3( q.zy, 3.0 ), qx.zy, qy.zy ) * facing.x;
		rockWeight += facing.x;
	}
	if ( facing.y > 0.12 ) {
		rockColour += textureGrad( uGroundColour, vec3( q.xz, 3.0 ), qx.xz, qy.xz ) * facing.y;
		rockDetail += textureGrad( uGroundDetail, vec3( q.xz, 3.0 ), qx.xz, qy.xz ) * facing.y;
		rockWeight += facing.y;
	}
	if ( facing.z > 0.12 ) {
		rockColour += textureGrad( uGroundColour, vec3( q.xy, 3.0 ), qx.xy, qy.xy ) * facing.z;
		rockDetail += textureGrad( uGroundDetail, vec3( q.xy, 3.0 ), qx.xy, qy.xy ) * facing.z;
		rockWeight += facing.z;
	}
	rockColour /= rockWeight;
	rockDetail /= rockWeight;
	vec4 patches = texture2D( uNoise, vWorldPoint.xz / 9.0 + vWorldPoint.y * 0.05 );
	float lichen = smoothstep( 0.5, 0.72, patches.r ) * 0.5;
	float moss = smoothstep( 0.45, 0.95, worldUp.y + ( patches.g - 0.5 ) * 0.9 + ( rockColour.a - 0.5 ) * 0.3 ) * ( 1.0 - smoothstep( 600.0, 800.0, vWorldPoint.y ) );
	float snowCap = smoothstep( 0.45, 0.8, worldUp.y ) * smoothstep( 830.0, 990.0, vWorldPoint.y );
	vec3 stone = rockColour.rgb * uGroundTints[ 3 ] * ( 0.72 + patches.b * 0.4 );
	stone = mix( stone, stone * vec3( 1.12, 1.1, 0.82 ), lichen );
	stone = mix( stone, vec3( 0.075, 0.09, 0.028 ) * ( 0.6 + rockColour.a * 0.8 ), moss * 0.72 );
	stone = mix( stone, vec3( 0.78, 0.81, 0.86 ), snowCap );
	// Soil splashes and shade darken the part nearest the ground.
	float lift = smoothstep( -0.5, 0.35, vRockBase );
	diffuseColor.rgb = stone * mix( 0.62, 1.0, lift );`,
      );
      if (rich) {
        fragment = replaceOnce(
          fragment,
          '#include <roughnessmap_fragment>',
          'float roughnessFactor = clamp( rockDetail.z + moss * 0.2, 0.45, 1.0 );',
        );
      }
      fragment = replaceOnce(
        fragment,
        '#include <normal_fragment_begin>',
        /* glsl */ `
	vec2 rockLean = ( rockDetail.xy * 2.0 - 1.0 ) * ( 1.0 - moss * 0.5 );
	vec3 rockSide = normalize( cross( vec3( 0.0, 1.0, 0.03 ), worldUp ) );
	vec3 rockUpward = cross( worldUp, rockSide );
	vec3 bumped = normalize( worldUp + rockSide * rockLean.x + rockUpward * rockLean.y );
	vec3 normal = normalize( ( viewMatrix * vec4( bumped, 0.0 ) ).xyz );
	vec3 nonPerturbedNormal = normal;`,
      );
      fragment = replaceOnce(
        fragment,
        '#include <aomap_fragment>',
        /* glsl */ `
	float openness = rockDetail.w * mix( 0.45, 1.0, lift );
	reflectedLight.indirectDiffuse *= openness;
	reflectedLight.indirectSpecular *= openness;`,
      );
      shader.fragmentShader = fragment;
    };
    material.customProgramCacheKey = () => `rock-${rich ? 'rich' : 'plain'}`;
    return material;
  }

  /** Chooses which boulders to draw and how finely. */
  update(camera: Camera, viewer: Vector3, fieldOfView: number): void {
    const turned = Math.abs(this.lastRotation.dot(camera.quaternion));
    if (
      this.lastPosition.distanceToSquared(viewer) < MOVE_LIMIT * MOVE_LIMIT &&
      turned > TURN_LIMIT &&
      this.lastFieldOfView === fieldOfView
    ) {
      return;
    }
    this.lastPosition.copy(viewer);
    this.lastRotation.copy(camera.quaternion);
    this.lastFieldOfView = fieldOfView;

    this.viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.viewProjection);
    for (const levels of this.meshes) for (const mesh of levels) mesh.count = 0;

    // Zooming in makes distant rocks appear larger, so treat them as closer.
    const zoom = Math.tan((fieldOfView * Math.PI) / 360) / 0.7;
    const rocks = this.rocks;
    this.visibleCount = 0;
    for (let i = 0; i < this.matrices.length; i += 1) {
      const o = i * ROCK_STRIDE;
      const size = rocks[o + 3];
      this.sphere.center.set(rocks[o], rocks[o + 1], rocks[o + 2]);
      const distance = this.sphere.center.distanceTo(viewer) * zoom;
      if (distance > this.preset.rockDistance * Math.min(1, 0.25 + size * 0.5)) continue;
      // The margin keeps shadows of rocks just outside the picture.
      this.sphere.radius = size * 1.3 + (distance < this.preset.shadowRange ? 6 : 0.5);
      if (!this.frustum.intersectsSphere(this.sphere)) continue;
      const level = DETAIL_LEVELS.findIndex(({ until }) => distance / size < until);
      const mesh = this.meshes[rocks[o + 7]][level];
      mesh.setMatrixAt(mesh.count, this.matrices[i]);
      mesh.count += 1;
      this.visibleCount += 1;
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
    this.material.dispose();
  }
}
