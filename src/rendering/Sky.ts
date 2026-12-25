import {
  BufferGeometry,
  Float32BufferAttribute,
  Mesh,
  ShaderMaterial,
  Sphere,
  Vector2,
  Vector3,
  type IUniform,
} from 'three';
import { LATITUDE } from '../simulation/Celestial';
import { MIE_ANISOTROPY } from './Atmosphere';
import { CLOUD_VIEW_FUNCTIONS, type Clouds } from './Clouds';
import { SKY_FUNCTIONS, type WorldUniforms } from './WorldShading';

/** A direction on the sphere of the stars, from right ascension and declination in degrees. */
function onStarSphere(rightAscension: number, declination: number): Vector3 {
  const a = (rightAscension * Math.PI) / 180;
  const d = (declination * Math.PI) / 180;
  return new Vector3(Math.cos(d) * Math.cos(a), Math.cos(d) * Math.sin(a), Math.sin(d));
}

/** Where our galaxy's disc lies among the stars: its pole and its centre (as astronomers measure them). */
const GALAXY_POLE = onStarSphere(192.86, 27.13);
const GALAXY_CENTRE = onStarSphere(266.4, -28.94).addScaledVector(GALAXY_POLE, -onStarSphere(266.4, -28.94).dot(GALAXY_POLE)).normalize();
const GALAXY_SIDE = new Vector3().crossVectors(GALAXY_POLE, GALAXY_CENTRE);
const glslVector = (v: Vector3): string => `vec3( ${v.x.toFixed(5)}, ${v.y.toFixed(5)}, ${v.z.toFixed(5)} )`;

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
uniform vec2 uStarTurn;
uniform float uMoonBrightness;
uniform vec3 uSunDiscColour;
${SKY_FUNCTIONS}
${CLOUD_VIEW_FUNCTIONS}

float hash( vec3 p ) {
	p = fract( p * vec3( 0.1031, 0.1030, 0.0973 ) );
	p += dot( p, p.yxz + 33.33 );
	return fract( ( p.x + p.y ) * p.z );
}

// The same direction on the sphere of the stars, which turns round the pole star once a day:
// x and y in the plane of the equator (x toward right ascension 0), z toward the pole.
vec3 onStarSphere( vec3 direction ) {
	const float SIN_LATITUDE = ${Math.sin(LATITUDE).toFixed(6)};
	const float COS_LATITUDE = ${Math.cos(LATITUDE).toFixed(6)};
	float north = -direction.z;
	vec3 still = vec3( COS_LATITUDE * direction.y - SIN_LATITUDE * north, -direction.x, SIN_LATITUDE * direction.y + COS_LATITUDE * north );
	return vec3( uStarTurn.x * still.x + uStarTurn.y * still.y, uStarTurn.y * still.x - uStarTurn.x * still.y, still.z );
}

// Light of the darkest sky, the glow of the air (Atmosphere.ts AIRGLOW), as brightness.
const float DARK_SKY = 0.00021;
const float STAR_CELLS = 120.0;
const float STAR_SHARE = 0.05;

// How near a direction on the star sphere is to the middle line of the Milky Way: the sine of the angle.
float galacticHeight( vec3 sky ) {
	return dot( sky, ${glslVector(GALAXY_POLE)} );
}

// Stars, at most one in each little cube of space. As in the real sky, a few are bright and
// most are faint: there are about three times as many stars for each step fainter. Along the
// Milky Way there are three times as many, which gives it its grain.
vec3 stars( vec3 sky, float background, float height ) {
	vec3 scaled = sky * STAR_CELLS;
	float pixel = max( length( dFdx( scaled ) ), length( dFdy( scaled ) ) );
	vec3 cell = floor( scaled );
	float chance = hash( cell );
	float plane = galacticHeight( ( cell + 0.5 ) / STAR_CELLS );
	float share = STAR_SHARE * ( 1.0 + 2.0 * exp( -plane * plane / 0.008 ) );
	if ( chance < 1.0 - share ) return vec3( 0.0 );
	float rank = max( ( 1.0 - chance ) / share, 0.0004 );
	float light = pow( rank, -0.8 );
	// A star shows only when it stands out from the sky behind it: at dusk the brightest come
	// out first, the faintest only in a dark sky, and a full moon hides most of them.
	float seen = smoothstep( 1.0, 2.5, light * DARK_SKY * 2.5 / background );
	if ( seen <= 0.0 ) return vec3( 0.0 );
	vec3 centre = cell + 0.25 + 0.5 * vec3( hash( cell + 7.1 ), hash( cell + 3.7 ), hash( cell + 9.2 ) );
	// At least about a pixel wide with the same total light, so stars never flicker as the sky turns.
	float radius = max( 0.06, pixel * 0.75 );
	float spread = length( scaled - centre ) / radius;
	float shape = exp( -spread * spread * 2.5 ) * 0.0036 / ( radius * radius );
	// Low down, starlight passes through more restless air and twinkles more.
	float restless = 0.12 + 0.4 * ( 1.0 - smoothstep( 0.05, 0.5, height ) );
	float twinkle = 1.0 + restless * sin( uMotionTime * ( 9.0 + 7.0 * fract( chance * 7919.0 ) ) + chance * 900.0 );
	// Most stars look white; some are orange like old giants, some blue-white like young hot ones.
	float temperature = fract( chance * 3571.0 );
	vec3 tint = temperature < 0.3 ? vec3( 1.0, 0.8, 0.6 ) : temperature > 0.8 ? vec3( 0.75, 0.85, 1.0 ) : vec3( 1.0, 0.96, 0.9 );
	return tint * light * shape * seen * twinkle;
}

