import {
  ClampToEdgeWrapping,
  Color,
  DoubleSide,
  Float32BufferAttribute,
  Frustum,
  Group,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  LinearFilter,
  LinearMipmapLinearFilter,
  Matrix4,
  Mesh,
  OrthographicCamera,
  Scene,
  ShaderMaterial,
  Sphere,
  Vector3,
  WebGLRenderTarget,
  type BufferGeometry,
  type Camera,
  type WebGLRenderer,
} from 'three';
import { SeededRandom } from '../world/WorldSeed';
import { REGION_SIZE } from '../world/WorldCoordinates';
import { TREE_KINDS, TREE_STRIDE } from '../world/landscape/ForestPlacement';
import type { QualityPreset } from './QualityPresets';
import { TREE_PICTURE_FUNCTIONS, TREE_VARIETY, type TreeUniforms } from './TreeMaterial';
import {
  AERIAL_FUNCTIONS,
  CLOUD_FUNCTIONS,
  SKY_FUNCTIONS,
  SUNLIGHT_FUNCTIONS,
  type WorldUniforms,
} from './WorldShading';
import { viewRoom } from './ViewMargin';
import type { WallHorizon } from './WallHorizon';

/** Views around each tree, and views from level to steeply above. */
const TURNS = 8;
const TILTS = 3;
const TILT_STEP = Math.PI / 6;
const ROWS = TREE_KINDS * TILTS;
const CHUNK = 256;

const BAKE_VERTEX = /* glsl */ `
attribute vec3 aTraits;
varying vec2 vLeafUv;
varying vec2 vLeafTraits;
varying vec3 vOwnNormal;
void main() {
	vLeafUv = uv;
	vLeafTraits = aTraits.xy;
	vOwnNormal = normal;
	gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );
}
`;

const BAKE_FRAGMENT = /* glsl */ `
varying vec2 vLeafUv;
varying vec2 vLeafTraits;
varying vec3 vOwnNormal;
uniform float uNormals;
${TREE_PICTURE_FUNCTIONS}
void main() {
	float layer = floor( vLeafTraits.x + 0.5 );
	vec4 picture = texture( uTreePictures, vec3( vLeafUv, layer ) );
	if ( layer < 1.5 && leafOutline( picture.a, vLeafUv ) < 0.4 ) discard;
	if ( uNormals > 0.5 ) {
		gl_FragColor = vec4( normalize( vOwnNormal ) * 0.5 + 0.5, vLeafTraits.y );
		return;
	}
	vec3 colour = treeColour( picture, layer, vec2( 0.5 ) );
	// Stored as square roots, because eight bits hold too few shades of dark green otherwise.
	gl_FragColor = vec4( sqrt( colour ), 1.0 );
}
`;

const VERTEX = /* glsl */ `
attribute vec4 aTree;
attribute vec3 aKind;
uniform float uCells[ ${TREE_KINDS} ];
uniform vec4 uTreeFade;
uniform float uTreeReach;
uniform vec3 uLightColour;
uniform sampler2D uNoise;
varying vec2 vUv;
varying vec4 vLight;
varying vec3 vSurvives;
varying vec3 vAir;
varying vec2 vTurn;
varying vec2 vVariety;
varying float vFade;
${SKY_FUNCTIONS}
${CLOUD_FUNCTIONS}
${AERIAL_FUNCTIONS}
${SUNLIGHT_FUNCTIONS}
${TREE_VARIETY}

void main() {
	float away = distance( cameraPosition, aTree.xyz );
	vFade = smoothstep( uTreeFade.x, uTreeFade.y, away * uTreeFade.z );
	// With distance fewer trees are drawn, each a little larger, and at last none at all.
	float far = away / uTreeReach;
	float keep = 1.0 - 0.6 * smoothstep( 0.3, 0.85, far );
	keep *= 1.0 - smoothstep( 0.82, 1.0, far );
	if ( vFade <= 0.0 || aKind.z > keep ) {
		gl_Position = vec4( 2.0, 2.0, 2.0, 1.0 );
		return;
	}
	float cell = uCells[ int( aKind.x + 0.5 ) ] * aTree.w * mix( 1.0, 1.2, smoothstep( 0.3, 0.85, far ) ) * ( 1.0 - 0.5 * smoothstep( 0.9, 1.0, aKind.z / max( keep, 0.01 ) ) );
	vec3 middle = aTree.xyz + vec3( 0.0, cell * 0.48, 0.0 );
	vec3 facing = normalize( cameraPosition - middle );
	facing.y = max( facing.y, -0.3 );
	facing = normalize( facing );
	vec3 right = normalize( vec3( facing.z, 0.0, -facing.x ) + vec3( 1e-5, 0.0, 0.0 ) );
	vec3 upward = cross( facing, right );
	vec3 point = middle + ( right * position.x * treeWidth( aKind.y ) + upward * position.y ) * cell;

	float turn = ( atan( facing.x, facing.z ) - aKind.y ) * ${(TURNS / (Math.PI * 2)).toFixed(6)};
	float column = mod( floor( turn + 0.5 ), ${TURNS.toFixed(1)} );
	float row = clamp( floor( asin( clamp( facing.y, 0.0, 1.0 ) ) / ${TILT_STEP.toFixed(6)} + 0.5 ), 0.0, ${(TILTS - 1).toFixed(1)} );
	vUv = vec2( ( column + position.x + 0.5 ) / ${TURNS.toFixed(1)}, ( aKind.x * ${TILTS.toFixed(1)} + row + position.y + 0.5 ) / ${ROWS.toFixed(1)} );

	vec3 crown = aTree.xyz + vec3( 0.0, cell * 0.6, 0.0 );
	vLight = vec4( uLightColour * sunlightReaching( crown, 1.0 ), 1.0 );
	aerialParts( crown, vSurvives, vAir );
	vTurn = vec2( cos( aKind.y ), sin( aKind.y ) );
	vVariety = treeVariety( aTree.xz );
	gl_Position = projectionMatrix * viewMatrix * vec4( point, 1.0 );
}
`;

