import { MeshLambertMaterial, MeshStandardMaterial, type IUniform } from 'three';
import { STRUCTURE_LAYERS } from '../world/structures/ShapeBuilder';
import type { AverageColour, MaterialTextures } from './TerrainMaterial';
import { HEIGHT_FUNCTIONS, applyWorldShading, replaceOnce, type WorldUniforms } from './WorldShading';

/** Average colour of each photograph, in the order of STRUCTURE_LAYERS. House plaster is tinted further. */
export const STRUCTURE_COLOURS: readonly AverageColour[] = [
  [0.268, 0.246, 0.212],
  [0.2, 0.185, 0.16],
  [0.5, 0.5, 0.5],
  [0.225, 0.094, 0.052],
  [0.088, 0.064, 0.046],
];

export interface StructureUniforms extends Record<string, IUniform> {
  /** Share of windows with a light behind them, 0 to 1. */
  uLitWindows: IUniform<number>;
}

const VERTEX_DECLARATIONS = /* glsl */ `
attribute vec4 aLook;
#ifdef PLACED_APART
	// Doors drawn apart from their house take its colours from where the house stands.
	attribute vec2 aStandsAt;
#endif
varying vec4 vLook;
varying vec2 vPhotoUv;
varying vec3 vTint;
varying vec2 vAboveGround;
${HEIGHT_FUNCTIONS}

// Every house is painted a little differently, worked out from where it stands.
vec3 paintFor( float surface, float tone, vec3 chance ) {
	if ( surface < 1.5 ) {
		vec3 stone = surface < 0.5 ? vec3( 1.0 ) : vec3( 0.86 + chance.x * 0.28 );
		if ( tone > 3.5 ) return vec3( 0.7, 0.69, 0.68 );
		return tone > 2.5 ? vec3( 1.62, 1.55, 1.46 ) : stone;
	}
	if ( surface < 2.5 ) {
		if ( tone > 2.5 ) return vec3( 1.32, 1.28, 1.2 ) * ( 0.9 + chance.y * 0.12 );
		float pick = chance.x * 7.0;
		vec3 paint = pick < 2.0 ? vec3( 0.56, 0.5, 0.4 )
			: pick < 3.0 ? vec3( 0.5, 0.37, 0.2 )
			: pick < 4.0 ? vec3( 0.49, 0.36, 0.28 )
			: pick < 5.0 ? vec3( 0.58, 0.49, 0.33 )
			: pick < 6.0 ? vec3( 0.46, 0.45, 0.42 )
			: vec3( 0.39, 0.4, 0.32 );
		return paint * ( 0.86 + chance.y * 0.2 ) * 2.0;
	}
	if ( surface < 3.5 ) {
		if ( tone > 2.5 ) return vec3( 0.3, 0.72, 1.35 ) * 0.9;
		return mix( vec3( 0.66, 0.8, 0.95 ), vec3( 1.1, 1.02, 0.92 ), chance.z ) * ( 0.85 + chance.y * 0.25 );
	}
	if ( surface < 4.5 ) {
		if ( tone > 1.5 ) return vec3( 1.35, 1.55, 1.75 );
		if ( tone < 0.5 ) return vec3( 0.62, 0.6, 0.6 ) * ( 0.8 + chance.y * 0.5 );
		float pick = chance.z * 6.0;
		return pick < 1.0 ? vec3( 0.72, 1.3, 1.25 )
			: pick < 2.0 ? vec3( 0.75, 1.2, 1.75 )
			: pick < 3.0 ? vec3( 1.5, 0.74, 0.62 )
			: pick < 4.0 ? vec3( 1.5, 1.35, 1.05 )
			: pick < 5.0 ? vec3( 0.85, 0.9, 0.7 )
			: vec3( 1.1, 1.0, 0.95 );
	}
	if ( surface > 7.5 && surface < 8.5 ) {
		float pick = fract( chance.x * 7.0 + tone * 0.37 ) * 4.0;
		return pick < 1.0 ? vec3( 0.36, 0.07, 0.05 )
			: pick < 2.0 ? vec3( 0.42, 0.33, 0.17 )
			: pick < 3.0 ? vec3( 0.1, 0.17, 0.2 )
			: vec3( 0.13, 0.19, 0.08 );
	}
	return vec3( 1.0 );
}
`;