// Our own galaxy seen edge-on: a pale band of countless faint stars, blotched and split by
// dark clouds of dust, much brighter toward its centre, which at this latitude stays low in
// the south.
vec3 milkyWay( vec3 sky ) {
	float height = galacticHeight( sky );
	vec2 along = vec2( dot( sky, ${glslVector(GALAXY_CENTRE)} ), dot( sky, ${glslVector(GALAXY_SIDE)} ) );
	float longitude = atan( along.y, along.x );
	float toCentre = 0.5 + 0.5 * along.x / max( length( along ), 1e-4 );
	toCentre *= toCentre;
	float h2 = height * height;
	float band = exp( -h2 / 0.006 ) + 0.35 * exp( -h2 / 0.03 );
	// Six repeats of the noise picture round the sky, so that it joins up seamlessly, and as
	// many across, so that its patches are not stretched along the band.
	vec2 uv = vec2( longitude, height ) * 0.95493;
	vec4 patches = textureLod( uNoise, uv, 1.0 );
	band *= 0.35 + 0.8 * patches.b + 0.5 * patches.a;
	// Dark clouds of dust close to the disc, and along half the band a rift down its middle.
	float clumps = textureLod( uNoise, uv * 2.0 + 0.37, 1.0 ).g * 0.6
		+ textureLod( uNoise, uv * 3.0 + 0.71, 1.0 ).b * 0.4;
	float rift = smoothstep( 0.35, 0.65, textureLod( uNoise, vec2( longitude * 0.31831, 0.29 ), 2.0 ).r ) * exp( -h2 / 0.0007 );
	float dust = max( smoothstep( 0.5, 0.78, clumps ) * exp( -h2 / 0.008 ), rift * 0.8 );
	band *= 1.0 - 0.7 * dust;
	float bulge = exp( -( 1.0 - dot( sky, ${glslVector(GALAXY_CENTRE)} ) ) / 0.02 ) * ( 1.0 - 0.6 * dust );
	float strength = band * ( 0.3 + 0.7 * toCentre ) + bulge * 0.6;
	return mix( vec3( 0.8, 0.86, 1.0 ), vec3( 1.0, 0.92, 0.78 ), toCentre ) * strength;
}

void main() {
	vec3 direction = normalize( vDirection );
	vec3 colour = skyLight( direction, ${MIE_ANISOTROPY.toFixed(2)} );

	if ( uStarVisibility > 0.0 ) {
		float background = dot( colour, vec3( 0.2126, 0.7152, 0.0722 ) );
		vec3 sky = onStarSphere( direction );
		// Starlight is dimmed near the horizon, where it crosses much more air.
		float horizon = smoothstep( -0.01, 0.2, direction.y );
		float dark = smoothstep( 4.0 * DARK_SKY, 1.5 * DARK_SKY, background );
		colour += ( stars( sky, background, direction.y ) * 0.006 + milkyWay( sky ) * 0.00018 * dark ) * horizon * uStarVisibility;
	}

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

	colour = cloudsOver( colour, direction, CLOUD_MIDDLE - cameraPosition.y );

	gl_FragColor = vec4( colour, 1.0 );
}
`;

export class Sky {
  readonly mesh: Mesh<BufferGeometry, ShaderMaterial>;
  private readonly own: {
    uStarVisibility: IUniform<number>;
    uStarTurn: IUniform<Vector2>;
    uMoonBrightness: IUniform<number>;
    uSunDiscColour: IUniform<Vector3>;
  };

  constructor(uniforms: WorldUniforms, clouds: Clouds) {
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
    geometry.boundingSphere = new Sphere(new Vector3(), Infinity);
    this.own = {
      uStarVisibility: { value: 0 },
      uStarTurn: { value: new Vector2(1, 0) },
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
   * @param turn how far the starry sky has turned (Celestial.skyTurn), in radians
   */
  update(sunHeight: number, sunlight: { r: number; g: number; b: number }, turn: number): void {
    // Which stars show depends on how dark the sky is (see the shader); by day none are worked out.
    this.own.uStarVisibility.value = Math.min(1, Math.max(0, (0.03 - sunHeight) / 0.05));
    this.own.uStarTurn.value.set(Math.cos(turn), Math.sin(turn));
    const daylight = Math.min(1, Math.max(0, (sunHeight + 0.12) / 0.3));
    this.own.uMoonBrightness.value = 0.05 + 0.95 * daylight;
    this.own.uSunDiscColour.value.set(sunlight.r, sunlight.g, sunlight.b).multiplyScalar(28);
  }
}