const FRAGMENT = /* glsl */ `
varying vec2 vUv;
varying vec4 vLight;
varying vec3 vSurvives;
varying vec3 vAir;
varying vec2 vTurn;
varying vec2 vVariety;
varying float vFade;
uniform sampler2D uTreeColours;
uniform sampler2D uTreeNormals;
uniform vec2 uAtlasSize;
uniform vec3 uLightDirection;
uniform vec3 uAmbientColour;

void main() {
	// The picture is complete before the solid tree starts to fade, so no gaps ever show.
	if ( vFade < 0.5 && fract( 52.9829189 * fract( dot( gl_FragCoord.xy, vec2( 0.06711056, 0.00583715 ) ) ) ) >= vFade * 2.0 ) discard;
	vec4 picture = texture2D( uTreeColours, vUv );
	vec2 dx = dFdx( vUv ) * uAtlasSize;
	vec2 dy = dFdy( vUv ) * uAtlasSize;
	float blurLevel = max( 0.0, 0.5 * log2( max( dot( dx, dx ), dot( dy, dy ) ) + 1e-6 ) );
	if ( picture.a * ( 1.0 + blurLevel * 0.22 ) < 0.4 ) discard;
	vec3 colour = picture.rgb / max( picture.a, 0.01 );
	colour *= colour;
	colour *= mix( vec3( 0.86, 0.97, 1.04 ), vec3( 1.16, 1.03, 0.92 ), vVariety.x ) * ( 0.82 + vVariety.y * 0.36 );

	vec4 stored = texture2D( uTreeNormals, vUv );
	vec3 own = normalize( stored.xyz / max( picture.a, 0.01 ) * 2.0 - 1.0 );
	float shade = clamp( stored.a / max( picture.a, 0.01 ), 0.0, 1.0 );
	// Turn the normal the same way as the tree.
	vec3 normal = vec3( own.x * vTurn.x + own.z * vTurn.y, own.y, own.z * vTurn.x - own.x * vTurn.y );
	float lit = max( dot( normal, uLightDirection ), 0.0 );
	// Within a crown, leaves shade each other more the deeper they sit.
	lit *= mix( 0.25, 0.92, shade );
	vec3 light = vLight.rgb * ( ( lit + 0.03 ) * 0.31831 + 0.035 * shade ) + uAmbientColour * 0.625 * ( 1.0 + 0.6 * normal.y ) * shade;
	gl_FragColor = vec4( colour * light * vSurvives + vAir, 1.0 );
}
`;

interface TreeChunk {
  mesh: Mesh<InstancedBufferGeometry, ShaderMaterial>;
  sphere: Sphere;
  count: number;
  /** Metres from the middle to the furthest tree, and the height of the highest treetop. */
  flatRadius: number;
  top: number;
}

