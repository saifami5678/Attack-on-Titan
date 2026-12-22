import {
  Box3,
  DoubleSide,
  DynamicDrawUsage,
  Float32BufferAttribute,
  Frustum,
  Group,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Matrix4,
  Mesh,
  MeshLambertMaterial,
  RGBADepthPacking,
  MeshDepthMaterial,
  Sphere,
  Vector3,
  Vector4,
  type Camera,
  type IUniform,
} from 'three';
import type { PlacedHouse } from '../world/HousePlaces';
import { HOUSE_TYPES } from '../world/landscape/HouseTypes';
import { sampleHeight } from '../world/TerrainGenerator';
import { GROUND_LIMITS } from '../world/GroundRules';
import { SeededRandom } from '../world/WorldSeed';
import type { QualityPreset } from './QualityPresets';
import {
  CLOUD_FUNCTIONS,
  GROUND_FUNCTIONS,
  HEIGHT_FUNCTIONS,
  SUNLIGHT_FUNCTIONS,
  applyWorldShading,
  replaceOnce,
  type WorldUniforms,
} from './WorldShading';

/** Grass is drawn in square patches of this many metres. */
const PATCH_SIZE = 7;
/** Within this distance blades get extra bend points and full density. */
const DETAIL_DISTANCE = 10;
const BLADES_PER_TUFT = 7;
/** Metres. */
const TUFT_RADIUS = 0.13;
/** The far patches keep one blade in this many, drawn wider to compensate. */
const FAR_THINNING = 3;
/** Houses near the viewer on whose floors no grass grows: only there can one see inside. */
export const ROOM_SLOTS = 6;

/**
 * Builds one patch of blades. Only the shape is stored; the graphics chip finds the
 * ground height and colour for each blade itself, so a few patches can be reused to
 * cover any amount of land.
 */
function buildPatch(bladeCount: number, segments: number): InstancedBufferGeometry {
  const random = new SeededRandom(90210);
  const roots: number[] = [];
  const shapes: number[] = [];
  const indices: number[] = [];
  let tuftX = 0;
  let tuftZ = 0;
  let tuftChance = 0;
  let tuftTall = 0;
  for (let blade = 0; blade < bladeCount; blade += 1) {
    // Blades grow in tufts of seven that lean outwards from a shared centre.
    if (blade % BLADES_PER_TUFT === 0) {
      tuftX = random.next();
      tuftZ = random.next();
      tuftChance = random.next();
      tuftTall = random.next();
    }
    const angle = random.next() * Math.PI * 2;
    const spread = (random.next() * TUFT_RADIUS) / PATCH_SIZE;
    const x = tuftX + Math.cos(angle) * spread;
    const z = tuftZ + Math.sin(angle) * spread;
    const chance = tuftChance;
    const tall = Math.min(0.999, tuftTall * 0.6 + random.next() * 0.4);
    const base = blade * (segments * 2 + 1);
    for (let s = 0; s < segments; s += 1) {
      const t = s / segments;
      roots.push(x, z, chance, tall, x, z, chance, tall);
      shapes.push(-1, t, angle, 1, t, angle);
      const a = base + s * 2;
      if (s < segments - 1) indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
      else indices.push(a, a + 1, a + 2);
    }
    roots.push(x, z, chance, tall);
    shapes.push(0, 1, angle);
  }
  const geometry = new InstancedBufferGeometry();
  // "position" is required by Three.js and doubles as (side, height fraction, angle).
  geometry.setAttribute('position', new Float32BufferAttribute(shapes, 3));
  geometry.setAttribute('aRoot', new Float32BufferAttribute(roots, 4));
  geometry.setIndex(indices);
  geometry.boundingSphere = new Sphere(new Vector3(), Infinity);
  return geometry;
}

const GRASS_VERTEX_FUNCTIONS = /* glsl */ `
attribute vec4 aRoot;
attribute vec3 aPatch;
uniform sampler2D uSurface;
uniform sampler2D uNoise;
uniform float uMotionTime;
uniform vec3 uGrassFade;
uniform vec3 uViewer;
// Per house: middle and turn (x, z, cos, sin), then half width, half depth and reach.
uniform vec4 uRooms[ ${ROOM_SLOTS * 2} ];
varying vec3 vGrassColour;
varying float vGrassHeight;
varying vec3 vGrassNormal;
${GROUND_FUNCTIONS}
${HEIGHT_FUNCTIONS}
`;

