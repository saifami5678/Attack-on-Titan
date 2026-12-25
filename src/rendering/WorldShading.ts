import {
  Color,
  DataTexture,
  ShaderChunk,
  Vector2,
  Vector3,
  type IUniform,
  type Texture,
  type WebGLProgramParametersWithUniforms,
} from 'three';
import { HEIGHTMAP_SIZE, SAMPLE_SPACING } from '../world/TerrainGenerator';
import { SHADOW_MAP_SIZE } from '../world/TerrainShadow';
import { REGION_SIZE } from '../world/WorldCoordinates';
import { EDGE_RANGE, WET_RANGE } from '../world/landscape/SiteMaps';
import { SKY_TABLE_HEIGHT, SKY_TABLE_WIDTH } from './Atmosphere';

/**
 * Values shared by every shader in the world. All materials point at the same
 * objects, so changing the sun or the haze here changes it everywhere at once.
 */
export interface WorldUniforms extends Record<string, IUniform> {
  uSkyTable: IUniform<Texture>;
  uSunDirection: IUniform<Vector3>;
  uSunAzimuth: IUniform<Vector2>;
  uMoonDirection: IUniform<Vector3>;
  uLightDirection: IUniform<Vector3>;
  uLightColour: IUniform<Color>;
  uAmbientColour: IUniform<Color>;
  uMoonGlow: IUniform<Color>;
  /** Sunlight and moonlight where the clouds are; see EnvironmentData. */
  uCloudSunlight: IUniform<Color>;
  uCloudMoonlight: IUniform<Color>;
  /** Haze strength per metre, and the height over which it thins out. */
  uHaze: IUniform<Vector2>;
  uTerrainShadow: IUniform<Texture>;
  uTerrainShadowBlend: IUniform<number>;
  uSurface: IUniform<Texture>;
  uHeights: IUniform<Texture>;
  /** What people and water did to the ground; see SiteMaps.ts. */
  uSite: IUniform<Texture>;
  /** Height of walls, houses and treetops above the ground; see SiteMaps.ts. */
  uTops: IUniform<Texture>;
  /** Trees are drawn up to this many metres away; beyond it the ground takes their colour. */
  uTreeReach: IUniform<number>;
  uNoise: IUniform<Texture>;
  /** Light of the street lamps per spot of the town, the square it covers, and how bright they burn. */
  uLampMap: IUniform<Texture>;
  uLampArea: IUniform<Vector3>;
  uLampPower: IUniform<number>;
  /** Seconds of simulated motion (wind, drifting clouds). Stops while paused. */
  uMotionTime: IUniform<number>;
  uCloudOffset: IUniform<Vector2>;
  uCloudCover: IUniform<number>;
}

export function createWorldUniforms(): WorldUniforms {
  const blank = new DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
  blank.needsUpdate = true;
  return {
    uSkyTable: { value: blank },
    uSunDirection: { value: new Vector3(0, 1, 0) },
    uSunAzimuth: { value: new Vector2(1, 0) },
    uMoonDirection: { value: new Vector3(0, -1, 0) },
    uLightDirection: { value: new Vector3(0, 1, 0) },
    uLightColour: { value: new Color(1, 1, 1) },
    uAmbientColour: { value: new Color(0, 0, 0) },
    uMoonGlow: { value: new Color(0, 0, 0) },
    uCloudSunlight: { value: new Color(1, 1, 1) },
    uCloudMoonlight: { value: new Color(0, 0, 0) },
    uHaze: { value: new Vector2(1 / 21_000, 850) },
    uTerrainShadow: { value: blank },
    uTerrainShadowBlend: { value: 1 },
    uSurface: { value: blank },
    uHeights: { value: blank },
    uSite: { value: blank },
    uTops: { value: blank },
    uTreeReach: { value: 1000 },
    uNoise: { value: blank },
    uLampMap: { value: blank },
    uLampArea: { value: new Vector3(0, 0, 1) },
    uLampPower: { value: 0 },
    uMotionTime: { value: 0 },
    uCloudOffset: { value: new Vector2(0, 0) },
    uCloudCover: { value: 0.45 },
  };
}

const float = (value: number): string => (Number.isInteger(value) ? `${value}.0` : `${value}`);

