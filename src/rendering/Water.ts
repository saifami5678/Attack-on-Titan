import {
  BufferAttribute,
  BufferGeometry,
  CustomBlending,
  DataTexture,
  Group,
  LinearFilter,
  LinearMipmapLinearFilter,
  Mesh,
  OneFactor,
  OneMinusSrcAlphaFactor,
  RGBAFormat,
  RepeatWrapping,
  ShaderMaterial,
  Vector4,
} from 'three';
import type { WaterPiece } from '../world/WaterGeometry';
import { WAVE_RANGE, WAVE_TEXTURE_SIZE } from '../world/WaveTexture';
import { TOPS_RANGE } from '../world/landscape/SiteMaps';
import { CLOUD_VIEW_FUNCTIONS, type Clouds } from './Clouds';
import type { QualityPreset } from './QualityPresets';
import type { WallHorizon } from './WallHorizon';
import {
  AERIAL_FUNCTIONS,
  CLOUD_FUNCTIONS,
  GROUND_FUNCTIONS,
  HEIGHT_FUNCTIONS,
  SKY_FUNCTIONS,
  SUNLIGHT_FUNCTIONS,
  type WorldUniforms,
} from './WorldShading';

/** Places where the player disturbs the water: x, z, age in seconds, strength. */
export const RIPPLE_SLOTS = 6;

const VERTEX = /* glsl */ `
attribute vec2 aCurrent;
varying vec3 vWorldPoint;
varying vec2 vCurrent;
void main() {
	vWorldPoint = position;
	vCurrent = aCurrent;
	gl_Position = projectionMatrix * viewMatrix * vec4( position, 1.0 );
}
`;