const GRASS_LIGHT_FUNCTIONS = /* glsl */ `
varying float vGrassSunlight;
${CLOUD_FUNCTIONS}
${SUNLIGHT_FUNCTIONS}
`;

const GRASS_PLACEMENT = /* glsl */ `
	// Turning each patch by a quarter, half or three-quarter turn hides the repetition.
	vec2 local = aRoot.xy - 0.5;
	// Patches rotate in quarter turns, so the direction a blade leans must turn with them.
	float turned = position.z;
	if ( aPatch.z > 2.5 ) { local = vec2( local.y, -local.x ); turned -= 1.5707963; }
	else if ( aPatch.z > 1.5 ) { local = -local; turned += 3.1415927; }
	else if ( aPatch.z > 0.5 ) { local = vec2( -local.y, local.x ); turned += 1.5707963; }
	vec2 root = aPatch.xy + local * ${PATCH_SIZE.toFixed(1)};

	float away = distance( root, uViewer.xz );
	vec4 surface = textureLod( uSurface, surfaceUv( root ), 0.0 );
	vec3 groundUp = vec3( surface.x, sqrt( max( 0.0, 1.0 - dot( surface.xy, surface.xy ) ) ), surface.y );
	vec4 wide = textureLod( uNoise, root / 1270.0, 0.0 );
	vec4 close = textureLod( uNoise, root / 173.0, 0.0 );
	vec4 tufts = textureLod( uNoise, root / 23.0, 0.0 );
	float rootHeight = groundHeight( root );

	vec2 hillside = textureLod( uSurface, surfaceUv( root ), 3.0 ).xy;
	float overall = 1.0 - sqrt( max( 0.0, 1.0 - dot( hillside, hillside ) ) );
	float steep = mix( overall, 1.0 - groundUp.y, 0.28 ) + ( close.r - 0.5 ) * 0.08 + ( wide.b - 0.5 ) * 0.05;
	float growth = 1.0 - smoothstep( 0.05, ${GROUND_LIMITS.screeFull.toFixed(3)}, steep );
	growth *= 1.0 - smoothstep( 0.62, 0.82, surface.z );
	growth *= 1.0 - smoothstep( ${GROUND_LIMITS.alpineStart.toFixed(1)}, ${GROUND_LIMITS.alpineFull.toFixed(1)}, rootHeight );
	growth *= smoothstep( 0.12, 0.42, tufts.r + close.b * 0.35 );
	// No grass on streets and in water, little on trodden roads and beneath dense trees.
	Site site = siteAt( root );
	growth *= ( 1.0 - smoothstep( -0.35, 0.1, site.paving ) ) * ( 1.0 - smoothstep( -0.9, 0.25, site.road + ( tufts.r - 0.5 ) * 1.6 ) );
	growth *= smoothstep( 0.12, 0.6, site.dry ) * ( 1.0 - 0.82 * smoothstep( 0.25, 0.8, site.canopy ) );
	// None under the floors of houses nearby, where it would show through.
	for ( int i = 0; i < ${ROOM_SLOTS}; i ++ ) {
		vec4 room = uRooms[ i * 2 ];
		vec4 extent = uRooms[ i * 2 + 1 ];
		if ( distance( aPatch.xy, room.xy ) > extent.z ) continue;
		vec2 offset = root - room.xy;
		vec2 inHouse = vec2( room.z * offset.x - room.w * offset.y, room.w * offset.x + room.z * offset.y );
		if ( abs( inHouse.x ) < extent.x && abs( inHouse.y ) < extent.y ) growth = 0.0;
	}

	// Blades beyond the detailed range are fewer but wider, changing over gradually.
	float thinning = smoothstep( uGrassFade.x * 0.45, uGrassFade.x, away );
	float keep = mix( 1.0, ${(1 / FAR_THINNING).toFixed(4)}, thinning );
	float present = step( aRoot.z, growth * keep );
	float edgeFade = 1.0 - smoothstep( uGrassFade.y * 0.62, uGrassFade.y, away );

	float bladeHeight = mix( 0.1, 0.34, aRoot.w ) * mix( 0.55, 1.5, tufts.b ) * ( 0.6 + 0.55 * growth ) * edgeFade * present;
	float bladeWidth = max( mix( 0.0045, 0.0095, fract( aRoot.w * 7.0 ) ), uGrassFade.z * away * 0.8 ) * present;

	float along = position.y;
	vec2 facing = vec2( cos( turned ), sin( turned ) );
	vec2 sideways = vec2( -facing.y, facing.x );

	// Gusts are a noise pattern sliding over the land, with a quick flutter on top.
	float gust = textureLod( uNoise, root / 62.0 - vec2( 0.055, 0.032 ) * uMotionTime, 0.0 ).r;
	float flutter = sin( uMotionTime * 5.3 + aRoot.w * 40.0 + root.x * 1.7 ) * 0.07;
	vec2 wind = vec2( 0.86, 0.5 ) * ( ( gust - 0.25 ) * 0.75 + flutter * gust );
	vec2 lean = facing * mix( 0.2, 0.75, fract( aRoot.w * 13.0 ) ) + wind;
	float bend = along * along;
	vec3 bladePoint = vec3(
		root.x + lean.x * bend * bladeHeight,
		rootHeight - 0.015 + bladeHeight * along * ( 1.0 - 0.28 * dot( lean, lean ) * along ),
		root.y + lean.y * bend * bladeHeight
	);
	bladePoint.xz += sideways * position.x * bladeWidth * ( 1.0 - along * 0.72 );
`;

