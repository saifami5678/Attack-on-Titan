import {
  DoubleSide,
  MeshDepthMaterial,
  MeshLambertMaterial,
  RGBADepthPacking,
  Vector3,
  type DataTexture,
  type IUniform,
  type Texture,
} from 'three';
import { CLOTH_COLOURS, HAIR_COLOURS } from '../people/town/Residents';
import { applyWorldShading, replaceOnce, type WorldUniforms } from './WorldShading';

/** Uniforms shared by every figure: where the calculated movements are kept. */
export interface CrowdUniforms extends Record<string, IUniform> {
  uPoses: IUniform<DataTexture | null>;
}

export function createCrowdUniforms(): CrowdUniforms {
  return { uPoses: { value: null } };
}

/** What one figure brings: its pictures, the first row of its movements, and its neck. */
export interface FigureLook {
  colour: Texture;
  detail: Texture;
  firstRow: number;
  /** The neck joint at rest, which the head turns about. */
  neck: Vector3;
}

/**
 * Every point follows up to four bones. Their matrices come from a texture that holds
 * every movement of every figure (see CrowdPoses.ts): each bone takes three texels, each
 * row of the texture is one moment. Close by, two moments and two movements are blended;
 * far away, one moment and the two strongest bones are enough.
 */
export const POSE_FUNCTIONS = /* glsl */ `
uniform highp sampler2D uPoses;
uniform float uFirstRow;
uniform vec3 uNeck;
attribute vec4 aDetail;
attribute vec4 aJoints;
attribute vec4 aShares;
// Per person: x, y, z, yaw / movement now, movement before, share of now, size /
// head yaw, head pitch, slope east, slope south / shirt, trousers, hair, how far shown.
attribute vec4 aPlace;
attribute vec4 aClips;
attribute vec4 aLook;
attribute vec4 aStyle;
varying float vShown;

void addBone( int row, float bone, float share, inout vec4 r0, inout vec4 r1, inout vec4 r2 ) {
	ivec2 at = ivec2( int( bone + 0.5 ) * 3, row );
	r0 += share * texelFetch( uPoses, at, 0 );
	r1 += share * texelFetch( uPoses, at + ivec2( 1, 0 ), 0 );
	r2 += share * texelFetch( uPoses, at + ivec2( 2, 0 ), 0 );
}

void addRow( int row, float weight, inout vec4 r0, inout vec4 r1, inout vec4 r2 ) {
	#if CROWD_BONES > 2
		addBone( row, aJoints.x, aShares.x * weight, r0, r1, r2 );
		addBone( row, aJoints.y, aShares.y * weight, r0, r1, r2 );
		if ( aShares.z > 0.0 ) addBone( row, aJoints.z, aShares.z * weight, r0, r1, r2 );
		if ( aShares.w > 0.0 ) addBone( row, aJoints.w, aShares.w * weight, r0, r1, r2 );
	#else
		float both = aShares.x + aShares.y;
		addBone( row, aJoints.x, aShares.x / both * weight, r0, r1, r2 );
		if ( aShares.y > 0.0 ) addBone( row, aJoints.y, aShares.y / both * weight, r0, r1, r2 );
	#endif
}

#ifdef CROWD_SMOOTH
	void addMovement( float row, float weight, inout vec4 r0, inout vec4 r1, inout vec4 r2 ) {
		float first = floor( row );
		float later = row - first;
		int at = int( uFirstRow + first + 0.5 );
		addRow( at, weight * ( 1.0 - later ), r0, r1, r2 );
		if ( later > 0.001 ) addRow( at + 1, weight * later, r0, r1, r2 );
	}
#endif

// Where a point of the figure is in the world, and which way its surface faces.
void crowdPose( out vec3 point, out vec3 facing ) {
	vec3 rest = position;
	vec3 surface = normal;
	// The head turns about the neck, before the body takes it along.
	float turn = aDetail.w;
	if ( turn > 0.0 ) {
		float yaw = aLook.x * turn;
		float pitch = -aLook.y * turn;
		mat3 nod = mat3( 1.0, 0.0, 0.0, 0.0, cos( pitch ), sin( pitch ), 0.0, -sin( pitch ), cos( pitch ) );
		mat3 shake = mat3( cos( yaw ), 0.0, -sin( yaw ), 0.0, 1.0, 0.0, sin( yaw ), 0.0, cos( yaw ) );
		rest = shake * ( nod * ( rest - uNeck ) ) + uNeck;
		surface = shake * ( nod * surface );
	}
	vec4 r0 = vec4( 0.0 );
	vec4 r1 = vec4( 0.0 );
	vec4 r2 = vec4( 0.0 );
	#ifdef CROWD_SMOOTH
		addMovement( aClips.x, aClips.z, r0, r1, r2 );
		if ( aClips.z < 0.999 ) addMovement( aClips.y, 1.0 - aClips.z, r0, r1, r2 );
	#else
		addRow( int( uFirstRow + floor( aClips.x + 0.5 ) + 0.5 ), 1.0, r0, r1, r2 );
	#endif
	vec4 at = vec4( rest, 1.0 );
	vec3 body = vec3( dot( r0, at ), dot( r1, at ), dot( r2, at ) ) * aClips.w;
	vec3 turned = vec3( dot( r0.xyz, surface ), dot( r1.xyz, surface ), dot( r2.xyz, surface ) );
	// The body faces along its own +Z; yaw 0 faces north, which is -Z.
	float s = sin( aPlace.w );
	float c = cos( aPlace.w );
	point = vec3( aPlace.x - c * body.x - s * body.z, aPlace.y + body.y, aPlace.z + s * body.x - c * body.z );
	// Feet stand on a slope; the body above them stays upright. Measured in the figure's own size.
	float low = 1.0 - smoothstep( 0.1 * aClips.w, 0.8 * aClips.w, body.y );
	point.y += low * ( ( point.x - aPlace.x ) * aLook.z + ( point.z - aPlace.z ) * aLook.w );
	facing = normalize( vec3( -c * turned.x - s * turned.z, turned.y, s * turned.x - c * turned.z ) );
	vShown = aStyle.w;
}
`;