/** Reads the sky colour in any direction from the table made by Atmosphere.ts. */
export const SKY_FUNCTIONS = /* glsl */ `
uniform sampler2D uSkyTable;
uniform vec3 uSunDirection;
uniform vec2 uSunAzimuth;
uniform vec3 uMoonDirection;
uniform vec3 uMoonGlow;

float skyGlare( float cosine, float g ) {
	float g2 = g * g;
	float base = 1.0 + g2 - 2.0 * g * cosine;
	return 0.1193662 * ( 1.0 - g2 ) * ( 1.0 + cosine * cosine ) / ( ( 2.0 + g2 ) * base * sqrt( base ) );
}

vec3 skyLight( vec3 direction, float glareSharpness ) {
	float elevation = asin( clamp( direction.y, 0.0, 1.0 ) );
	float row = sqrt( elevation * 0.63661977 );
	float flatLength = max( length( direction.xz ), 1e-4 );
	float column = acos( clamp( dot( direction.xz, uSunAzimuth ) / flatLength, -1.0, 1.0 ) ) * 0.31830989;
	vec2 tableUv = vec2(
		( column * ${float(SKY_TABLE_WIDTH - 1)} + 0.5 ) / ${float(SKY_TABLE_WIDTH)},
		( row * ${float(SKY_TABLE_HEIGHT - 1)} + 0.5 ) / ${float(SKY_TABLE_HEIGHT * 2)}
	);
	vec3 air = texture2D( uSkyTable, tableUv ).rgb;
	vec3 haze = texture2D( uSkyTable, tableUv + vec2( 0.0, 0.5 ) ).rgb;
	float moonGlare = skyGlare( dot( direction, uMoonDirection ), 0.75 );
	return air + haze * skyGlare( dot( direction, uSunDirection ), glareSharpness ) + uMoonGlow * moonGlare;
}
`;

/** Where clouds gather, used both to paint them (Clouds.ts) and for their shadows on the land. */
export const CLOUD_FUNCTIONS = /* glsl */ `
uniform vec2 uCloudOffset;
uniform float uCloudCover;
const float CLOUD_ALTITUDE = 2700.0;

float cloudCoverage( vec2 position, float blurLevel ) {
	vec2 p = position + uCloudOffset;
	float broad = textureLod( uNoise, p / 17000.0, blurLevel ).r;
	float groups = textureLod( uNoise, p / 7300.0 + vec2( 0.31, 0.73 ), blurLevel ).g;
	return smoothstep( 1.0 - uCloudCover, 1.34 - uCloudCover, broad * 0.55 + groups * 0.45 );
}
`;

/** Distance haze that takes its colour from the sky behind it. */
export const AERIAL_FUNCTIONS = /* glsl */ `
uniform vec2 uHaze;

float hazeDepth( float strength, float thickness, float viewerHeight, float heightChange, float travelled ) {
	float x = heightChange / thickness;
	float average = abs( x ) < 1e-3 ? 1.0 - 0.5 * x : ( 1.0 - exp( -x ) ) / x;
	return strength * exp( -max( viewerHeight, 0.0 ) / thickness ) * average * travelled;
}

// How much of a thing's own light survives the journey, and the light that the air adds.
void aerialParts( vec3 worldPosition, out vec3 survives, out vec3 added ) {
	vec3 path = worldPosition - cameraPosition;
	float travelled = length( path );
	vec3 direction = path / max( travelled, 1e-3 );
	float haze = hazeDepth( uHaze.x, uHaze.y, cameraPosition.y, path.y, travelled );
	float air = hazeDepth( 1.0, 8000.0, cameraPosition.y, path.y, travelled );
	survives = exp( -( vec3( haze * 1.08 ) + vec3( 5.8e-6, 13.6e-6, 33.1e-6 ) * air ) );
	vec3 skyDirection = normalize( vec3( direction.x, max( direction.y, 0.035 ), direction.z ) );
	added = skyLight( skyDirection, 0.62 ) * ( 1.0 - survives );
}

vec3 applyAerialPerspective( vec3 colour, vec3 worldPosition ) {
	vec3 survives;
	vec3 added;
	aerialParts( worldPosition, survives, added );
	return colour * survives + added;
}
`;

/** How much sunlight clouds let through. Needs CLOUD_FUNCTIONS first. */
const CLOUD_SHADE_FUNCTIONS = /* glsl */ `
uniform vec3 uLightDirection;

float cloudsLetThrough( vec3 worldPosition ) {
	vec2 cloudPoint = worldPosition.xz + uLightDirection.xz / max( uLightDirection.y, 0.12 ) * ( CLOUD_ALTITUDE - worldPosition.y );
	return 1.0 - 0.7 * smoothstep( 0.3, 0.8, cloudCoverage( cloudPoint, 3.0 ) );
}
`;

const sunlightFunctions = (clouds: string): string => /* glsl */ `
uniform sampler2D uTerrainShadow;
uniform float uTerrainShadowBlend;

// "raised" is 0 for the ground, which walls and houses can shade, and 1 for rooftops and treetops.
float sunlightReaching( vec3 worldPosition, float raised ) {
	vec2 regionUv = worldPosition.xz / ${float(REGION_SIZE)} + 0.5;
	vec2 shadowUv = regionUv * ${float((SHADOW_MAP_SIZE - 1) / SHADOW_MAP_SIZE)} + ${float(0.5 / SHADOW_MAP_SIZE)};
	vec4 pairs = texture2D( uTerrainShadow, shadowUv );
	vec2 blended = mix( pairs.rb, pairs.ga, uTerrainShadowBlend );
	float lit = mix( blended.x, blended.y, raised );
	vec2 inside = smoothstep( vec2( 0.0 ), vec2( 0.02 ), regionUv ) * smoothstep( vec2( 0.0 ), vec2( 0.02 ), 1.0 - regionUv );
	lit = mix( 1.0, lit, inside.x * inside.y );
	return lit * ${clouds};
}
`;