const FRAGMENT_FUNCTIONS = /* glsl */ `
precision highp sampler2DArray;
uniform sampler2DArray uStructureColour;
uniform sampler2DArray uStructureDetail;
uniform vec3 uStructureTints[ ${STRUCTURE_LAYERS.length} ];
uniform float uLitWindows;
uniform float uMotionTime;
varying vec4 vLook;
varying vec2 vPhotoUv;
varying vec3 vTint;
varying vec2 vAboveGround;

// What old window glass shows: a dim room, and a wavering reflection of sky and rooftops.
vec3 glassReflection( vec3 worldNormal, vec3 position ) {
	vec3 view = normalize( position - cameraPosition );
	vec2 ripple = texture2D( uNoise, ( position.xz + position.y ) / 2.3 ).rg - 0.5;
	vec3 bounced = reflect( view, normalize( worldNormal + vec3( ripple.x, ripple.y, ripple.x ) * 0.07 ) );
	float facing = clamp( -dot( view, worldNormal ), 0.0, 1.0 );
	float mirror = 0.05 + 0.95 * pow( 1.0 - facing, 5.0 );
	vec3 sky = skyLight( normalize( vec3( bounced.x, max( bounced.y, 0.02 ), bounced.z ) ), 0.62 );
	vec3 street = uAmbientColour * 0.09;
	return mix( street, sky, smoothstep( 0.1, 0.42, bounced.y ) ) * mirror;
}
`;

/**
 * While a thing changes from one shape to another, both are drawn, each in a complementary
 * share of the pixels: the per-copy `aFade` keeps the pixels whose dither value is below it,
 * and a negative `aFade` keeps those at or above minus it.
 */
const FADE_DECLARATIONS = /* glsl */ `
attribute float aFade;
varying float vFade;
`;

const FADE_TEST = /* glsl */ `
	{
		float dither = fract( 52.9829189 * fract( dot( gl_FragCoord.xy, vec2( 0.06711056, 0.00583715 ) ) ) );
		if ( vFade >= 0.0 ? dither >= vFade : dither < -vFade ) discard;
	}`;

/**
 * One material for everything people built: stone, plaster, timber, tiles, glass, iron and cloth.
 * @param fading for copies changing shape (see FADE_DECLARATIONS); leaving pixels out costs
 *   speed, so only those copies use it
 * @param placedApart for parts drawn apart from their building, such as doors that open: each
 *   copy then names where its building stands in an attribute `aStandsAt`
 */