/**
 * Draws all distant trees as flat pictures of themselves. Each kind of tree is first
 * photographed from 24 directions; every distant tree then shows the picture taken
 * from the viewer's direction, lit by the real sun.
 */
export class TreeImpostors {
  readonly group = new Group();
  private readonly chunks: TreeChunk[] = [];
  private readonly material: ShaderMaterial;
  private readonly colours: WebGLRenderTarget;
  private readonly normals: WebGLRenderTarget;
  private readonly cells: number[];
  private readonly frustum = new Frustum();
  private readonly viewProjection = new Matrix4();
  private readonly nearest = new Vector3();
  private readonly bounds = new Sphere();
  private ready = false;

  constructor(
    uniforms: WorldUniforms,
    private readonly own: TreeUniforms,
    private readonly shapes: readonly BufferGeometry[],
    trees: Float32Array,
    private readonly preset: QualityPreset,
  ) {
    this.cells = shapes.map((shape) => {
      shape.computeBoundingBox();
      const box = shape.boundingBox;
      if (!box) throw new Error('A tree shape has no size');
      return Math.max(box.max.y, (Math.max(box.max.x, -box.min.x, box.max.z, -box.min.z) + 0.2) * 2) * 1.04;
    });
    const pixels = preset.treePictureSize;
    this.colours = this.createAtlas(pixels);
    this.normals = this.createAtlas(pixels);
    this.material = new ShaderMaterial({
      name: 'TreeFar',
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      uniforms: {
        ...uniforms,
        ...own,
        uCells: { value: this.cells },
        uTreeColours: { value: this.colours.texture },
        uTreeNormals: { value: this.normals.texture },
        uAtlasSize: { value: { x: pixels * TURNS, y: pixels * ROWS } },
      },
    });
    this.plant(trees);
  }

  private createAtlas(pixels: number): WebGLRenderTarget {
    const target = new WebGLRenderTarget(pixels * TURNS, pixels * ROWS, {
      samples: 4,
      minFilter: LinearMipmapLinearFilter,
      magFilter: LinearFilter,
      wrapS: ClampToEdgeWrapping,
      wrapT: ClampToEdgeWrapping,
      generateMipmaps: true,
    });
    target.texture.anisotropy = 1;
    return target;
  }

  /** Divides the forest into squares, so whole squares outside the view can be skipped. */
  private plant(trees: Float32Array): void {
    const across = Math.ceil(REGION_SIZE / CHUNK);
    const lists: number[][] = Array.from({ length: across * across }, () => []);
    for (let i = 0; i < trees.length / TREE_STRIDE; i += 1) {
      const column = Math.min(across - 1, Math.floor((trees[i * TREE_STRIDE] + REGION_SIZE / 2) / CHUNK));
      const row = Math.min(across - 1, Math.floor((trees[i * TREE_STRIDE + 2] + REGION_SIZE / 2) / CHUNK));
      lists[row * across + column].push(i);
    }
    const corners = new Float32BufferAttribute([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0], 3);
    const random = new SeededRandom(555);
    for (const list of lists) {
      if (list.length === 0) continue;
      // The rank decides which trees disappear first with distance. Sorting by rank lets far
      // squares draw only the first part of their list.
      const ranked = list.map((tree) => ({ tree, rank: random.next() })).sort((a, b) => a.rank - b.rank);
      const places = new Float32Array(list.length * 4);
      const kinds = new Float32Array(list.length * 3);
      const low = new Vector3(Infinity, Infinity, Infinity);
      const high = new Vector3(-Infinity, -Infinity, -Infinity);
      ranked.forEach(({ tree, rank }, i) => {
        const [x, y, z, size, yaw, kind] = trees.subarray(tree * TREE_STRIDE, (tree + 1) * TREE_STRIDE);
        places.set([x, y, z, size], i * 4);
        kinds.set([kind, yaw, rank], i * 3);
        low.min(new Vector3(x, y, z));
        high.max(new Vector3(x, y + 28 * size, z));
      });
      const geometry = new InstancedBufferGeometry();
      geometry.setAttribute('position', corners);
      geometry.setIndex([0, 1, 2, 0, 2, 3]);
      geometry.setAttribute('aTree', new InstancedBufferAttribute(places, 4));
      geometry.setAttribute('aKind', new InstancedBufferAttribute(kinds, 3));
      geometry.instanceCount = list.length;
      const sphere = new Sphere(low.clone().add(high).multiplyScalar(0.5), low.distanceTo(high) / 2 + 8);
      geometry.boundingSphere = sphere;
      const mesh = new Mesh(geometry, this.material);
      mesh.frustumCulled = false;
      mesh.visible = false;
      this.group.add(mesh);
      const flatRadius = Math.hypot(high.x - low.x, high.z - low.z) / 2 + 8;
      this.chunks.push({ mesh, sphere, count: list.length, flatRadius, top: high.y });
    }
  }