const FRAGMENT = /* glsl */ `
precision highp sampler2D;
varying vec3 vWorldPoint;
varying vec2 vCurrent;
uniform sampler2D uNoise;
uniform sampler2D uWaves;
uniform sampler2D uTops;
uniform sampler2D uSurface;
uniform vec3 uLightColour;
uniform vec3 uAmbientColour;
uniform float uMotionTime;
uniform vec4 uRipples[ ${RIPPLE_SLOTS} ];
${SKY_FUNCTIONS}
${CLOUD_FUNCTIONS}
${SUNLIGHT_FUNCTIONS}
${CLOUD_VIEW_FUNCTIONS}
${AERIAL_FUNCTIONS}
${GROUND_FUNCTIONS}
${HEIGHT_FUNCTIONS}

// How the surface leans, in units of its typical slope.
vec2 leanAt( vec2 uv ) {
	return ( texture2D( uWaves, uv ).rg - 0.5 ) * ${(2 * WAVE_RANGE).toFixed(1)};
}

// Height of the land including walls, houses and treetops. Coarse, but mirrored water forgives that.
float skylineAt( vec2 p ) {
	vec2 grid = clamp( ( p + HALF_REGION ) / HEIGHT_SPACING, vec2( 0.0 ), vec2( HEIGHT_LIMIT ) );
	return texelFetch( uHeights, ivec2( grid + 0.5 ), 0 ).r + textureLod( uTops, p / ( HALF_REGION * 2.0 ) + 0.5, 0.0 ).r * ${TOPS_RANGE.toFixed(1)};
}

// A simple likeness of whatever stands at a point, for its reflection.
vec3 landColour( vec3 p ) {
	vec4 surface = textureLod( uSurface, surfaceUv( p.xz ), 2.0 );
	vec3 up = vec3( surface.x, sqrt( max( 0.0, 1.0 - dot( surface.xy, surface.xy ) ) ), surface.y );
	Site site = siteAt( p.xz );
	vec4 wide = textureLod( uNoise, p.xz / 1270.0, 0.0 );
	vec4 close = textureLod( uNoise, p.xz / 173.0, 0.0 );
	float steep = 1.0 - up.y;
	vec3 colour = mix( meadowColour( wide, close, surface.z ), vec3( 0.165, 0.155, 0.14 ), smoothstep( 0.12, 0.26, steep ) );
	colour = mix( colour, vec3( 0.7, 0.74, 0.8 ), smoothstep( 830.0, 990.0, p.y ) * ( 1.0 - smoothstep( 0.24, 0.42, steep ) ) );
	colour = mix( colour, vec3( 0.026, 0.04, 0.016 ) * ( 0.7 + close.r * 0.7 ), smoothstep( 0.04, 0.3, site.canopy ) );
	float built = textureLod( uTops, p.xz / ( HALF_REGION * 2.0 ) + 0.5, 0.0 ).r * ${TOPS_RANGE.toFixed(1)};
	if ( site.canopy < 0.04 && built > 2.0 ) {
		colour = built > 17.0 ? vec3( 0.2, 0.185, 0.16 ) : vec3( 0.2, 0.15, 0.11 );
		up = normalize( vec3( uLightDirection.x, 0.8, uLightDirection.z ) );
	}
	float facing = max( dot( up, uLightDirection ), 0.0 );
	return colour * ( uLightColour * facing * sunlightReaching( p, 1.0 ) * 0.31831 + uAmbientColour * 0.9 );
}

// Follows a mirrored ray until it meets the land, or else the sky.
vec3 mirrored( vec3 from, vec3 direction ) {
	float travelled = 5.0;
	float before = 0.0;
	// The stretch of the ray in which it met something.
	vec2 met = vec2( 0.0 );
	// How surely the ray hits something. Grazing hits count partly, which keeps edges soft.
	float share = 0.0;
	// The last step ends at the border of the region, so that mountains there are not skipped.
	vec2 room = ( HALF_REGION - sign( direction.xz ) * from.xz ) / max( abs( direction.xz ), vec2( 1e-4 ) );
	float border = min( room.x, room.y ) - 6.0;
	for ( int i = 0; i < MIRROR_STEPS; i ++ ) {
		bool last = travelled >= border;
		travelled = min( travelled, border );
		vec3 p = from + direction * travelled;
		float gap = p.y - skylineAt( p.xz );
		if ( gap < 0.0 ) {
			float sure = min( 1.0, -gap / ( 0.4 + travelled * 0.02 ) );
			if ( sure > share ) {
				share = sure;
				met = vec2( before, travelled );
			}
			if ( share > 0.98 ) break;
		}
		if ( last ) break;
		before = travelled;
		travelled = travelled * MIRROR_STRIDE + 3.0;
	}
	vec3 result = vec3( 0.0 );
	if ( share < 0.98 ) result = cloudsOver( skyLight( direction, 0.7 ), direction, CLOUD_MIDDLE - from.y ) * ( 1.0 - share );
	if ( share > 0.02 ) {
		// Halving the stretch a few times finds what was really met, such as the edge of a forest.
		for ( int i = 0; i < 4; i ++ ) {
			float middle = ( met.x + met.y ) * 0.5;
			vec3 p = from + direction * middle;
			if ( p.y < skylineAt( p.xz ) ) met.y = middle;
			else met.x = middle;
		}
		vec3 land = landColour( from + direction * met.y );
		float clear = exp( -met.y * uHaze.x * exp( -max( from.y, 0.0 ) / uHaze.y ) * 1.1 );
		result += mix( skyLight( normalize( vec3( direction.x, 0.04, direction.z ) ), 0.62 ), land, clear ) * share;
	}
	return result;
}

void main() {
	vec2 p = vWorldPoint.xz;
	float depth = vWorldPoint.y - groundHeight( p );
	if ( depth <= 0.0 ) discard;

	vec3 toViewer = cameraPosition - vWorldPoint;
	float away = length( toViewer );
	toViewer /= away;

	float speed = length( vCurrent );
	float flowing = smoothstep( 0.08, 0.45, speed );
	// Gusts ruffle some parts of a lake and leave others smooth as glass.
	float gust = texture2D( uNoise, p / 410.0 - vec2( 0.011, 0.006 ) * uMotionTime ).r;
	float ruffled = mix( 0.02, 0.085, smoothstep( 0.3, 0.72, gust ) ) * smoothstep( 0.0, 0.9, depth + flowing );

	vec2 lean = vec2( 0.0 );
	float foamNet = 0.0;
	float patches = 0.0;
	if ( flowing < 0.99 ) {
		vec2 small = leanAt( p / 5.3 - vec2( 0.115, 0.068 ) * uMotionTime );
		vec2 broad = leanAt( p.yx / 21.0 + vec2( -0.021, -0.043 ) * uMotionTime );
		lean += ( small * 0.62 + broad * 0.5 ) * ruffled * ( 1.0 - flowing );
		foamNet = texture2D( uWaves, p / 2.9 + vec2( 0.011, 0.017 ) * uMotionTime ).a;
	}
	if ( flowing > 0.01 ) {
		// The pattern is carried along by the current. Two copies take turns starting over,
		// each while it is invisible, so the water seems to flow on for ever.
		float turn = uMotionTime * 0.36 + gust;
		vec2 turns = fract( vec2( turn, turn + 0.5 ) );
		vec2 starts = floor( vec2( turn, turn + 0.5 ) ) * 0.37;
		vec2 carry = vCurrent * 2.78;
		vec2 first = p - carry * ( turns.x - 0.5 );
		vec2 other = p - carry * ( turns.y - 0.5 ) + 4.7;
		float share = abs( turns.x - 0.5 ) * 2.0;
		vec4 a = texture2D( uWaves, first / 3.7 + starts.x );
		vec4 b = texture2D( uWaves, other / 3.7 + starts.y );
		vec4 mixed = mix( a, b, share );
		// Averaging two patterns flattens them; this restores the lost height.
		vec2 carried = ( mixed.rg - 0.5 ) * ${(2 * WAVE_RANGE).toFixed(1)} / sqrt( share * share + ( 1.0 - share ) * ( 1.0 - share ) );
		vec2 swirls = leanAt( first / 13.0 ) * 0.6;
		float rough = 0.035 + 0.06 * min( speed, 2.2 ) + 0.05 * ( 1.0 - smoothstep( 0.2, 1.1, depth ) );
		lean += ( carried + swirls ) * rough * flowing;
		foamNet = mix( foamNet, mixed.a, flowing );
		patches = mix( texture2D( uNoise, first / 9.0 + starts.x ).g, texture2D( uNoise, other / 9.0 + starts.y ).g, share );
	}

	// Rings where somebody walks or swims.
	for ( int i = 0; i < ${RIPPLE_SLOTS}; i ++ ) {
		vec4 ring = uRipples[ i ];
		if ( ring.w <= 0.0 ) continue;
		vec2 outward = p - ring.xy;
		float reach = length( outward );
		float front = 0.25 + ring.z * 1.15;
		float band = ( reach - front ) / ( 0.16 + ring.z * 0.1 );
		if ( abs( band ) < 3.0 ) {
			float height = sin( band * 3.2 ) * exp( -band * band ) * ring.w * exp( -ring.z * 1.1 );
			lean += outward / max( reach, 0.05 ) * height * 0.5;
		}
	}

	vec3 normal = normalize( vec3( -lean.x, 1.0, -lean.y ) );
	// Far away single waves are too small to see, but they still lift the mirror image a little.
	float blurred = smoothstep( 25.0, 400.0, away ) * ( ruffled + flowing * 0.05 );
	float facing = max( dot( normal, toViewer ), 0.0 );
	float mirror = 0.02 + 0.98 * pow( 1.0 - facing, 5.0 );
	mirror *= 1.0 - blurred * 2.6;

	vec3 direction = reflect( -toViewer, normal );
	direction.y = abs( direction.y ) + blurred * 0.6 + 0.004;
	direction = normalize( direction );

	float lit = sunlightReaching( vWorldPoint, 0.0 );
	vec3 sunlight = uLightColour * lit;
	vec3 light = sunlight * max( uLightDirection.y, 0.0 ) * 0.31831 + uAmbientColour;

	vec3 reflection = mirror > 0.03 ? mirrored( vWorldPoint, direction ) : skyLight( direction, 0.7 );

	// The sun's glitter path. Waves too small to see make it wider instead of sharper.
	float roughness = clamp( 0.075 + blurred * 1.3 + flowing * 0.05, 0.075, 0.28 );
	vec3 halfway = normalize( toViewer + uLightDirection );
	float aligned = max( dot( normal, halfway ), 0.0 );
	float a2 = roughness * roughness;
	a2 *= a2;
	float peak = aligned * aligned * ( a2 - 1.0 ) + 1.0;
	float glitter = a2 / ( 3.1415927 * peak * peak ) * 0.25 / max( facing * 1.6 + 0.12, 0.12 );
	float sunMirror = 0.02 + 0.98 * pow( 1.0 - max( dot( halfway, toViewer ), 0.0 ), 5.0 );

	// Light going down to the bed and back up again passes through this much water.
	float refracted = sqrt( 1.0 - ( 1.0 - facing * facing ) * 0.5653 );
	float path = depth * ( 1.0 + 1.0 / refracted );
	float murk = mix( 0.23, 0.33, flowing );
	float seen = exp( -path * murk );
	// Lake water scatters blue-green; the river carries a little more silt.
	vec3 body = mix( vec3( 0.010, 0.030, 0.031 ), vec3( 0.021, 0.034, 0.025 ), flowing ) * light;

	float lapping = 0.5 + 0.5 * sin( uMotionTime * 0.9 + gust * 19.0 + p.x * 0.21 + p.y * 0.17 );
	float shore = ( 1.0 - smoothstep( 0.0, 0.03 + 0.07 * lapping, depth ) ) * 0.34;
	float rapids = smoothstep( 1.4, 2.8, speed + ( gust - 0.5 ) * 1.6 ) * ( 1.0 - smoothstep( 0.35, 1.5, depth ) * 0.6 );
	// Foam drifts in patches with the current; close up it is made of bubbles.
	float broken = texture2D( uNoise, p / 5.7 + vec2( 0.013, 0.009 ) * uMotionTime ).g;
	float foam = shore * smoothstep( 0.45, 0.75, broken ) * ( 0.15 + 0.85 * foamNet );
	foam += rapids * smoothstep( 0.46, 0.78, patches + rapids * 0.12 ) * ( 0.25 + 0.6 * foamNet );
	foam = min( foam, 0.8 );

	float covered = 1.0 - seen * ( 1.0 - mirror );
	vec3 colour = reflection * mirror + body * ( 1.0 - seen ) * ( 1.0 - mirror );
	colour += min( sunlight * glitter * sunMirror, vec3( 18.0 ) );
	colour = mix( colour, vec3( 0.72, 0.75, 0.76 ) * light, foam );
	covered = mix( covered, 1.0, foam );
	// The last few millimetres fade out, so water meets the sand without a hard line.
	float edge = smoothstep( 0.0, 0.035, depth );

	vec3 hazed = applyAerialPerspective( colour / max( covered, 0.02 ), vWorldPoint ) * covered;
	gl_FragColor = vec4( hazed * edge, covered * edge );
}
`;