export function createStructureMaterial(
  uniforms: WorldUniforms,
  textures: MaterialTextures,
  own: StructureUniforms,
  rich: boolean,
  fading = false,
  placedApart = false,
): MeshStandardMaterial | MeshLambertMaterial {
  const material = rich
    ? new MeshStandardMaterial({ roughness: 1, metalness: 0 })
    : new MeshLambertMaterial();
  if (placedApart) material.defines = { PLACED_APART: '' };
  const photographs: Record<string, IUniform> = {
    uStructureColour: { value: textures.colour },
    uStructureDetail: { value: textures.detail },
    uStructureTints: { value: textures.tints },
  };

  material.onBeforeCompile = (shader) => {
    applyWorldShading(shader, uniforms, {
      fragmentFunctions: `uniform vec3 uAmbientColour;\n${FRAGMENT_FUNCTIONS}`,
      airFromVertex: !rich,
      // Rooftops stand above the shadows that houses throw on the ground. Rooms are inside those
      // shadows, so there only the sharp shadow map says where sunlight falls in at a window.
      sunlight: 'sunlightReaching( vWorldPoint, max( smoothstep( 3.0, 8.0, vAboveGround.x ), indoors ) )',
    });
    Object.assign(shader.uniforms, photographs, own);

    let vertex = shader.vertexShader;
    vertex = replaceOnce(vertex, '#include <common>', `#include <common>\n${VERTEX_DECLARATIONS}${fading ? FADE_DECLARATIONS : ''}`);
    vertex = replaceOnce(
      vertex,
      '#include <begin_vertex>',
      /* glsl */ `#include <begin_vertex>
	${fading ? 'vFade = aFade;' : ''}
	vLook = aLook;
	vPhotoUv = uv;
	#if defined( PLACED_APART )
		vec2 standsAt = aStandsAt;
		vec3 placed = ( instanceMatrix * vec4( position, 1.0 ) ).xyz;
	#elif defined( USE_INSTANCING )
		vec2 standsAt = instanceMatrix[ 3 ].xz;
		vec3 placed = ( instanceMatrix * vec4( position, 1.0 ) ).xyz;
	#else
		vec2 standsAt = vec2( 3.7, 9.1 );
		vec3 placed = position;
	#endif
	vec3 chance = fract( sin( vec3( dot( standsAt, vec2( 12.9898, 78.233 ) ), dot( standsAt, vec2( 39.346, 11.135 ) ), dot( standsAt, vec2( 73.156, 52.235 ) ) ) ) * 43758.5453 );
	vTint = paintFor( floor( aLook.x + 0.5 ), aLook.y, chance );
	vAboveGround = vec2( placed.y - groundHeight( placed.xz ), chance.y );`,
    );
    shader.vertexShader = vertex;

    let fragment = shader.fragmentShader;
    if (fading) {
      fragment = replaceOnce(fragment, '#include <common>', '#include <common>\nvarying float vFade;');
      fragment = replaceOnce(fragment, '#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>${FADE_TEST}`);
    }
    fragment = replaceOnce(
      fragment,
      '#include <map_fragment>',
      /* glsl */ `
	float surfaceLayer = floor( vLook.x + 0.5 );
	// Rooms are marked by the number that tells lit windows apart, which nothing else uses.
	float indoors = surfaceLayer > 4.5 && surfaceLayer < 5.5 ? 0.0 : step( 0.5, vLook.w );
	float openness = vLook.z;
	float surfaceRoughness = 0.9;
	vec2 lean = vec2( 0.0 );
	vec3 ownLight = vec3( 0.0 );
	float above = vAboveGround.x;
	if ( surfaceLayer < 4.5 ) {
		vec4 photo = texture( uStructureColour, vec3( vPhotoUv, surfaceLayer ) );
		vec4 detail = texture( uStructureDetail, vec3( vPhotoUv, surfaceLayer ) );
		vec3 stuff = photo.rgb * uStructureTints[ int( surfaceLayer ) ];
		float overgrown = 0.0;
		vec4 patches = texture2D( uNoise, vPhotoUv * 0.12 + vAboveGround.y * vec2( 7.1, 3.3 ) );
		if ( surfaceLayer < 0.5 ) {
			// Broad stains hide that the photograph repeats. Rain has drawn dark streaks down
			// the stone, and moss creeps up from the foot.
			vec4 stains = texture2D( uNoise, vec2( ( vWorldPoint.x - vWorldPoint.z ) / 71.0, vWorldPoint.y / 53.0 ) );
			float streak = texture2D( uNoise, vec2( ( vWorldPoint.x + vWorldPoint.z ) / 47.0, vWorldPoint.y / 260.0 ) ).g;
			float weathered = vTint.r > 1.2 ? 0.4 : 1.0;
			stuff *= mix( 1.0, 0.72, smoothstep( 0.48, 0.8, streak ) * smoothstep( 1.0, 9.0, above ) * weathered );
			stuff *= mix( 1.0, ( 0.78 + patches.r * 0.4 ) * ( 0.74 + stains.b * 0.52 ), weathered );
			overgrown = smoothstep( 0.5, 0.8, patches.g + 0.3 * ( 1.0 - smoothstep( 0.0, 5.0, above ) ) ) * ( 1.0 - smoothstep( 2.0, 9.0, above ) ) * 0.6 * weathered * ( 1.0 - indoors );
		} else if ( surfaceLayer > 1.5 && surfaceLayer < 2.5 ) {
			// Lime wash hides most of the photo's colour; dirt splashes up from the street.
			float grey = dot( stuff, vec3( 0.3, 0.6, 0.1 ) );
			stuff = mix( vec3( grey ), stuff, 0.25 );
			stuff = mix( vec3( 0.5 ), stuff, 0.62 );
			stuff *= 0.84 + patches.r * 0.32;
		} else if ( surfaceLayer > 2.5 && surfaceLayer < 3.5 ) {
			stuff *= 0.62 + patches.r * 0.8;
			overgrown = smoothstep( 0.52, 0.78, patches.g + ( photo.a - 0.5 ) * 0.2 ) * 0.5 * ( 1.0 - indoors );
		}
		diffuseColor.rgb = mix( stuff * vTint, vec3( 0.066, 0.07, 0.034 ) * ( 0.65 + photo.a * 0.7 ), overgrown );
		// Splashes of mud on the lowest part of every wall.
		float mud = ( 1.0 - smoothstep( 0.1, 0.9, above + ( patches.b - 0.5 ) * 0.7 ) ) * step( surfaceLayer, 2.5 ) * ( 1.0 - indoors );
		diffuseColor.rgb = mix( diffuseColor.rgb, vec3( 0.085, 0.07, 0.052 ), mud * 0.55 );
		lean = detail.xy * 2.0 - 1.0;
		surfaceRoughness = detail.z;
		openness *= mix( 1.0, detail.w, 0.8 );
	} else if ( surfaceLayer < 5.5 ) {
		// Glass set in bars. The tone says how many panes there are: across + up * 8.
		vec2 panes = vec2( mod( vLook.y + 0.5, 8.0 ) - 0.5, floor( ( vLook.y + 0.5 ) / 8.0 ) );
		vec2 blur = max( fwidth( vPhotoUv ), vec2( 1e-4 ) );
		vec2 toEdge = min( vPhotoUv, 1.0 - vPhotoUv );
		vec2 toBar = abs( fract( vPhotoUv * panes + 0.5 ) - 0.5 ) / panes;
		vec2 bars = 1.0 - smoothstep( vec2( 0.016, 0.012 ) - blur * 0.5, vec2( 0.016, 0.012 ) + blur, toBar );
		vec2 rim = 1.0 - smoothstep( vec2( 0.07, 0.05 ) - blur * 0.5, vec2( 0.07, 0.05 ) + blur, toEdge );
		float bar = max( max( bars.x, bars.y ), max( rim.x, rim.y ) );
		float chance = fract( vLook.w * 7.31 + vAboveGround.y * 13.7 );
		// By day a pale curtain shows in some windows; at night a lamp burns in some.
		float curtain = step( 0.55, fract( chance * 5.7 ) ) * smoothstep( 0.42, 0.5, abs( vPhotoUv.x - 0.5 ) + 0.17 * sin( vPhotoUv.y * 2.6 ) );
		float lit = 1.0 - smoothstep( uLitWindows - 0.02, uLitWindows + 0.001, chance + 0.001 );
		diffuseColor.rgb = mix( mix( vec3( 0.012, 0.011, 0.01 ), vec3( 0.2, 0.18, 0.15 ), curtain * 0.5 ), vec3( 0.21, 0.185, 0.15 ) * vTint, bar );
		vec3 outward = transformNormalByInverseViewMatrix( normalize( vNormal ), viewMatrix );
		ownLight = glassReflection( outward, vWorldPoint ) * ( 1.0 - bar );
		float glow = 0.55 + 0.75 * exp( -3.5 * length( ( vPhotoUv - vec2( 0.5, 0.36 ) ) * vec2( 0.9, 1.2 ) ) );
		ownLight += vec3( 1.0, 0.43, 0.12 ) * lit * glow * ( 1.0 - bar ) * ( 0.5 + 0.5 * fract( chance * 31.0 ) ) * ( 1.0 - curtain * 0.35 ) * 0.026;
		surfaceRoughness = mix( 0.25, 0.8, bar );
	} else if ( surfaceLayer < 6.5 ) {
		diffuseColor.rgb = vec3( 0.026, 0.025, 0.024 );
		surfaceRoughness = 0.55;
	} else if ( surfaceLayer < 7.5 ) {
		// Indoors an unlit lantern's glass looks dark against the whitewash.
		diffuseColor.rgb = mix( vec3( 0.3, 0.27, 0.2 ), vec3( 0.06, 0.055, 0.045 ), indoors );
		ownLight = vec3( 1.0, 0.5, 0.17 ) * uLampPower * 0.11;
	} else if ( surfaceLayer < 8.5 ) {
		float weave = texture2D( uNoise, vPhotoUv * 0.9 ).g;
		float stripe = step( 0.5, fract( vPhotoUv.x * 1.6 ) );
		diffuseColor.rgb = mix( vTint, vec3( 0.46, 0.42, 0.34 ), stripe ) * ( 0.75 + weave * 0.4 );
	} else if ( surfaceLayer < 9.5 ) {
		// Embers glow brightest in their middle, and brighten and fade as air reaches them.
		vec2 spot = vWorldPoint.xz * 3.1;
		float heat = texture2D( uNoise, spot + vec2( 0.13, 0.07 ) * uMotionTime ).r * texture2D( uNoise, spot * 0.37 - vec2( 0.05, 0.11 ) * uMotionTime ).g;
		diffuseColor.rgb = vec3( 0.04, 0.035, 0.03 );
		ownLight = vec3( 1.0, 0.32, 0.07 ) * smoothstep( 0.12, 0.5, heat ) * 0.06;
	} else {
		float strands = texture2D( uNoise, vPhotoUv * vec2( 2.7, 0.35 ) ).r;
		float grain = texture2D( uNoise, vPhotoUv * 1.9 ).g;
		diffuseColor.rgb = mix( vec3( 0.36, 0.28, 0.13 ), vec3( 0.58, 0.48, 0.25 ), strands ) * ( 0.75 + grain * 0.4 );
		if ( vLook.y > 0.5 ) diffuseColor.rgb = mix( diffuseColor.rgb, vec3( 0.3, 0.25, 0.18 ), 0.7 );
	}`,
    );
    if (rich) {
      fragment = replaceOnce(
        fragment,
        '#include <roughnessmap_fragment>',
        'float roughnessFactor = clamp( surfaceRoughness, 0.2, 1.0 );',
      );
    }
    fragment = replaceOnce(
      fragment,
      '#include <normal_fragment_begin>',
      /* glsl */ `
	vec3 normal = normalize( vNormal );
	{
		// Which way the photograph runs across the surface, found from how it changes per pixel.
		vec3 stepX = dFdx( -vViewPosition );
		vec3 stepY = dFdy( -vViewPosition );
		vec2 photoX = dFdx( vPhotoUv );
		vec2 photoY = dFdy( vPhotoUv );
		vec3 acrossY = cross( stepY, normal );
		vec3 acrossX = cross( normal, stepX );
		vec3 along = acrossY * photoX.x + acrossX * photoY.x;
		vec3 down = acrossY * photoX.y + acrossX * photoY.y;
		float longest = max( dot( along, along ), dot( down, down ) );
		if ( longest > 0.0 ) normal = normalize( normal + ( along * lean.x - down * lean.y ) * inversesqrt( longest ) * 1.15 );
	}
	vec3 nonPerturbedNormal = normal;`,
    );
    fragment = replaceOnce(
      fragment,
      '#include <aomap_fragment>',
      /* glsl */ `
	reflectedLight.indirectDiffuse *= openness;
	reflectedLight.indirectSpecular *= openness;
	reflectedLight.indirectDiffuse += diffuseColor.rgb * openness * streetBounce( 1.0 - 0.6 * smoothstep( 4.0, 14.0, above ) );
	// Street lamps do not shine through walls. Indoors at night the room's fire or lantern
	// burns instead, brightest close by (the part of the mark above 1), and flickers a little.
	reflectedLight.indirectDiffuse += diffuseColor.rgb * lampLight( vWorldPoint, above ) * ( 1.0 - indoors );
	float nearLamp = clamp( vLook.w - 1.0, 0.0, 1.0 );
	float flicker = 0.94 + 0.06 * sin( uMotionTime * 9.3 ) * sin( uMotionTime * 5.1 + 1.7 );
	reflectedLight.indirectDiffuse += diffuseColor.rgb * vec3( 0.04, 0.024, 0.011 ) * uLampPower * ( 0.35 + uLitWindows ) * ( 0.02 + 1.2 * nearLamp * sqrt( nearLamp ) ) * flicker * indoors;
	totalEmissiveRadiance += ownLight;`,
    );
    shader.fragmentShader = fragment;
  };
  material.name = fading ? 'Structure changing shape' : placedApart ? 'Doors' : 'Structure';
  material.customProgramCacheKey = () => `structure-${rich ? 'rich' : 'plain'}${fading ? '-fading' : ''}${placedApart ? '-apart' : ''}`;
  return material;
}