  /** Photographs every kind of tree. Needs the graphics chip, so it runs just before the first frame. */
  prepare(renderer: WebGLRenderer): void {
    if (this.ready) return;
    this.ready = true;
    const scene = new Scene();
    const material = new ShaderMaterial({
      name: 'TreePhotographer',
      vertexShader: BAKE_VERTEX,
      fragmentShader: BAKE_FRAGMENT,
      uniforms: { ...this.own, uNormals: { value: 0 } },
      side: DoubleSide,
    });
    const right = new Vector3();
    const facing = new Vector3();
    const upward = new Vector3();
    this.shapes.forEach((shape, kind) => {
      const cell = this.cells[kind];
      for (let tilt = 0; tilt < TILTS; tilt += 1) {
        for (let turn = 0; turn < TURNS; turn += 1) {
          const around = (turn / TURNS) * Math.PI * 2;
          const above = tilt * TILT_STEP;
          facing.set(Math.sin(around) * Math.cos(above), Math.sin(above), Math.cos(around) * Math.cos(above));
          right.set(Math.cos(around), 0, -Math.sin(around));
          upward.crossVectors(facing, right);
          const mesh = new Mesh(shape, material);
          mesh.frustumCulled = false;
          mesh.matrixAutoUpdate = false;
          // Instead of moving a camera around the tree, turn the tree in front of the camera.
          mesh.matrix
            .makeTranslation(turn + 0.5, kind * TILTS + tilt + 0.5, 0)
            .multiply(new Matrix4().makeScale(1 / cell, 1 / cell, 1 / cell))
            .multiply(new Matrix4().makeBasis(right, upward, facing).transpose())
            .multiply(new Matrix4().makeTranslation(0, -cell * 0.48, 0));
          scene.add(mesh);
        }
      }
    });
    const camera = new OrthographicCamera(0, TURNS, ROWS, 0, 0, 10);
    camera.position.z = 5;

    const previousTarget = renderer.getRenderTarget();
    const previousColour = renderer.getClearColor(new Color());
    const previousAlpha = renderer.getClearAlpha();
    const shadows = renderer.shadowMap.enabled;
    renderer.shadowMap.enabled = false;
    renderer.setClearColor(0x000000, 0);
    for (const [target, normals] of [[this.colours, 0], [this.normals, 1]] as const) {
      material.uniforms.uNormals.value = normals;
      renderer.setRenderTarget(target);
      renderer.clear();
      renderer.render(scene, camera);
    }
    renderer.setRenderTarget(previousTarget);
    renderer.setClearColor(previousColour, previousAlpha);
    renderer.shadowMap.enabled = shadows;
    material.dispose();
  }

  update(camera: Camera, viewer: Vector3, horizon: WallHorizon): void {
    this.viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.viewProjection);
    const reach = this.preset.treeDistance;
    for (const { mesh, sphere, count, flatRadius, top } of this.chunks) {
      const away = this.nearest.copy(sphere.center).distanceTo(viewer);
      const distance = Math.max(0, away - sphere.radius);
      this.bounds.center.copy(sphere.center);
      this.bounds.radius = sphere.radius + viewRoom(away);
      mesh.visible = distance < reach && this.frustum.intersectsSphere(this.bounds);
      if (mesh.visible && horizon.hides(sphere.center.x, sphere.center.z, flatRadius, top)) mesh.visible = false;
      if (!mesh.visible) continue;
      const t = Math.min(1, Math.max(0, (distance / reach - 0.3) / 0.55));
      const keep = 1 - 0.6 * t * t * (3 - 2 * t);
      mesh.geometry.instanceCount = Math.ceil(count * Math.min(1, keep + 0.02));
      mesh.renderOrder = -1 + distance / 100_000;
    }
  }

  dispose(): void {
    for (const { mesh } of this.chunks) mesh.geometry.dispose();
    this.material.dispose();
    this.colours.dispose();
    this.normals.dispose();
  }
}
