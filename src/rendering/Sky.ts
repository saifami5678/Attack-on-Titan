import {
  BufferGeometry,
  Float32BufferAttribute,
  Mesh,
  ShaderMaterial,
  Sphere,
  Vector3,
  type IUniform,
} from 'three';
import { MIE_ANISOTROPY } from './Atmosphere';
import { CLOUD_MAP_FUNCTIONS, type Clouds } from './Clouds';
import { SKY_FUNCTIONS, type WorldUniforms } from './WorldShading';

const VERTEX = /* glsl */ `
varying vec3 vDirection;
void main() {
	// A single triangle that covers the screen, placed at the farthest possible depth.
	vec4 viewPoint = inverse( projectionMatrix ) * vec4( position.xy, 1.0, 1.0 );
	vDirection = ( vec4( viewPoint.xyz / viewPoint.w, 0.0 ) * viewMatrix ).xyz;
	gl_Position = vec4( position.xy, 1.0, 1.0 );
}
`;

const FRAGMENT = /* glsl */ `
varying vec3 vDirection;
uniform sampler2D uNoise;
uniform vec3 uLightColour;
uniform vec3 uLightDirection;
uniform vec3 uAmbientColour;
uniform float uMotionTime;
uniform float uStarVisibility;
uniform float uMoonBrightness;
uniform vec3 uSunDiscColour;
${SKY_FUNCTIONS}
${CLOUD_MAP_FUNCTIONS}
uniform sampler2D uCloudMapOld;
uniform sampler2D uCloudMapNew;
uniform vec3 uCloudShiftOld;
uniform vec3 uCloudShiftNew;
uniform float uCloudMapBlend;

// Reads a painted cloud picture, allowing for how far the viewer and the clouds have moved since.
vec4 readClouds( sampler2D map, vec3 toCloud, vec3 shift ) {
	return texture2D( map, cloudMapUv( normalize( toCloud + shift ) ) );
}

float hash( vec3 p ) {
	p = fract( p * vec3( 0.1031, 0.1030, 0.0973 ) );
	p += dot( p, p.yxz + 33.33 );
	return fract( ( p.x + p.y ) * p.z );
}

vec3 stars( vec3 direction ) {
	vec3 scaled = direction * 170.0;
	vec3 cell = floor( scaled );
	float chance = hash( cell );
	if ( chance < 0.9935 ) return vec3( 0.0 );
	vec3 centre = cell + 0.3 + 0.4 * vec3( hash( cell + 7.1 ), hash( cell + 3.7 ), hash( cell + 9.2 ) );
	float spread = length( scaled - centre );
	float size = fract( chance * 7919.0 );
	float twinkle = 0.8 + 0.2 * sin( uMotionTime * ( 2.0 + size * 3.0 ) + chance * 900.0 );
	vec3 tint = mix( vec3( 1.0, 0.82, 0.64 ), vec3( 0.72, 0.84, 1.0 ), fract( chance * 3571.0 ) );
	return tint * smoothstep( 0.26, 0.0, spread ) * ( 0.15 + size * size * size * 2.2 ) * twinkle;
}

void main() {
	vec3 direction = normalize( vDirection );
	vec3 colour = skyLight( direction, ${MIE_ANISOTROPY.toFixed(2)} );

	float horizon = smoothstep( -0.01, 0.12, direction.y );
	colour += stars( direction ) * uStarVisibility * horizon * 0.011;

	// Moon: a sphere lit from wherever the sun is, so its phase is always correct.
	float moonCosine = dot( direction, uMoonDirection );
	const float MOON_RADIUS = 0.0085;
	if ( moonCosine > 0.9998 && uMoonDirection.y > -0.03 ) {
		vec3 moonRight = normalize( cross( vec3( 0.0, 1.0, 0.0 ), uMoonDirection ) );
		vec3 moonUp = cross( uMoonDirection, moonRight );
		vec2 face = vec2( dot( direction, moonRight ), dot( direction, moonUp ) ) / MOON_RADIUS;
		float reach = dot( face, face );
		if ( reach < 1.0 ) {
			vec3 surface = normalize( moonRight * face.x + moonUp * face.y - uMoonDirection * sqrt( 1.0 - reach ) );
			float light = smoothstep( -0.03, 0.22, dot( surface, uSunDirection ) );
			float seas = 0.62 + 0.5 * texture2D( uNoise, face * 0.11 + 0.43 ).r;
			float edge = smoothstep( 1.0, 0.9, reach );
			colour += vec3( 1.0, 0.97, 0.91 ) * seas * ( light + 0.006 ) * edge * uMoonBrightness;
		}
	}

	float sunCosine = dot( direction, uSunDirection );
	colour += uSunDiscColour * smoothstep( 0.999975, 0.999989, sunCosine );

	if ( direction.y > 0.012 ) {
		float travel = ( CLOUD_MIDDLE - cameraPosition.y ) / direction.y;
		vec3 toCloud = direction * travel;
		vec4 painted = readClouds( uCloudMapNew, toCloud, uCloudShiftNew );
		if ( uCloudMapBlend < 1.0 ) painted = mix( readClouds( uCloudMapOld, toCloud, uCloudShiftOld ), painted, uCloudMapBlend );
		if ( painted.a > 0.003 ) {
			vec3 light = painted.rgb * painted.rgb;
			float lightCosine = dot( direction, uLightDirection );
			float rim = skyGlare( lightCosine, 0.55 ) * 0.5 + skyGlare( lightCosine, 0.86 ) * 0.07;
			vec3 cloud = uLightColour * ( light.r * 0.25 + light.g * min( rim, 0.9 ) ) + uAmbientColour * light.b * 0.95;
			vec3 covered = colour * ( 1.0 - painted.a ) + cloud;
			// Far clouds fade into the haze, just as far mountains do.
			float clear = exp( -travel / 42000.0 ) * smoothstep( 0.012, 0.06, direction.y );
			colour = mix( colour, covered, clear );
		}
	}

	gl_FragColor = vec4( colour, 1.0 );
}
`;

export class Sky {
  readonly mesh: Mesh<BufferGeometry, ShaderMaterial>;
  private readonly own: {
    uStarVisibility: IUniform<number>;
    uMoonBrightness: IUniform<number>;
    uSunDiscColour: IUniform<Vector3>;
  };

  constructor(uniforms: WorldUniforms, clouds: Clouds) {
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
    geometry.boundingSphere = new Sphere(new Vector3(), Infinity);
    this.own = {
      uStarVisibility: { value: 0 },
      uMoonBrightness: { value: 0 },
      uSunDiscColour: { value: new Vector3() },
    };
    const material = new ShaderMaterial({
      name: 'Sky',
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      uniforms: { ...uniforms, ...clouds.uniforms, ...this.own },
      depthWrite: false,
      depthTest: true,
    });
    this.mesh = new Mesh(geometry, material);
    this.mesh.frustumCulled = false;
    // Drawn last, so only pixels not hidden by land are ever calculated.
    this.mesh.renderOrder = 1000;
  }

  /**
   * @param sunHeight sine of the sun's height above the horizon
   * @param sunlight colour of direct sunlight at the ground
   */
  update(sunHeight: number, sunlight: { r: number; g: number; b: number }): void {
    this.own.uStarVisibility.value = Math.min(1, Math.max(0, (-sunHeight - 0.06) / 0.16));
    const daylight = Math.min(1, Math.max(0, (sunHeight + 0.12) / 0.3));
    this.own.uMoonBrightness.value = 0.05 + 0.95 * daylight;
    this.own.uSunDiscColour.value.set(sunlight.r, sunlight.g, sunlight.b).multiplyScalar(28);
  }
}