/** How much sunlight gets past mountains and clouds. Needs CLOUD_FUNCTIONS first. */
export const SUNLIGHT_FUNCTIONS = CLOUD_SHADE_FUNCTIONS + sunlightFunctions('cloudsLetThrough( worldPosition )');

/** Warm light from street lamps, 0 by day. Returns light to multiply with a surface's colour. */
export const LAMP_FUNCTIONS = /* glsl */ `
uniform sampler2D uLampMap;
uniform vec3 uLampArea;
uniform float uLampPower;

vec3 lampLight( vec3 worldPosition, float aboveGround ) {
	if ( uLampPower < 0.001 ) return vec3( 0.0 );
	vec2 place = ( worldPosition.xz - uLampArea.xy ) / uLampArea.z;
	if ( max( abs( place.x ), abs( place.y ) ) > 0.995 ) return vec3( 0.0 );
	float strength = textureLod( uLampMap, place * 0.5 + 0.5, 0.0 ).r;
	float higher = ( aboveGround - 2.4 ) / 2.6;
	return vec3( 0.062, 0.031, 0.0115 ) * strength * strength * uLampPower / ( 1.0 + max( 0.0, higher ) * higher );
}

// Sunlight that walls and paving throw back at each other. It keeps shaded streets from
// being lit by the blue sky alone.
vec3 streetBounce( float enclosed ) {
	return uLightColour * max( uLightDirection.y, 0.0 ) * vec3( 1.0, 0.85, 0.66 ) * 0.04 * enclosed;
}
`;

/** Functions describing the ground, shared by the terrain, grass and rocks so they always agree. */
export const GROUND_FUNCTIONS = /* glsl */ `
vec2 surfaceUv( vec2 position ) {
	return ( position / ${float(REGION_SIZE)} + 0.5 ) * ${float((HEIGHTMAP_SIZE - 1) / HEIGHTMAP_SIZE)} + ${float(0.5 / HEIGHTMAP_SIZE)};
}

uniform sampler2D uSite;

struct Site {
	// Metres above the water; large where there is none.
	float dry;
	// Metres inside the edge of a road or paving; negative outside.
	float road;
	float paving;
	// Tree cover, 0 to 1.
	float canopy;
};

Site siteAt( vec2 position ) {
	vec4 site = textureLod( uSite, surfaceUv( position ), 0.0 );
	return Site(
		site.r > 0.985 ? 100.0 : ( site.r - 0.5 ) * ${float(WET_RANGE)},
		( site.g - 0.5 ) * ${float(EDGE_RANGE)},
		( site.b - 0.5 ) * ${float(EDGE_RANGE)},
		site.a
	);
}

// Meadow colour varies from lush green to straw across the landscape.
vec3 meadowColour( vec4 wide, vec4 close, float flow ) {
	vec3 lush = vec3( 0.046, 0.07, 0.021 );
	vec3 mid = vec3( 0.083, 0.1, 0.034 );
	vec3 straw = vec3( 0.168, 0.145, 0.07 );
	float dryness = clamp( wide.r * 0.9 + close.b * 0.5 - 0.32 - flow * 0.5, 0.0, 1.0 );
	return mix( mix( lush, mid, smoothstep( 0.0, 0.5, dryness ) ), straw, smoothstep( 0.45, 1.0, dryness ) * 0.75 );
}
`;

/** The exact height of the drawn ground at any spot. */
export const HEIGHT_FUNCTIONS = /* glsl */ `
uniform highp sampler2D uHeights;
const float HALF_REGION = ${float(REGION_SIZE / 2)};
const float HEIGHT_SPACING = ${float(SAMPLE_SPACING)};
const float HEIGHT_LIMIT = ${float(HEIGHTMAP_SIZE - 1.001)};

// The same two triangles per square that the ground is drawn with.
float groundHeight( vec2 p ) {
	vec2 grid = clamp( ( p + HALF_REGION ) / HEIGHT_SPACING, vec2( 0.0 ), vec2( HEIGHT_LIMIT ) );
	ivec2 cell = ivec2( grid );
	vec2 f = grid - vec2( cell );
	float east = texelFetch( uHeights, cell + ivec2( 1, 0 ), 0 ).r;
	float south = texelFetch( uHeights, cell + ivec2( 0, 1 ), 0 ).r;
	bool northWest = f.x + f.y <= 1.0;
	float corner = texelFetch( uHeights, northWest ? cell : cell + ivec2( 1, 1 ), 0 ).r;
	vec2 along = northWest ? f : vec2( 1.0 - f.y, 1.0 - f.x );
	return corner + ( east - corner ) * along.x + ( south - corner ) * along.y;
}
`;