const GRASS_COLOUR = /* glsl */ `
	vec3 meadow = meadowColour( wide, close, surface.z );
	float variety = fract( aRoot.w * 31.0 );
	vGrassColour = meadow * mix( 0.85, 1.75, along ) * mix( 0.78, 1.25, variety );
	vGrassColour = mix( vGrassColour, vec3( 0.23, 0.2, 0.09 ), step( 0.93, variety ) * 0.6 * along );
	vGrassHeight = along;
	// Light beneath trees is dim and green.
	vGrassColour *= mix( vec3( 1.0 ), vec3( 1.2, 1.15, 0.75 ), site.canopy );
	vGrassSunlight = sunlightReaching( vec3( root.x, rootHeight, root.y ), 0.0 ) * ( 1.0 - 0.3 * site.canopy );
`;

interface PatchLayer {
  mesh: Mesh<InstancedBufferGeometry, MeshLambertMaterial>;
  patches: InstancedBufferAttribute;
}

export class GrassField {
  readonly group = new Group();
  private readonly near: PatchLayer;
  private readonly far: PatchLayer;
  private readonly material: MeshLambertMaterial;
  private readonly depthMaterial: MeshDepthMaterial;
  private readonly own: Record<string, IUniform>;
  private readonly frustum = new Frustum();
  private readonly viewProjection = new Matrix4();
  private readonly patchBox = new Box3();
  private readonly radius: number;

  constructor(
    private readonly uniforms: WorldUniforms,
    private readonly heights: Float32Array,
    preset: QualityPreset,
  ) {
    this.radius = preset.grassRadius;
    this.own = {
      uGrassFade: { value: new Vector3(DETAIL_DISTANCE, this.radius, 0) },
      uViewer: { value: new Vector3() },
      uRooms: { value: Array.from({ length: ROOM_SLOTS * 2 }, (_, i) => (i % 2 === 0 ? new Vector4(1e6, 1e6, 1, 0) : new Vector4())) },
    };
    this.material = this.createMaterial();
    this.depthMaterial = this.createDepthMaterial();

    const bladesPerPatch = Math.round(preset.grassDensity * PATCH_SIZE * PATCH_SIZE);
    this.near = this.createLayer(bladesPerPatch, 2, DETAIL_DISTANCE + PATCH_SIZE, preset);
    this.far = this.createLayer(
      Math.ceil(bladesPerPatch / FAR_THINNING),
      1,
      this.radius + PATCH_SIZE,
      preset,
    );
  }

