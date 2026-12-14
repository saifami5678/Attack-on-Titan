import {
  DoubleSide,
  MeshDepthMaterial,
  MeshLambertMaterial,
  RGBADepthPacking,
  type DataArrayTexture,
  type IUniform,
  type Vector4,
} from 'three';
import { TREE_PICTURE_SIZE } from './TreeTextures';
import {
  CLOUD_FUNCTIONS,
  SUNLIGHT_FUNCTIONS,
  applyWorldShading,
  replaceOnce,
  type WorldUniforms,
} from './WorldShading';

/** Values every tree shader shares. */
export interface TreeUniforms extends Record<string, IUniform> {
  uTreePictures: IUniform<DataArrayTexture>;
  /** Where solid trees give way to flat pictures: start, end; then the zoom factor. */
  uTreeFade: IUniform<Vector4>;
}

/** How pictures become leaves, shared by solid trees and the flat pictures of them. */
export const TREE_PICTURE_FUNCTIONS = /* glsl */ `
precision highp sampler2DArray;
uniform sampler2DArray uTreePictures;

// Leaves vanish when a picture shrinks, because their outlines blur away. Making blurred
// outlines a little more solid keeps far trees as full as near ones.
float leafOutline( float alpha, vec2 uv ) {
	vec2 dx = dFdx( uv ) * ${TREE_PICTURE_SIZE.toFixed(1)};
	vec2 dy = dFdy( uv ) * ${TREE_PICTURE_SIZE.toFixed(1)};
	float blurLevel = max( 0.0, 0.5 * log2( max( dot( dx, dx ), dot( dy, dy ) ) + 1e-6 ) );
	return alpha * ( 1.0 + blurLevel * 0.3 );
}

vec3 treeColour( vec4 picture, float layer, vec2 variety ) {
	if ( layer > 2.5 ) return picture.rgb * vec3( 0.5, 0.47, 0.42 );
	if ( layer > 1.5 ) return picture.rgb * vec3( 0.52, 0.46, 0.42 );
	vec3 tint = layer > 0.5
		? mix( vec3( 0.32, 0.345, 0.5 ), vec3( 0.47, 0.4, 0.5 ), variety.x )
		: mix( vec3( 0.46, 0.52, 0.72 ), vec3( 0.66, 0.62, 0.66 ), variety.x );
	return picture.rgb * tint * ( 0.82 + variety.y * 0.36 );
}
`;

/** Some trees are broad, others slender. Worked out from their turn, here and in the shaders alike. */
export function treeWidth(yaw: number): number {
  return 0.84 + 0.36 * ((yaw * 1.37) % 1);
}

/** Every tree gets its own shade of green from where it stands. */
export const TREE_VARIETY = /* glsl */ `
float treeWidth( float yaw ) {
	return 0.84 + 0.36 * fract( yaw * 1.37 );
}
vec2 treeVariety( vec2 root ) {
	return fract( sin( vec2( dot( root, vec2( 12.9898, 78.233 ) ), dot( root, vec2( 39.346, 11.135 ) ) ) ) * 43758.5453 );
}
`;

const WIND = /* glsl */ `
	vec3 treeRoot = instanceMatrix[ 3 ].xyz;
	float treeSize = length( instanceMatrix[ 1 ].xyz );
	float treeGust = textureLod( uNoise, treeRoot.xz / 62.0 - vec2( 0.055, 0.032 ) * uMotionTime, 0.0 ).r;
	float treeSway = sin( uMotionTime * 0.9 + treeRoot.x * 0.31 + treeRoot.z * 0.17 ) * 0.5 + 0.5;
	float leafTremble = sin( uMotionTime * 3.7 + position.x * 2.1 + position.y * 1.3 + position.z * 2.7 + treeRoot.x );
	vec3 windPush = vec3( 0.86, 0.0, 0.5 ) * ( treeGust * ( 0.35 + 0.65 * treeSway ) + leafTremble * treeGust * 0.35 ) * aTraits.z;
	// The wind blows in world directions; undo the tree's own turn before adding it.
	transformed += ( vec4( windPush, 0.0 ) * instanceMatrix ).xyz / ( treeSize * length( instanceMatrix[ 0 ].xyz ) );
`;

const VERTEX_DECLARATIONS = /* glsl */ `
attribute vec3 aTraits;
varying vec2 vLeafUv;
varying vec2 vLeafTraits;
uniform sampler2D uNoise;
uniform float uMotionTime;
`;