export interface WorldShadingOptions {
  /** GLSL placed before main() in the fragment shader. */
  fragmentFunctions?: string;

  /**
   * Name of a float, already calculated by the vertex shader, that says how much sunlight
   * arrives. For small things close to the viewer, which also need no haze.
   */
  sunlightFromVertex?: string;
  /** GLSL for the amount of sunlight arriving, 0 to 1. Replaces the usual calculation. */
  sunlight?: string;
  /**
   * Work out haze and cloud shadows at the corners of triangles instead of for every pixel.
   * Both change slowly across the land, so it looks the same but costs far less.
   */
  airFromVertex?: boolean;
}

const AIR_VARYINGS = /* glsl */ `
varying vec3 vAirSurvives;
varying vec3 vAirAdded;
varying float vCloudLight;`;

function replaceOnce(source: string, search: string, replacement: string): string {
  const first = source.indexOf(search);
  if (first < 0) {
    throw new Error(`Three.js shader text changed: could not find "${search}"`);
  }
  return source.slice(0, first) + replacement + source.slice(first + search.length);
}

/**
 * Connects a built-in Three.js material to the world: mountain and cloud shadows on
 * the main light, and haze coloured by the real sky. Use inside `onBeforeCompile`.
 */
export function applyWorldShading(
  shader: WebGLProgramParametersWithUniforms,
  uniforms: WorldUniforms,
  options: WorldShadingOptions = {},
): void {
  Object.assign(shader.uniforms, uniforms);
  const airFromVertex = options.airFromVertex ?? false;

  shader.vertexShader = replaceOnce(
    shader.vertexShader,
    '#include <common>',
    `#include <common>\nvarying vec3 vWorldPoint;${
      airFromVertex
        ? `\n${AIR_VARYINGS}\nuniform sampler2D uNoise;\n${SKY_FUNCTIONS}${CLOUD_FUNCTIONS}${AERIAL_FUNCTIONS}${CLOUD_SHADE_FUNCTIONS}`
        : ''
    }`,
  );
  shader.vertexShader = replaceOnce(
    shader.vertexShader,
    '#include <project_vertex>',
    /* glsl */ `#include <project_vertex>
	{
		vec4 worldPoint = vec4( transformed, 1.0 );
		#ifdef USE_INSTANCING
			worldPoint = instanceMatrix * worldPoint;
		#endif
		vWorldPoint = ( modelMatrix * worldPoint ).xyz;${
      airFromVertex
        ? `
		aerialParts( vWorldPoint, vAirSurvives, vAirAdded );
		vCloudLight = cloudsLetThrough( vWorldPoint );`
        : ''
    }
	}`,
  );

  shader.fragmentShader = replaceOnce(
    shader.fragmentShader,
    '#include <common>',
    `#include <common>
varying vec3 vWorldPoint;
uniform sampler2D uNoise;
uniform vec3 uLightColour;
${SKY_FUNCTIONS}
${CLOUD_FUNCTIONS}
${AERIAL_FUNCTIONS}
${airFromVertex ? `${AIR_VARYINGS}\nuniform vec3 uLightDirection;\n${sunlightFunctions('vCloudLight')}` : SUNLIGHT_FUNCTIONS}
${GROUND_FUNCTIONS}
${LAMP_FUNCTIONS}
${options.fragmentFunctions ?? ''}`,
  );

  const lit =
    options.sunlightFromVertex ?? options.sunlight ?? 'sunlightReaching( vWorldPoint, 0.0 )';
  const lights = replaceOnce(
    ShaderChunk.lights_fragment_begin,
    'getDirectionalLightInfo( directionalLight, directLight );',
    `getDirectionalLightInfo( directionalLight, directLight );
		directLight.color *= worldSunlight;`,
  );
  shader.fragmentShader = replaceOnce(
    shader.fragmentShader,
    '#include <lights_fragment_begin>',
    `float worldSunlight = ${lit};\n${lights}`,
  );
  shader.fragmentShader = replaceOnce(
    shader.fragmentShader,
    '#include <fog_fragment>',
    options.sunlightFromVertex
      ? ''
      : airFromVertex
        ? 'gl_FragColor.rgb = gl_FragColor.rgb * vAirSurvives + vAirAdded;'
        : 'gl_FragColor.rgb = applyAerialPerspective( gl_FragColor.rgb, vWorldPoint );',
  );
}

export { replaceOnce };