  private createLayer(
    blades: number,
    segments: number,
    reach: number,
    preset: QualityPreset,
  ): PatchLayer {
    const geometry = buildPatch(blades, segments);
    const across = Math.ceil((reach * 2) / PATCH_SIZE) + 2;
    const patches = new InstancedBufferAttribute(new Float32Array(across * across * 3), 3);
    patches.setUsage(DynamicDrawUsage);
    geometry.setAttribute('aPatch', patches);
    geometry.instanceCount = 0;
    const mesh = new Mesh(geometry, this.material);
    mesh.frustumCulled = false;
    // Drawn before the land, so ground hidden behind blades is never calculated.
    mesh.renderOrder = -2;
    mesh.receiveShadow = true;
    mesh.castShadow = preset.grassCastsShadows && segments > 1;
    mesh.customDepthMaterial = this.depthMaterial;
    this.group.add(mesh);
    return { mesh, patches };
  }

  private createMaterial(): MeshLambertMaterial {
    const material = new MeshLambertMaterial({ side: DoubleSide });
    material.name = 'Grass';
    material.onBeforeCompile = (shader) => {
      applyWorldShading(shader, this.uniforms, {
        fragmentFunctions:
          'varying vec3 vGrassColour;\nvarying float vGrassHeight;\nvarying vec3 vGrassNormal;\nvarying float vGrassSunlight;',
        sunlightFromVertex: 'vGrassSunlight',
      });
      Object.assign(shader.uniforms, this.own);
      let vertex = shader.vertexShader;
      vertex = replaceOnce(
        vertex,
        '#include <common>',
        `#include <common>\n${GRASS_VERTEX_FUNCTIONS}\n${GRASS_LIGHT_FUNCTIONS}`,
      );
      vertex = replaceOnce(
        vertex,
        '#include <beginnormal_vertex>',
        /* glsl */ `${GRASS_PLACEMENT}${GRASS_COLOUR}
	// Mostly upward-facing, so a meadow is lit as one soft surface, not as shards.
	vec3 objectNormal = normalize( groundUp * 1.5 + vec3( facing.x, 0.0, facing.y ) * 0.55 );
	vGrassNormal = normalMatrix * objectNormal;`,
      );
      vertex = replaceOnce(vertex, '#include <begin_vertex>', 'vec3 transformed = bladePoint;');
      shader.vertexShader = vertex;

      let fragment = shader.fragmentShader;
      fragment = replaceOnce(fragment, '#include <map_fragment>', 'diffuseColor.rgb = vGrassColour;');
      fragment = replaceOnce(
        fragment,
        '#include <normal_fragment_begin>',
        'vec3 normal = normalize( vGrassNormal );\nvec3 nonPerturbedNormal = normal;',
      );
      fragment = replaceOnce(
        fragment,
        '#include <aomap_fragment>',
        /* glsl */ `
	float rootShade = mix( 0.5, 1.0, smoothstep( 0.0, 0.6, vGrassHeight ) );
	reflectedLight.indirectDiffuse *= rootShade;
	reflectedLight.indirectDiffuse += diffuseColor.rgb * rootShade * lampLight( vWorldPoint, 0.0 );
	reflectedLight.directDiffuse *= mix( 0.6, 1.0, rootShade );
	// Blades glow when the sun is behind them, because thin leaves let light through.
	#if NUM_DIR_LIGHTS > 0
		float behind = max( 0.0, dot( normalize( vViewPosition ), -directLight.direction ) );
		reflectedLight.directDiffuse += directLight.color * vGrassColour * vec3( 1.25, 1.3, 0.55 )
			* ( behind * behind * behind * 0.62 * vGrassHeight );
	#endif`,
      );
      shader.fragmentShader = fragment;
    };
    material.customProgramCacheKey = () => 'grass';
    return material;
  }