/** Draws the lake and river. The bed beneath them is ordinary ground, seen through the water. */
export class Water {
  readonly group = new Group();
  private readonly material: ShaderMaterial;
  private readonly waves: DataTexture;
  private readonly ripples = Array.from({ length: RIPPLE_SLOTS }, () => new Vector4(0, 0, 0, 0));
  private nextRipple = 0;

  constructor(
    uniforms: WorldUniforms,
    clouds: Clouds,
    pieces: readonly WaterPiece[],
    waves: Uint8Array<ArrayBuffer>,
    preset: QualityPreset,
  ) {
    this.waves = new DataTexture(waves, WAVE_TEXTURE_SIZE, WAVE_TEXTURE_SIZE, RGBAFormat);
    this.waves.wrapS = RepeatWrapping;
    this.waves.wrapT = RepeatWrapping;
    this.waves.magFilter = LinearFilter;
    this.waves.minFilter = LinearMipmapLinearFilter;
    this.waves.generateMipmaps = true;
    this.waves.anisotropy = preset.anisotropy;
    this.waves.needsUpdate = true;

    this.material = new ShaderMaterial({
      name: 'Water',
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      defines: {
        MIRROR_STEPS: preset.mirrorSteps,
        // Fewer steps must stretch further to see just as far.
        MIRROR_STRIDE: Math.pow(330, 1 / preset.mirrorSteps).toFixed(4),
      },
      uniforms: {
        ...uniforms,
        ...clouds.uniforms,
        uWaves: { value: this.waves },
        uRipples: { value: this.ripples },
      },
      transparent: true,
      blending: CustomBlending,
      blendSrc: OneFactor,
      blendDst: OneMinusSrcAlphaFactor,
      depthWrite: true,
    });

    for (const piece of pieces) {
      const geometry = new BufferGeometry();
      geometry.setAttribute('position', new BufferAttribute(piece.positions, 3));
      geometry.setAttribute('aCurrent', new BufferAttribute(piece.currents, 2));
      geometry.setIndex(new BufferAttribute(piece.indices, 1));
      geometry.computeBoundingSphere();
      geometry.computeBoundingBox();
      const mesh = new Mesh(geometry, this.material);
      mesh.name = 'Water';
      this.group.add(mesh);
    }
  }

  /** Leaves out water that the great wall hides. Call when the viewer has moved. */
  hideBehind(horizon: WallHorizon): void {
    for (const mesh of this.group.children) {
      if (!(mesh instanceof Mesh)) continue;
      const box = (mesh.geometry as BufferGeometry).boundingBox;
      if (!box) continue;
      const { min, max } = box;
      const radius = Math.hypot(max.x - min.x, max.z - min.z) / 2;
      mesh.visible = !horizon.hides((min.x + max.x) / 2, (min.z + max.z) / 2, radius, max.y);
    }
  }

  /** Starts a ring on the surface, as from a step or a swimming stroke. */
  addRipple(x: number, z: number, strength: number): void {
    this.ripples[this.nextRipple].set(x, z, 0, strength);
    this.nextRipple = (this.nextRipple + 1) % RIPPLE_SLOTS;
  }

  update(seconds: number): void {
    for (const ring of this.ripples) {
      if (ring.w <= 0) continue;
      ring.z += seconds;
      if (ring.z > 5) ring.w = 0;
    }
  }

  dispose(): void {
    for (const child of this.group.children) if (child instanceof Mesh) child.geometry.dispose();
    this.material.dispose();
    this.waves.dispose();
  }
}
