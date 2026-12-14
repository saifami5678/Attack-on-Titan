import {
  DataArrayTexture,
  LinearFilter,
  LinearMipmapLinearFilter,
  MeshLambertMaterial,
  MeshStandardMaterial,
  NoColorSpace,
  RGBAFormat,
  RepeatWrapping,
  SRGBColorSpace,
  UnsignedByteType,
  Vector3,
  type IUniform,
} from 'three';
import type { MaterialTextureData } from '../workers/protocol';
import { GROUND_LAYERS, GROUND_LIMITS } from '../world/GroundRules';
import { applyWorldShading, replaceOnce, type WorldUniforms } from './WorldShading';

/** Photographed materials, stacked in two layered images. */
export interface MaterialTextures {
  colour: DataArrayTexture;
  detail: DataArrayTexture;
  /** Multiplier per layer that shifts each photo to its intended overall colour. */
  tints: Vector3[];
}

export type AverageColour = readonly [number, number, number];

/** Realistic average colours for each layer. The photos supply the detail, these the overall tone. */
export const GROUND_COLOURS: readonly AverageColour[] = [
  [0.085, 0.1, 0.038],
  [0.1, 0.1, 0.031],
  [0.15, 0.137, 0.118],
  [0.178, 0.172, 0.162],
  [0.8, 0.83, 0.88],
  [0.175, 0.165, 0.148],
  [0.178, 0.137, 0.092],
  [0.074, 0.055, 0.031],
  [0.168, 0.155, 0.13],
];

function createArrayTexture(
  data: Uint8Array<ArrayBuffer>,
  size: number,
  layers: number,
  isColour: boolean,
  anisotropy: number,
): DataArrayTexture {
  const texture = new DataArrayTexture(data, size, size, layers);
  texture.format = RGBAFormat;
  texture.type = UnsignedByteType;
  texture.colorSpace = isColour ? SRGBColorSpace : NoColorSpace;
  texture.wrapS = RepeatWrapping;
  texture.wrapT = RepeatWrapping;
  texture.magFilter = LinearFilter;
  texture.minFilter = LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = anisotropy;
  texture.needsUpdate = true;
  // Once the graphics chip has its copy, release ours: it saves tens of megabytes.
  texture.onUpdate = () => {
    texture.image.data = null;
    texture.onUpdate = null;
  };
  return texture;
}

export function createMaterialTextures(
  data: MaterialTextureData,
  colours: readonly AverageColour[],
  anisotropy: number,
): MaterialTextures {
  const tints = colours.map(
    (target, i) =>
      new Vector3(
        target[0] / Math.max(0.005, data.averages[i * 3]),
        target[1] / Math.max(0.005, data.averages[i * 3 + 1]),
        target[2] / Math.max(0.005, data.averages[i * 3 + 2]),
      ),
  );
  return {
    colour: createArrayTexture(data.colour, data.size, data.layers, true, anisotropy),
    detail: createArrayTexture(data.detail, data.size, data.layers, false, anisotropy),
    tints,
  };
}

const limit = (value: number): string => value.toFixed(4);

/** Declares the texture arrays; also used by the rock material. */
export const GROUND_TEXTURE_PARS = /* glsl */ `
precision highp sampler2DArray;
uniform sampler2DArray uGroundColour;
uniform sampler2DArray uGroundDetail;
uniform vec3 uGroundTints[ ${GROUND_LAYERS.length} ];
`;