  private createDepthMaterial(): MeshDepthMaterial {
    const material = new MeshDepthMaterial({ depthPacking: RGBADepthPacking, side: DoubleSide });
    material.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, this.uniforms, this.own);
      let vertex = shader.vertexShader;
      vertex = replaceOnce(
        vertex,
        '#include <common>',
        `#include <common>\n${GRASS_VERTEX_FUNCTIONS}`,
      );
      vertex = replaceOnce(
        vertex,
        '#include <begin_vertex>',
        `${GRASS_PLACEMENT}\nvGrassColour = vec3( 0.0 );\nvGrassHeight = along;\nvGrassNormal = vec3( 0.0, 1.0, 0.0 );\nvec3 transformed = bladePoint;`,
      );
      shader.vertexShader = vertex;
    };
    material.customProgramCacheKey = () => 'grass-depth';
    return material;
  }

  /**
   * Picks the patches that are near enough and in view.
   * @param houses the houses nearest to the viewer, on whose floors no grass may show
   */
  update(camera: Camera, viewer: Vector3, pictureHeight: number, houses: readonly PlacedHouse[] = []): void {
    this.own.uViewer.value.copy(viewer);
    const rooms = this.own.uRooms.value as Vector4[];
    for (let i = 0; i < ROOM_SLOTS; i += 1) {
      const house = houses[i];
      if (!house) {
        rooms[i * 2].set(1e6, 1e6, 1, 0);
        rooms[i * 2 + 1].set(0, 0, 0, 0);
        continue;
      }
      const { width, depth } = HOUSE_TYPES[house.type];
      rooms[i * 2].set(house.x, house.z, Math.cos(house.yaw), Math.sin(house.yaw));
      rooms[i * 2 + 1].set(width / 2, depth / 2, house.radius + PATCH_SIZE * 0.75, 0);
    }
    // Width of one pixel at one metre, so far blades are never drawn thinner than a pixel.
    this.own.uGrassFade.value.z = 2 / (camera.projectionMatrix.elements[5] * pictureHeight);
    const ground = sampleHeight(this.heights, viewer.x, viewer.z);
    const visible = ground !== null && viewer.y - ground < this.radius;
    this.group.visible = visible;
    if (!visible) return;

    this.viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.viewProjection);
    this.fill(this.near, viewer, 0, DETAIL_DISTANCE);
    this.fill(this.far, viewer, DETAIL_DISTANCE, this.radius);
  }

  private fill(layer: PatchLayer, viewer: Vector3, from: number, to: number): void {
    const data = layer.patches.array as Float32Array;
    const half = PATCH_SIZE / 2;
    const reach = Math.ceil((to + PATCH_SIZE) / PATCH_SIZE);
    const originX = Math.round(viewer.x / PATCH_SIZE);
    const originZ = Math.round(viewer.z / PATCH_SIZE);
    const capacity = data.length / 3;
    let count = 0;
    for (let dz = -reach; dz <= reach; dz += 1) {
      for (let dx = -reach; dx <= reach; dx += 1) {
        const cellX = originX + dx;
        const cellZ = originZ + dz;
        const x = cellX * PATCH_SIZE;
        const z = cellZ * PATCH_SIZE;
        const distance = Math.hypot(x - viewer.x, z - viewer.z);
        // Each patch belongs to exactly one layer, decided by its centre.
        if (distance < from || distance >= to + (from > 0 ? half : 0) || count >= capacity) continue;
        const height = sampleHeight(this.heights, x, z);
        if (height === null) continue;
        this.patchBox.min.set(x - half - 0.4, height - 5, z - half - 0.4);
        this.patchBox.max.set(x + half + 0.4, height + 5.5, z + half + 0.4);
        if (!this.frustum.intersectsBox(this.patchBox)) continue;
        data[count * 3] = x;
        data[count * 3 + 1] = z;
        data[count * 3 + 2] = (Math.imul(cellX, 7) ^ Math.imul(cellZ, 13)) & 3;
        count += 1;
      }
    }
    layer.mesh.geometry.instanceCount = count;
    layer.mesh.visible = count > 0;
    layer.patches.needsUpdate = true;
  }

  dispose(): void {
    this.near.mesh.geometry.dispose();
    this.far.mesh.geometry.dispose();
    this.material.dispose();
    this.depthMaterial.dispose();
  }
}