/** Fades a person in or out with a fine pattern of pixels, which needs no sorting of transparent things. */
export const FADE = /* glsl */ `
	if ( vShown < 0.999 ) {
		float grain = fract( 52.9829189 * fract( dot( gl_FragCoord.xy, vec2( 0.06711056, 0.00583715 ) ) ) );
		if ( vShown <= grain ) discard;
	}`;

const COLOUR_VERTEX = /* glsl */ `
uniform vec3 uCloth[ ${CLOTH_COLOURS.length} ];
uniform vec3 uHair[ ${HAIR_COLOURS.length} ];
varying vec2 vPicture;
varying float vStuff;
varying vec3 vTop;
varying vec3 vBottom;
varying vec3 vHair;
`;

/** Surfaces as numbered by tools/human-builder.mjs: skin 0, cloth 1, leather 2, hair 3, eye 4, lash 5, wood 6, iron 7. */
const COLOUR_FRAGMENT = /* glsl */ `
uniform sampler2D uColour;
uniform sampler2D uDetail;
varying vec2 vPicture;
varying float vStuff;
varying vec3 vTop;
varying vec3 vBottom;
varying vec3 vHair;
varying float vShown;
`;

export interface CrowdMaterials {
  /** Close by: smooth movement and folds in the clothes. */
  near: MeshLambertMaterial;
  far: MeshLambertMaterial;
  shadow: MeshDepthMaterial;
}

/** The materials of one figure. Every figure shares the same few shader programs. */
export function createCrowdMaterials(world: WorldUniforms, crowd: CrowdUniforms, look: FigureLook): CrowdMaterials {
  const own = {
    uColour: { value: look.colour },
    uDetail: { value: look.detail },
    uFirstRow: { value: look.firstRow },
    uNeck: { value: look.neck.clone() },
    uCloth: { value: CLOTH_COLOURS.map(([r, g, b]) => new Vector3(r, g, b)) },
    uHair: { value: HAIR_COLOURS.map(([r, g, b]) => new Vector3(r, g, b)) },
  };
  return {
    near: createColourMaterial(world, crowd, own, true),
    far: createColourMaterial(world, crowd, own, false),
    shadow: createShadowMaterial(crowd, own),
  };
}