const TERRAIN_FUNCTIONS = /* glsl */ `
${GROUND_TEXTURE_PARS}
uniform sampler2D uSurface;
uniform float uTreeReach;
float canopyLight = 1.0;

struct Ground {
	vec3 colour;
	vec3 bump;
	float roughness;
	float occlusion;
	float total;
};

// Adds one photographed material. Where materials meet, the taller parts of each
// win, so grass fills the gaps between stones instead of fading over them.
void addLayer( inout Ground ground, int layer, float amount, vec2 uv, vec2 uvX, vec2 uvY, int plane, vec3 tint, float bumpiness ) {
	vec3 at = vec3( uv, float( layer ) );
	#ifdef RICH_GROUND
		vec4 photo = textureGrad( uGroundColour, at, uvX, uvY );
		vec4 detail = textureGrad( uGroundDetail, at, uvX, uvY );
	#else
		// Choosing the sharpness by hand is far cheaper on built-in graphics than textureGrad.
		float longest = max( dot( uvX, uvX ), dot( uvY, uvY ) );
		float shortest = min( dot( uvX, uvX ), dot( uvY, uvY ) );
		float blurLevel = log2( float( textureSize( uGroundColour, 0 ).x ) ) + 0.5 * log2( max( longest, 1e-12 ) )
			- min( 1.0, 0.25 * log2( max( longest, 1e-12 ) / max( shortest, 1e-12 ) ) );
		vec4 photo = textureLod( uGroundColour, at, blurLevel );
		// Far away, bumps average out to nothing, so only rock still needs them.
		vec4 detail = vec4( 0.5, 0.5, 0.9, 0.88 );
		if ( layer == 3 || blurLevel < 4.0 ) detail = textureLod( uGroundDetail, at, blurLevel );
	#endif
	float weight = amount * exp( ( photo.a - 0.5 ) * 5.0 * ( 1.0 - amount * 0.8 ) );
	vec2 lean = ( detail.xy * 2.0 - 1.0 ) * bumpiness;
	// Planes: 0 = from above, 1 = facing east/west, 2 = facing north/south, 3 = from above, turned 90 degrees.
	vec3 bump = plane == 0 ? vec3( lean.x, 0.0, -lean.y )
		: plane == 1 ? vec3( 0.0, lean.y, lean.x )
		: plane == 2 ? vec3( lean.x, lean.y, 0.0 )
		: vec3( -lean.y, 0.0, lean.x );
	vec3 shift = uGroundTints[ layer ];
	if ( layer < 2 ) {
		// Only plants take the plant colour; grey stones between them stay grey.
		float strongest = max( photo.r, max( photo.g, photo.b ) );
		float colourful = ( strongest - min( photo.r, min( photo.g, photo.b ) ) ) / max( strongest, 0.01 );
		shift = mix( vec3( 1.08, 1.0, 0.8 ) * dot( shift, vec3( 0.3, 0.6, 0.1 ) ), shift, smoothstep( 0.22, 0.6, colourful ) );
	}
	// Last autumn's leaves have lost most of their colour.
	if ( layer == 7 ) photo.rgb = mix( photo.rgb, vec3( dot( photo.rgb, vec3( 0.3, 0.6, 0.1 ) ) ) * vec3( 1.12, 1.0, 0.82 ), 0.6 );
	// Chips of brick and shell on the roads are too colourful for a country track.
	if ( layer == 6 ) photo.rgb = mix( photo.rgb, vec3( dot( photo.rgb, vec3( 0.3, 0.6, 0.1 ) ) ) * vec3( 1.06, 1.0, 0.92 ), 0.6 );
	// Cracks between stones hold shadow and dirt.
	if ( layer == 2 || layer == 3 ) shift *= 0.45 + 1.1 * photo.a;
	ground.colour += photo.rgb * shift * tint * weight;
	ground.bump += bump * weight;
	ground.roughness += detail.z * weight;
	ground.occlusion += detail.w * weight;
	ground.total += weight;
}

// "overall" is the steepness of the surrounding hillside, which decides what grows there.
Ground describeGround( vec3 p, vec3 up, float overall, float flow, Site site, float viewDistance, float dither ) {
	vec4 wide = texture2D( uNoise, p.xz / 1270.0 );
	vec4 close = texture2D( uNoise, p.xz / 173.0 );
	float steep = mix( overall, 1.0 - up.y, 0.28 ) + ( close.r - 0.5 ) * 0.08 + ( wide.b - 0.5 ) * 0.05;

	float rock = smoothstep( ${limit(GROUND_LIMITS.rockStart)}, ${limit(GROUND_LIMITS.rockFull)}, steep );
	float snow = smoothstep( ${limit(GROUND_LIMITS.snowStart)}, ${limit(GROUND_LIMITS.snowFull)}, p.y + ( close.r - 0.5 ) * 150.0 + ( wide.r - 0.5 ) * 130.0 )
		* ( 1.0 - smoothstep( ${limit(GROUND_LIMITS.snowSlopeStart)}, ${limit(GROUND_LIMITS.snowSlopeFull)}, steep ) );
	float scree = max(
		smoothstep( ${limit(GROUND_LIMITS.screeStart)}, ${limit(GROUND_LIMITS.screeFull)}, steep ),
		smoothstep( 0.72, 0.92, flow + ( close.b - 0.5 ) * 0.3 )
	);
	float alpine = smoothstep( ${limit(GROUND_LIMITS.alpineStart)}, ${limit(GROUND_LIMITS.alpineFull)}, p.y + ( close.b - 0.5 ) * 160.0 );
	float moss = clamp( smoothstep( 0.02, 0.07, steep ) * 0.75 + alpine + ( wide.g - 0.55 ) * 0.5, 0.0, 1.0 );

	// People's work and water come first, then the natural ground fills what is left.
	vec4 fine = texture2D( uNoise, p.xz / 11.0 );
	float pavingAmount = smoothstep( -0.16, 0.16, site.paving + ( fine.r - 0.5 ) * 0.7 );
	float roadAmount = smoothstep( -0.75, 0.35, site.road + ( fine.r - 0.5 ) * 2.6 + ( close.a - 0.5 ) * 0.6 ) * ( 1.0 - pavingAmount );
	float bedAmount = ( 1.0 - smoothstep( 0.05, 0.55, site.dry + ( fine.b - 0.5 ) * 0.7 ) ) * ( 1.0 - pavingAmount - roadAmount );
	float settled = 1.0 - pavingAmount - roadAmount - bedAmount;
	snow *= settled;
	float left = settled - snow;
	float rockAmount = rock * left;
	left -= rockAmount;
	float screeAmount = scree * left;
	left -= screeAmount;
	float litterAmount = smoothstep( 0.3, 0.75, site.canopy + ( fine.r - 0.5 ) * 0.7 ) * 0.92 * left;
	left -= litterAmount;
	float mossAmount = moss * left;
	float grassAmount = left - mossAmount;

	vec3 meadow = meadowColour( wide, close, flow );
	vec3 meadowTint = meadow / vec3( 0.085, 0.1, 0.038 );
	vec3 mossTint = mix( meadow, vec3( 0.1, 0.1, 0.031 ), 0.35 + alpine * 0.4 ) / vec3( 0.1, 0.1, 0.031 );
	float stoneTone = 0.8 + close.g * 0.45;

	Ground ground = Ground( vec3( 0.0 ), vec3( 0.0 ), 0.0, 0.0, 1e-4 );
	vec3 dx = dFdx( p );
	vec3 dy = dFdy( p );

	// Seen from afar, fine photo tiles turn into an obvious repeating pattern, so a
	// larger print of the same photo takes over with distance.
	float farness = smoothstep( 14.0, 70.0, viewDistance );
	#ifdef RICH_GROUND
		float nearShare = 1.0 - farness;
		float farShare = farness;
	#else
		float farShare = step( dither, farness );
		float nearShare = 1.0 - farShare;
	#endif

	if ( grassAmount > 0.01 ) {
		if ( nearShare > 0.01 ) addLayer( ground, 0, grassAmount * nearShare, p.xz / 2.3, dx.xz / 2.3, dy.xz / 2.3, 0, meadowTint, 0.9 );
		if ( farShare > 0.01 ) addLayer( ground, 0, grassAmount * farShare, p.zx / 17.0, dx.zx / 17.0, dy.zx / 17.0, 3, meadowTint, 0.7 );
	}
	if ( mossAmount > 0.01 ) {
		// The stones in this photo are easy to recognise, so its print size changes twice with distance.
		float reach = viewDistance * ( 0.7 + dither * 0.6 );
		if ( reach < 70.0 ) addLayer( ground, 1, mossAmount, p.xz / 12.0, dx.xz / 12.0, dy.xz / 12.0, 0, mossTint, 0.9 );
		else if ( reach < 320.0 ) addLayer( ground, 1, mossAmount, p.zx / 41.0, dx.zx / 41.0, dy.zx / 41.0, 3, mossTint, 0.8 );
		else addLayer( ground, 1, mossAmount, p.xz / 173.0, dx.xz / 173.0, dy.xz / 173.0, 0, mossTint, 0.8 );
	}
	if ( screeAmount > 0.01 ) {
		if ( nearShare > 0.01 ) addLayer( ground, 2, screeAmount * nearShare, p.xz / 2.6, dx.xz / 2.6, dy.xz / 2.6, 0, vec3( stoneTone ), 1.0 );
		if ( farShare > 0.01 ) addLayer( ground, 2, screeAmount * farShare, p.zx / 15.0, dx.zx / 15.0, dy.zx / 15.0, 3, vec3( stoneTone ), 0.8 );
	}
	if ( rockAmount > 0.01 ) {
		// Cliffs are textured from the side they face, otherwise the photo would smear.
		vec3 facing = pow( abs( up ), vec3( 5.0 ) );
		facing.y *= 0.5;
		facing /= facing.x + facing.y + facing.z;
		// Weathering: broad bands of darker and warmer stone, following the layers of the rock.
		float bands = texture2D( uNoise, vec2( p.y / 190.0 + wide.r * 0.35, ( p.x + p.z ) / 2100.0 ) ).b;
		vec3 tone = stoneTone * mix( 0.62, 1.3, bands ) * mix( vec3( 0.97, 1.0, 1.04 ), vec3( 1.12, 1.0, 0.86 ), wide.b );
		// Larger prints keep cracks visible from across the valley. A whole mountainside would
		// still show one photo in neat rows, so far prints are also bent out of line.
		float reach = viewDistance * ( 0.6 + dither * 0.8 );
		float size = reach < 270.0 ? 17.0 : reach < 900.0 ? 74.0 : 310.0;
		vec3 printed = p + ( vec3( wide.g, wide.r, wide.b ) - 0.5 ) * size * vec3( 0.55, 0.3, 0.55 );
		#ifdef RICH_GROUND
			const float SKIP = 0.06;
		#else
			const float SKIP = 0.2;
		#endif
		if ( facing.x > SKIP ) addLayer( ground, 3, rockAmount * facing.x, vec2( printed.z, -printed.y ) / size, vec2( dx.z, -dx.y ) / size, vec2( dy.z, -dy.y ) / size, 1, tone, 1.1 );
		if ( facing.y > SKIP ) addLayer( ground, 3, rockAmount * facing.y, printed.xz / size, dx.xz / size, dy.xz / size, 0, tone, 1.1 );
		if ( facing.z > SKIP ) addLayer( ground, 3, rockAmount * facing.z, vec2( printed.x, -printed.y ) / size, vec2( dx.x, -dx.y ) / size, vec2( dy.x, -dy.y ) / size, 2, tone, 1.1 );
	}
	if ( pavingAmount > 0.01 ) {
		// Feet and cart wheels polish the middle of a street; dirt gathers at its edges.
		float worn = smoothstep( 0.0, 2.2, site.paving );
		addLayer( ground, 5, pavingAmount, p.xz / 2.7, dx.xz / 2.7, dy.xz / 2.7, 0, vec3( 0.7 + 0.3 * worn ) * ( 0.82 + close.g * 0.36 ), 1.15 );
	}
	if ( roadAmount > 0.01 ) {
		addLayer( ground, 6, roadAmount, p.xz / 3.1, dx.xz / 3.1, dy.xz / 3.1, 0, vec3( 0.8 + close.r * 0.4 ), 0.9 );
	}
	if ( litterAmount > 0.01 ) {
		// Where trees are too far away to be drawn one by one, the ground takes on their colour.
		float leafy = smoothstep( uTreeReach * 0.72, uTreeReach * 0.96, viewDistance );
		vec3 litterTint = mix( vec3( 0.75 + close.r * 0.5 ), vec3( 0.34, 0.62, 0.48 ) * ( 0.7 + fine.r * 0.6 ), leafy );
		if ( nearShare > 0.01 ) addLayer( ground, 7, litterAmount * nearShare, p.xz / 2.9, dx.xz / 2.9, dy.xz / 2.9, 0, litterTint, 1.0 );
		if ( farShare > 0.01 ) addLayer( ground, 7, litterAmount * farShare, p.zx / 14.0, dx.zx / 14.0, dy.zx / 14.0, 3, litterTint, 0.8 );
	}
	if ( bedAmount > 0.01 ) {
		addLayer( ground, 8, bedAmount, p.xz / 2.3, dx.xz / 2.3, dy.xz / 2.3, 0, vec3( 0.8 + close.b * 0.4 ), 1.0 );
	}
	if ( snow > 0.01 ) {
		addLayer( ground, 4, snow, p.xz / 7.0, dx.xz / 7.0, dy.xz / 7.0, 0, vec3( 1.0 ), 0.45 );
	}

	ground.colour /= ground.total;
	ground.bump /= ground.total;
	ground.roughness /= ground.total;
	ground.occlusion /= ground.total;
	// Damp soil along streams is darker and slightly shinier.
	float damp = max(
		smoothstep( 0.55, 0.95, flow ) * ( settled - snow ),
		1.0 - smoothstep( 0.0, 0.5, site.dry + ( fine.g - 0.5 ) * 0.3 )
	);
	ground.colour *= 1.0 - damp * 0.35;
	ground.roughness = mix( ground.roughness, 0.62, damp * 0.6 );
	return ground;
}
`;