export function createTreeMaterial(
  uniforms: WorldUniforms,
  own: TreeUniforms,
  fading: boolean,
): MeshLambertMaterial {
  const material = new MeshLambertMaterial({ side: DoubleSide });
  material.name = fading ? 'TreeMiddle' : 'TreeNear';
  material.onBeforeCompile = (shader) => {
    applyWorldShading(shader, uniforms, {
      sunlightFromVertex: 'vTreeSunlight',
      fragmentFunctions: /* glsl */ `
varying vec2 vLeafUv;
varying vec2 vLeafTraits;
varying float vTreeSunlight;
varying vec2 vTreeVariety;
varying float vTreeFade;
${TREE_PICTURE_FUNCTIONS}`,
    });
    Object.assign(shader.uniforms, own);
    let vertex = shader.vertexShader;
    vertex = replaceOnce(
      vertex,
      '#include <common>',
      `#include <common>
${VERTEX_DECLARATIONS}
uniform vec4 uTreeFade;
varying float vTreeSunlight;
varying vec2 vTreeVariety;
varying float vTreeFade;
${CLOUD_FUNCTIONS}
${SUNLIGHT_FUNCTIONS}
${TREE_VARIETY}`,
    );
    vertex = replaceOnce(
      vertex,
      '#include <begin_vertex>',
      /* glsl */ `#include <begin_vertex>
	${WIND}
	vLeafUv = uv;
	vLeafTraits = aTraits.xy;
	vTreeVariety = treeVariety( treeRoot.xz );
	vTreeSunlight = sunlightReaching( treeRoot + vec3( 0.0, position.y * treeSize + 2.0, 0.0 ), smoothstep( 1.0, 9.0, position.y * treeSize ) );
	vTreeFade = smoothstep( uTreeFade.x, uTreeFade.y, distance( cameraPosition, treeRoot ) * uTreeFade.z );`,
    );
    shader.vertexShader = vertex;

    let fragment = shader.fragmentShader;
    fragment = replaceOnce(
      fragment,
      '#include <map_fragment>',
      /* glsl */ `
	${fading ? 'if ( fract( 52.9829189 * fract( dot( gl_FragCoord.xy, vec2( 0.06711056, 0.00583715 ) ) ) ) < vTreeFade * 2.0 - 1.0 ) discard;' : ''}
	float leafLayer = floor( vLeafTraits.x + 0.5 );
	vec4 picture = texture( uTreePictures, vec3( vLeafUv, leafLayer ) );
	float leafAlpha = leafOutline( picture.a, vLeafUv );
	if ( leafLayer > 0.5 && leafLayer < 1.5 ) {
		// A flat spray of leaves seen along its edge would look like a streak, so it disappears.
		vec3 acrossCard = cross( dFdx( vViewPosition ), dFdy( vViewPosition ) );
		leafAlpha *= smoothstep( 0.12, 0.34, abs( dot( normalize( acrossCard + 1e-9 ), normalize( vViewPosition ) ) ) );
	}
	if ( leafLayer < 1.5 && leafAlpha < 0.42 ) discard;
	diffuseColor.rgb = treeColour( picture, leafLayer, vTreeVariety );
	float leafShade = vLeafTraits.y;`,
    );
    fragment = replaceOnce(
      fragment,
      '#include <normal_fragment_begin>',
      /* glsl */ `
	// Leaves are lit as part of a soft round crown, not as flat cards.
	vec3 normal = normalize( vNormal );
	if ( leafLayer > 1.5 ) {
		// Cracks in the bark catch the light.
		vec3 acrossX = dFdx( vViewPosition );
		vec3 acrossY = dFdy( vViewPosition );
		float rise = picture.a * 0.035;
		vec3 r1 = cross( acrossY, normal );
		vec3 r2 = cross( normal, acrossX );
		float area = dot( acrossX, r1 );
		vec3 slope = sign( area ) * ( dFdx( rise ) * r1 + dFdy( rise ) * r2 );
		normal = normalize( abs( area ) * normal + slope );
	}
	vec3 nonPerturbedNormal = normal;`,
    );
    fragment = replaceOnce(
      fragment,
      '#include <aomap_fragment>',
      /* glsl */ `
	reflectedLight.indirectDiffuse *= leafShade;
	reflectedLight.directDiffuse *= mix( 0.35, 1.0, leafShade );
	// Sunlight bounces from leaf to leaf, so even the inside of a crown is not black.
	reflectedLight.indirectDiffuse += uLightColour * vTreeSunlight * diffuseColor.rgb * vec3( 1.0, 1.05, 0.7 ) * 0.035 * leafShade;
	#if NUM_DIR_LIGHTS > 0
		if ( leafLayer < 1.5 ) {
			// Thin leaves glow when the sun is behind them.
			float behind = max( 0.0, dot( normalize( vViewPosition ), -directLight.direction ) );
			vec3 through = leafLayer > 0.5 ? vec3( 1.1, 1.2, 0.5 ) : vec3( 0.6, 0.7, 0.4 );
			reflectedLight.directDiffuse += directLight.color * diffuseColor.rgb * through * ( 0.04 + 0.34 * behind * behind * behind ) * leafShade;
		}
	#endif`,
    );
    shader.fragmentShader = fragment;
  };
  material.customProgramCacheKey = () => `tree-${fading ? 'fading' : 'near'}`;
  return material;
}

/** Draws trees into the shadow map, with light passing between the leaves. */
export function createTreeDepthMaterial(uniforms: WorldUniforms, own: TreeUniforms): MeshDepthMaterial {
  const material = new MeshDepthMaterial({ depthPacking: RGBADepthPacking, side: DoubleSide });
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms, own);
    let vertex = shader.vertexShader;
    vertex = replaceOnce(vertex, '#include <common>', `#include <common>\n${VERTEX_DECLARATIONS}`);
    vertex = replaceOnce(
      vertex,
      '#include <begin_vertex>',
      `#include <begin_vertex>\n${WIND}\nvLeafUv = uv;\nvLeafTraits = aTraits.xy;`,
    );
    shader.vertexShader = vertex;
    let fragment = shader.fragmentShader;
    fragment = replaceOnce(
      fragment,
      '#include <common>',
      `#include <common>\nvarying vec2 vLeafUv;\nvarying vec2 vLeafTraits;\n${TREE_PICTURE_FUNCTIONS}`,
    );
    fragment = replaceOnce(
      fragment,
      '#include <map_fragment>',
      /* glsl */ `
	float leafLayer = floor( vLeafTraits.x + 0.5 );
	if ( leafLayer < 1.5 && leafOutline( texture( uTreePictures, vec3( vLeafUv, leafLayer ) ).a, vLeafUv ) < 0.45 ) discard;`,
    );
    shader.fragmentShader = fragment;
  };
  material.customProgramCacheKey = () => 'tree-depth';
  return material;
}
