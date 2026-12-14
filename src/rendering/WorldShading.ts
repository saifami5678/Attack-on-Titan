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
import { HEIGHTMAP_SIZE } from '../world/TerrainGenerator';
import { SHADOW_MAP_SIZE } from '../world/TerrainShadow';
import { REGION_SIZE } from '../world/WorldCoordinates';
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
  /** Haze strength per metre, and the height over which it thins out. */
  uHaze: IUniform<Vector2>;
  uTerrainShadow: IUniform<Texture>;
  uTerrainShadowBlend: IUniform<number>;
  uSurface: IUniform<Texture>;
  uHeights: IUniform<Texture>;
  uNoise: IUniform<Texture>;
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
    uHaze: { value: new Vector2(1 / 21_000, 850) },
    uTerrainShadow: { value: blank },
    uTerrainShadowBlend: { value: 1 },
    uSurface: { value: blank },
    uHeights: { value: blank },
    uNoise: { value: blank },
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
const AERIAL_FUNCTIONS = /* glsl */ `
uniform vec2 uHaze;

float hazeDepth( float strength, float thickness, float viewerHeight, float heightChange, float travelled ) {
	float x = heightChange / thickness;
	float average = abs( x ) < 1e-3 ? 1.0 - 0.5 * x : ( 1.0 - exp( -x ) ) / x;
	return strength * exp( -max( viewerHeight, 0.0 ) / thickness ) * average * travelled;
}

vec3 applyAerialPerspective( vec3 colour, vec3 worldPosition ) {
	vec3 path = worldPosition - cameraPosition;
	float travelled = length( path );
	vec3 direction = path / max( travelled, 1e-3 );
	float haze = hazeDepth( uHaze.x, uHaze.y, cameraPosition.y, path.y, travelled );
	float air = hazeDepth( 1.0, 8000.0, cameraPosition.y, path.y, travelled );
	vec3 survives = exp( -( vec3( haze * 1.08 ) + vec3( 5.8e-6, 13.6e-6, 33.1e-6 ) * air ) );
	vec3 skyDirection = normalize( vec3( direction.x, max( direction.y, 0.035 ), direction.z ) );
	return colour * survives + skyLight( skyDirection, 0.62 ) * ( 1.0 - survives );
}
`;

/** How much sunlight gets past mountains and clouds. Needs CLOUD_FUNCTIONS first. */
export const SUNLIGHT_FUNCTIONS = /* glsl */ `
uniform sampler2D uTerrainShadow;
uniform float uTerrainShadowBlend;
uniform vec3 uLightDirection;

float sunlightReaching( vec3 worldPosition ) {
	vec2 regionUv = worldPosition.xz / ${float(REGION_SIZE)} + 0.5;
	vec2 shadowUv = regionUv * ${float((SHADOW_MAP_SIZE - 1) / SHADOW_MAP_SIZE)} + ${float(0.5 / SHADOW_MAP_SIZE)};
	vec2 pair = texture2D( uTerrainShadow, shadowUv ).rg;
	float lit = mix( pair.x, pair.y, uTerrainShadowBlend );
	vec2 inside = smoothstep( vec2( 0.0 ), vec2( 0.02 ), regionUv ) * smoothstep( vec2( 0.0 ), vec2( 0.02 ), 1.0 - regionUv );
	lit = mix( 1.0, lit, inside.x * inside.y );
	vec2 cloudPoint = worldPosition.xz + uLightDirection.xz / max( uLightDirection.y, 0.12 ) * ( CLOUD_ALTITUDE - worldPosition.y );
	float cloud = smoothstep( 0.3, 0.8, cloudCoverage( cloudPoint, 3.0 ) );
	return lit * ( 1.0 - cloud * 0.7 );
}
`;

/** Functions describing the ground, shared by the terrain, grass and rocks so they always agree. */
export const GROUND_FUNCTIONS = /* glsl */ `
vec2 surfaceUv( vec2 position ) {
	return ( position / ${float(REGION_SIZE)} + 0.5 ) * ${float((HEIGHTMAP_SIZE - 1) / HEIGHTMAP_SIZE)} + ${float(0.5 / HEIGHTMAP_SIZE)};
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

export interface WorldShadingOptions {
  /** GLSL placed before main() in the fragment shader. */
  fragmentFunctions?: string;
  /** Skips the region's mountain shadows for things outside it. */
  distant?: boolean;
  /**
   * Name of a float, already calculated by the vertex shader, that says how much sunlight
   * arrives. For small things close to the viewer, which also need no haze.
   */
  sunlightFromVertex?: string;
}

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

  shader.vertexShader = replaceOnce(
    shader.vertexShader,
    '#include <common>',
    '#include <common>\nvarying vec3 vWorldPoint;',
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
		vWorldPoint = ( modelMatrix * worldPoint ).xyz;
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
${SUNLIGHT_FUNCTIONS}
${GROUND_FUNCTIONS}
${options.fragmentFunctions ?? ''}`,
  );

  const lit =
    options.sunlightFromVertex ?? (options.distant ? '1.0' : 'sunlightReaching( vWorldPoint )');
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
      : 'gl_FragColor.rgb = applyAerialPerspective( gl_FragColor.rgb, vWorldPoint );',
  );
}

export { replaceOnce };