export interface TerrainMaterialOptions {
  rich: boolean;
  /** For the simplified land beyond the detailed region. */
  distant: boolean;
}

export function createTerrainMaterial(
  uniforms: WorldUniforms,
  textures: MaterialTextures,
  options: TerrainMaterialOptions,
): MeshStandardMaterial | MeshLambertMaterial {
  // Both scatter light alike; the simpler one leaves out the faint shine of damp ground.
  const material = options.rich
    ? new MeshStandardMaterial({ roughness: 1, metalness: 0 })
    : new MeshLambertMaterial();
  material.name = options.distant ? 'DistantLand' : 'Terrain';
  material.defines = { ...material.defines };
  if (options.rich) material.defines.RICH_GROUND = '';

  const own: Record<string, IUniform> = {
    uGroundColour: { value: textures.colour },
    uGroundDetail: { value: textures.detail },
    uGroundTints: { value: textures.tints },
  };

  material.onBeforeCompile = (shader) => {
    applyWorldShading(shader, uniforms, {
      fragmentFunctions: TERRAIN_FUNCTIONS,
      // The region's shadow map says nothing about the land outside it.
      sunlight: options.distant ? '1.0' : 'sunlightReaching( vWorldPoint, 0.0 ) * canopyLight',
    });
    Object.assign(shader.uniforms, own);

    const surface = options.distant
      ? /* glsl */ `
	vec3 groundUp = transformNormalByInverseViewMatrix( normalize( vNormal ), viewMatrix );
	float overallSteepness = 1.0 - groundUp.y;
	float groundFlow = 0.0;
	float shelter = 1.0;
	Site site = Site( 100.0, -100.0, -100.0, 0.0 );`
      : /* glsl */ `
	vec4 surface = texture2D( uSurface, surfaceUv( vWorldPoint.xz ) );
	vec3 groundUp = normalize( vec3( surface.x, sqrt( max( 0.0, 1.0 - dot( surface.xy, surface.xy ) ) ), surface.y ) );
	vec2 hillside = textureLod( uSurface, surfaceUv( vWorldPoint.xz ), 3.0 ).xy;
	float overallSteepness = 1.0 - sqrt( max( 0.0, 1.0 - dot( hillside, hillside ) ) );
	float groundFlow = surface.z;
	Site site = siteAt( vWorldPoint.xz );
	// Beneath trees the sky is mostly hidden. Close by, each tree throws its own shadow as well.
	float shelter = surface.w * mix( 1.0, 0.5, site.canopy );
	float groundAway = length( vViewPosition );
	float treetops = smoothstep( uTreeReach * 0.72, uTreeReach * 0.96, groundAway );
	canopyLight = 1.0 - site.canopy * mix( mix( 0.25, 0.87, smoothstep( 22.0, 48.0, groundAway ) ), 0.2, treetops );
	shelter = mix( shelter, surface.w, treetops );`;

    let fragment = shader.fragmentShader;
    fragment = replaceOnce(
      fragment,
      '#include <map_fragment>',
      /* glsl */ `${surface}
	float groundDither = fract( 52.9829189 * fract( dot( gl_FragCoord.xy, vec2( 0.06711056, 0.00583715 ) ) ) );
	Ground ground = describeGround( vWorldPoint, groundUp, overallSteepness, groundFlow, site, length( vViewPosition ), groundDither );
	diffuseColor.rgb = ground.colour;`,
    );
    if (options.rich) {
      fragment = replaceOnce(
        fragment,
        '#include <roughnessmap_fragment>',
        'float roughnessFactor = clamp( ground.roughness, 0.35, 1.0 );',
      );
    }
    fragment = replaceOnce(
      fragment,
      '#include <normal_fragment_begin>',
      /* glsl */ `
	vec3 normal = normalize( ( viewMatrix * vec4( normalize( groundUp + ground.bump ), 0.0 ) ).xyz );
	vec3 nonPerturbedNormal = normal;`,
    );
    fragment = replaceOnce(
      fragment,
      '#include <aomap_fragment>',
      /* glsl */ `
	float openness = shelter * ground.occlusion;
	// Loose soil and leaves shade themselves, so they lack the sheen of a smooth surface.
	reflectedLight.directSpecular *= mix( 0.1, 0.8, smoothstep( 0.55, 0.95, groundFlow ) );
	reflectedLight.indirectDiffuse *= openness;
	reflectedLight.indirectSpecular *= openness;
	// Beneath trees, light has been filtered by leaves: greener, and partly from the sun.
	float beneath = site.canopy * ( 1.0 - smoothstep( 90.0, 260.0, length( vViewPosition ) ) );
	reflectedLight.indirectDiffuse *= mix( vec3( 1.0 ), vec3( 1.05, 1.1, 0.72 ), beneath );
	reflectedLight.indirectDiffuse += uLightColour * uLightDirection.y * diffuseColor.rgb * vec3( 0.95, 1.05, 0.6 ) * 0.03 * beneath;
	reflectedLight.indirectDiffuse += diffuseColor.rgb * openness * streetBounce( smoothstep( -5.0, 0.5, site.paving ) );
	reflectedLight.indirectDiffuse += diffuseColor.rgb * lampLight( vWorldPoint, 0.0 );`,
    );
    shader.fragmentShader = fragment;
  };
  material.customProgramCacheKey = () =>
    `terrain-${options.distant ? 'distant' : 'near'}-${options.rich ? 'rich' : 'plain'}`;
  return material;
}