export function poseDefines(smooth: boolean): Record<string, number | string> {
  return smooth ? { CROWD_BONES: 4, CROWD_SMOOTH: '' } : { CROWD_BONES: 2 };
}

function createColourMaterial(
  world: WorldUniforms,
  crowd: CrowdUniforms,
  own: Record<string, IUniform>,
  close: boolean,
): MeshLambertMaterial {
  const material = new MeshLambertMaterial({ side: DoubleSide });
  material.name = close ? 'Townsperson' : 'Distant townsperson';
  material.defines = { ...poseDefines(close), ...(close ? { CROWD_FOLDS: '' } : {}) };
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
	vPicture = aDetail.xy;
	vStuff = aDetail.z * 65535.0;
	vTop = uCloth[ int( aStyle.x + 0.5 ) ];
	vBottom = uCloth[ int( aStyle.y + 0.5 ) ];
	vHair = uHair[ int( aStyle.z + 0.5 ) ];`,
    );
    vertex = replaceOnce(vertex, '#include <begin_vertex>', 'vec3 transformed = crowdPoint;');
    shader.vertexShader = vertex;

    let fragment = shader.fragmentShader;
    fragment = replaceOnce(
      fragment,
      '#include <map_fragment>',
      /* glsl */ `${FADE}
	float stuff = floor( vStuff + 0.5 );
	vec4 shape = texture2D( uDetail, vPicture );
	if ( stuff > 2.5 && stuff < 5.5 && ( stuff < 3.5 || stuff > 4.5 ) ) {
		// Single hairs are finer than a pixel, so their edge dissolves instead of ending in a line.
		float strand = fract( 52.9829189 * fract( dot( gl_FragCoord.xy, vec2( 0.00583715, 0.06711056 ) ) ) );
		if ( shape.b < 0.2 + 0.6 * strand ) discard;
	}
	vec3 surfaceColour = texture2D( uColour, vPicture ).rgb;
	// Clothes and hair are painted grey, and every person wears their own colours.
	if ( abs( stuff - 1.0 ) < 0.5 ) surfaceColour *= 2.0 * ( shape.b > 0.5 ? vTop : vBottom );
	else if ( abs( stuff - 3.0 ) < 0.5 ) surfaceColour *= 2.5 * vHair;
	diffuseColor.rgb = surfaceColour;`,
    );
    fragment = replaceOnce(
      fragment,
      '#include <normal_fragment_begin>',
      /* glsl */ `
	vec3 normal = normalize( vNormal ) * ( gl_FrontFacing ? 1.0 : -1.0 );
	#ifdef CROWD_FOLDS
	{
		// Folds and seams, read from the picture, as on the player's own body.
		vec2 lean = shape.xy * 2.0 - 1.0;
		vec3 stepX = dFdx( -vViewPosition );
		vec3 stepY = dFdy( -vViewPosition );
		vec2 pictureX = dFdx( vPicture );
		vec2 pictureY = dFdy( vPicture );
		vec3 acrossY = cross( stepY, normal );
		vec3 acrossX = cross( normal, stepX );
		vec3 along = acrossY * pictureX.x + acrossX * pictureY.x;
		vec3 down = acrossY * pictureX.y + acrossX * pictureY.y;
		float longest = max( dot( along, along ), dot( down, down ) );
		if ( longest > 0.0 ) normal = normalize( normal + ( along * lean.x - down * lean.y ) * inversesqrt( longest ) );
	}
	#endif
	vec3 nonPerturbedNormal = normal;`,
    );
    fragment = replaceOnce(
      fragment,
      '#include <aomap_fragment>',
      'reflectedLight.indirectDiffuse += diffuseColor.rgb * ( lampLight( vWorldPoint, 1.0 ) + streetBounce( 0.5 ) );',
    );
    shader.fragmentShader = fragment;
  };
  material.customProgramCacheKey = () => (close ? 'crowd-near' : 'crowd-far');
  return material;
}

function createShadowMaterial(crowd: CrowdUniforms, own: Record<string, IUniform>): MeshDepthMaterial {
  const material = new MeshDepthMaterial({ depthPacking: RGBADepthPacking, side: DoubleSide });
  material.name = 'Townsperson shadow';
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
  material.customProgramCacheKey = () => 'crowd-shadow';
  return material;
}
