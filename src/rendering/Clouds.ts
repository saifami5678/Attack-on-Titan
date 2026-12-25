import {
  ClampToEdgeWrapping,
  Data3DTexture,
  LinearFilter,
  LinearMipmapLinearFilter,
  NoBlending,
  RGFormat,
  RepeatWrapping,
  ShaderMaterial,
  Vector2,
  Vector3,
  WebGLRenderTarget,
  type IUniform,
  type Texture,
  type WebGLRenderer,
} from 'three';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { CLOUD_VOLUME_SIZE } from '../world/CloudNoise';
import { CLOUD_FUNCTIONS, type WorldUniforms } from './WorldShading';

/** Metres above sea level. The observer's ceiling is just below the base. */
export const CLOUD_BASE = 2500;
export const CLOUD_DEPTH = 1400;

/** The map is painted in this many squares per side, a few per frame. */
const TILES = 8;
/** Seconds to fade from one finished map to the next. */
const FADE_SECONDS = 0.9;
/** Pictures averaged together before the world is first shown. */
const FIRST_PICTURES = 5;
/** The largest share an older picture keeps, so that slow changes still come through. */
const LONGEST_MEMORY = 0.72;

/**
 * The cloud map is a round picture of the whole sky, seen from below: straight up is
 * the centre and the horizon is the rim.
 */
export const CLOUD_MAP_FUNCTIONS = /* glsl */ `
const float CLOUD_MAP_RIM = 0.49;
// The height that stands for the whole layer when a picture is adjusted for movement.
const float CLOUD_MIDDLE = ${(CLOUD_BASE + CLOUD_DEPTH * 0.35).toFixed(1)};
vec2 cloudMapUv( vec3 direction ) {
	float fromZenith = acos( clamp( direction.y, 0.0, 1.0 ) ) * 0.63661977;
	return 0.5 + CLOUD_MAP_RIM * fromZenith * direction.xz / max( length( direction.xz ), 1e-5 );
}
`;

/** Draws the painted clouds over a sky colour. Needs the sky functions and light uniforms first. */
export const CLOUD_VIEW_FUNCTIONS = /* glsl */ `
${CLOUD_MAP_FUNCTIONS}
uniform sampler2D uCloudMapOld;
uniform sampler2D uCloudMapNew;
uniform vec3 uCloudShiftOld;
uniform vec3 uCloudShiftNew;
uniform float uCloudMapBlend;
uniform vec3 uCloudSunlight;
uniform vec3 uCloudMoonlight;

// Reads a painted cloud picture, allowing for how far the viewer and the clouds have moved since.
vec4 readClouds( sampler2D map, vec3 toCloud, vec3 shift ) {
	return texture2D( map, cloudMapUv( normalize( toCloud + shift ) ) );
}

// "climb" is the height of the clouds above the point where the line of sight starts.
vec3 cloudsOver( vec3 sky, vec3 direction, float climb ) {
	if ( direction.y <= 0.012 ) return sky;
	float travel = climb / direction.y;
	vec3 toCloud = direction * travel;
	vec4 painted = readClouds( uCloudMapNew, toCloud, uCloudShiftNew );
	if ( uCloudMapBlend < 1.0 ) painted = mix( readClouds( uCloudMapOld, toCloud, uCloudShiftOld ), painted, uCloudMapBlend );
	if ( painted.a <= 0.003 ) return sky;
	vec3 light = painted.rgb * painted.rgb;
	// Lit by the sun and the moon as they shine at the clouds' height: after sunset the sun
	// still reaches them, red, for a while. Each brightens the edges of clouds in front of it.
	float sunCosine = dot( direction, uSunDirection );
	float moonCosine = dot( direction, uMoonDirection );
	float sunRim = skyGlare( sunCosine, 0.55 ) * 0.5 + skyGlare( sunCosine, 0.86 ) * 0.07;
	float moonRim = skyGlare( moonCosine, 0.55 ) * 0.5 + skyGlare( moonCosine, 0.86 ) * 0.07;
	vec3 cloud = uCloudSunlight * ( light.r * 0.25 + light.g * min( sunRim, 0.9 ) )
		+ uCloudMoonlight * ( light.r * 0.25 + light.g * min( moonRim, 0.9 ) )
		+ uAmbientColour * light.b * 0.95;
	vec3 covered = sky * ( 1.0 - painted.a ) + cloud;
	// Far clouds fade into the haze, just as far mountains do.
	float clear = exp( -travel / 42000.0 ) * smoothstep( 0.012, 0.06, direction.y );
	return mix( sky, covered, clear );
}
`;

const VERTEX = /* glsl */ `
void main() {
	gl_Position = vec4( position.xy, 0.0, 1.0 );
}
`;

/**
 * Walks along each line of sight through the cloud layer, measuring how much cloud is
 * in the way and how much sunlight gets that deep. Only amounts of light are stored,
 * not colours, so the clouds redden at sunset without being repainted.
 *
 * Red: sunlight scattered many times (soft white). Green: sunlight scattered once
 * (bright edges near the sun). Blue: light from the sky. Alpha: how solid the cloud is.
 */
const FRAGMENT = /* glsl */ `
precision highp sampler3D;
uniform sampler2D uNoise;
uniform sampler3D uCloudNoise;
uniform vec3 uEye;
uniform vec3 uLight;
uniform float uTurn;
uniform sampler2D uPrevious;
uniform vec3 uPreviousShift;
uniform float uKeep;
uniform float uSize;
${CLOUD_FUNCTIONS}
${CLOUD_MAP_FUNCTIONS}

const float BASE = ${CLOUD_BASE.toFixed(1)};
const float DEPTH = ${CLOUD_DEPTH.toFixed(1)};
const float THICKNESS_PER_METRE = 0.034;
const int STEPS = 52;

float densityAt( vec3 p, float blurLevel, bool fine ) {
	float rise = ( p.y - BASE ) / DEPTH;
	if ( rise <= 0.0 || rise >= 1.0 ) return 0.0;
	float cover = smoothstep( 0.0, 0.7, cloudCoverage( p.xz, 2.5 ) ) * 0.9;
	if ( cover < 0.02 ) return 0.0;
	// Flat bases where rising air reaches its dew point, rounded tops that grow where cover is
	// thick. Fair-weather clouds are wider than tall, so small ones must stay very shallow.
	float top = mix( 0.06, 0.42, smoothstep( 0.1, 0.9, cover ) );
	float climb = rise / top;
	float profile = smoothstep( 0.0, 0.03, rise ) * clamp( 1.0 - pow( climb, 6.0 ), 0.0, 1.0 );
	vec3 q = vec3( p.x + uCloudOffset.x, p.y, p.z + uCloudOffset.y );
	float billow = textureLod( uCloudNoise, q / vec3( 5600.0, 2300.0, 5600.0 ), blurLevel ).r;
	float density = clamp( ( billow * profile - 1.0 + cover ) / max( cover, 0.05 ), 0.0, 1.0 );
	if ( fine && density > 0.0 ) {
		float crinkle = textureLod( uCloudNoise, q / 1270.0, blurLevel ).g * 0.6
			+ textureLod( uCloudNoise, q.zxy / 410.0, blurLevel + 0.5 ).g * 0.4;
		float bite = min( 0.95, crinkle * 1.05 * ( 1.0 - density * 0.85 ) );
		density = clamp( ( density - bite ) / ( 1.0 - bite ), 0.0, 1.0 );
	}
	// Edges stay thin and ragged; only the inside is dense.
	density = smoothstep( 0.02, 0.6, density );
	return density * ( 0.35 + 0.65 * density );
}

// How much cloud lies between this point and the sun.
float towardLight( vec3 p ) {
	float reach = 34.0;
	float blocked = 0.0;
	for ( int i = 0; i < 5; i ++ ) {
		p += uLight * reach;
		blocked += densityAt( p, 0.5 + float( i ) * 0.4, i < 2 ) * reach;
		reach *= 1.85;
	}
	return blocked * THICKNESS_PER_METRE;
}

void main() {
	// Each picture aims its rays slightly differently; averaging them gives soft, smooth edges.
	vec2 nudge = fract( uTurn * vec2( 0.7548777, 0.5698403 ) ) - 0.5;
	vec2 onDisc = ( ( gl_FragCoord.xy + nudge ) / uSize - 0.5 ) / CLOUD_MAP_RIM;
	float fromZenith = length( onDisc );
	gl_FragColor = vec4( 0.0 );
	if ( fromZenith > 1.02 ) return;
	float angle = min( fromZenith, 0.9965 ) * 1.5707963;
	vec3 direction = vec3( onDisc / max( fromZenith, 1e-5 ) * sin( angle ), cos( angle ) ).xzy;

	float start = ( BASE - uEye.y ) / direction.y;
	float path = min( DEPTH / direction.y, 7000.0 );
	float stride = path / float( STEPS );
	float blurLevel = clamp( log2( stride / 60.0 ) + log2( max( start, 4000.0 ) / 12000.0 ) * 0.5, 0.0, 4.0 );
	float jitter = fract( 52.9829189 * fract( dot( gl_FragCoord.xy + mod( uTurn, 64.0 ) * 5.588238, vec2( 0.06711056, 0.00583715 ) ) ) );

	float survives = 1.0;
	vec3 light = vec3( 0.0 );
	if ( start < 90000.0 ) {
		for ( int i = 0; i < STEPS; i ++ ) {
			vec3 p = uEye + direction * ( start + ( float( i ) + jitter ) * stride );
			float density = densityAt( p, blurLevel, true );
			if ( density < 0.004 ) continue;
			float passed = exp( -density * THICKNESS_PER_METRE * stride );
			float blocked = towardLight( p );
			float rise = clamp( ( p.y - BASE ) / DEPTH, 0.0, 1.0 );
			// Light in a cloud bounces many times, so it fades far more slowly than a single ray would.
			vec3 here = vec3(
				0.62 * exp( -blocked * 0.2 ) + 0.38 * exp( -blocked * 0.055 ),
				exp( -blocked ),
				mix( 0.5, 1.0, smoothstep( 0.0, 0.55, rise ) ) * mix( 1.0, 0.72, density )
			);
			light += here * survives * ( 1.0 - passed );
			survives *= passed;
			if ( survives < 0.015 ) break;
		}
	}

	// A few high, thin ice clouds, combed out by the wind.
	vec2 high = uEye.xz + direction.xz * min( ( 9500.0 - uEye.y ) / direction.y, 160000.0 ) + uCloudOffset * 1.7;
	float bent = textureLod( uNoise, high / 61000.0, 1.0 ).r;
	vec2 combed = vec2( dot( high, vec2( 0.91, 0.41 ) ) / 52000.0, dot( high, vec2( -0.41, 0.91 ) ) / 11000.0 + bent * 0.9 );
	float streaks = textureLod( uNoise, combed, 1.0 + blurLevel * 0.5 ).r * 0.65 + textureLod( uNoise, combed * vec2( 3.1, 2.3 ), 1.0 + blurLevel * 0.5 ).r * 0.35;
	float patches = textureLod( uNoise, high / 47000.0 + 0.37, 0.0 ).b;
	float ice = smoothstep( 0.5, 0.85, streaks ) * smoothstep( 0.42, 0.7, patches ) * 0.4;
	light += vec3( 0.85, 0.5, 0.9 ) * ice * survives;
	survives *= 1.0 - ice;

	vec4 painted = vec4( sqrt( clamp( light, 0.0, 1.0 ) ), 1.0 - survives );
	if ( uKeep > 0.0 ) {
		vec3 toCloud = direction * ( CLOUD_MIDDLE - uEye.y ) / direction.y;
		painted = mix( painted, texture2D( uPrevious, cloudMapUv( normalize( toCloud + uPreviousShift ) ) ), uKeep );
	}
	gl_FragColor = painted;
}
`;

interface CloudPicture {
  target: WebGLRenderTarget;
  /** Where the viewer and the drifting clouds were when this picture was painted. */
  readonly eye: Vector3;
  readonly offset: Vector2;
  readonly light: Vector3;
}

/**
 * Paints realistic three-dimensional clouds at a price any graphics chip can pay.
 *
 * Calculating clouds for every pixel of every frame would need a powerful graphics
 * card. Clouds change slowly, so this paints one picture of the whole sky a small
 * square at a time, then fades to it while starting on the next.
 */
export class Clouds {
  /** Merged into the sky material. */
  readonly uniforms = {
    uCloudMapOld: { value: null as Texture | null },
    uCloudMapNew: { value: null as Texture | null },
    uCloudShiftOld: { value: new Vector3() },
    uCloudShiftNew: { value: new Vector3() },
    uCloudMapBlend: { value: 1 },
  } satisfies Record<string, IUniform>;

  private shown: CloudPicture;
  private next: CloudPicture;
  private readonly quad: FullScreenQuad;
  private readonly material: ShaderMaterial;
  private volume: Data3DTexture | null = null;
  private tile = 0;
  private turn = 0;
  private state: 'idle' | 'painting' | 'fading' = 'idle';
  private fade = 1;
  private complete = false;
  /** How many pictures are averaged into the one being shown. */
  private averaged = 0;

  constructor(
    private readonly world: WorldUniforms,
    private resolution = 1024,
  ) {
    this.shown = this.createPicture();
    this.next = this.createPicture();
    this.material = new ShaderMaterial({
      name: 'CloudPainter',
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      uniforms: {
        uNoise: world.uNoise,
        uCloudCover: world.uCloudCover,
        uCloudNoise: { value: null },
        uEye: { value: new Vector3() },
        uLight: { value: new Vector3(0, 1, 0) },
        uCloudOffset: { value: new Vector2() },
        uTurn: { value: 0 },
        uSize: { value: 1 },
        uPrevious: { value: null },
        uPreviousShift: { value: new Vector3() },
        uKeep: { value: 0 },
      },
      depthTest: false,
      depthWrite: false,
      blending: NoBlending,
      toneMapped: false,
    });
    this.quad = new FullScreenQuad(this.material);
  }

  private createPicture(): CloudPicture {
    const target = new WebGLRenderTarget(this.resolution, this.resolution, {
      minFilter: LinearFilter,
      magFilter: LinearFilter,
      wrapS: ClampToEdgeWrapping,
      wrapT: ClampToEdgeWrapping,
      depthBuffer: false,
    });
    target.scissorTest = true;
    return { target, eye: new Vector3(), offset: new Vector2(), light: new Vector3(0, 1, 0) };
  }

  /** Supplies the noise block that clouds are carved from. */
  setVolume(data: Uint8Array<ArrayBuffer>): void {
    this.volume?.dispose();
    const size = CLOUD_VOLUME_SIZE;
    const volume = new Data3DTexture(data, size, size, size);
    volume.format = RGFormat;
    volume.wrapS = RepeatWrapping;
    volume.wrapT = RepeatWrapping;
    volume.wrapR = RepeatWrapping;
    volume.magFilter = LinearFilter;
    volume.minFilter = LinearMipmapLinearFilter;
    volume.generateMipmaps = true;
    volume.needsUpdate = true;
    this.volume = volume;
    this.material.uniforms.uCloudNoise.value = volume;
    this.complete = false;
  }

  setResolution(resolution: number): void {
    if (resolution === this.resolution) return;
    this.resolution = resolution;
    this.shown.target.dispose();
    this.next.target.dispose();
    this.shown = this.createPicture();
    this.next = this.createPicture();
    this.complete = false;
  }

  /** Does this frame's share of the painting. Call once per frame, before drawing the scene. */
  paint(renderer: WebGLRenderer, viewer: Vector3, frameSeconds: number): void {
    if (!this.volume) return;
    if (!this.complete) {
      // The very first pictures are painted in one go, while the loading screen is still up.
      for (let i = 0; i < FIRST_PICTURES; i += 1) {
        if (i === 0) this.averaged = 0;
        this.begin(viewer);
        while (this.state === 'painting') this.paintTile(renderer);
        this.swap();
      }
      this.state = 'idle';
      this.fade = 1;
      this.complete = true;
    } else if (this.state === 'fading') {
      const seconds = this.averaged < FIRST_PICTURES ? FADE_SECONDS / 4 : FADE_SECONDS;
      this.fade = Math.min(1, this.fade + frameSeconds / seconds);
      if (this.fade >= 1) this.state = 'idle';
    } else if (this.state === 'idle') {
      if (this.jumpedSince(this.shown, viewer)) this.averaged = 0;
      if (this.averaged < FIRST_PICTURES || this.outdated(viewer)) this.begin(viewer);
    } else {
      if (this.jumpedSince(this.next, viewer)) {
        this.averaged = 0;
        this.begin(viewer);
      }
      // When time runs fast the sun outpaces the painting, so work quicker.
      const lag = this.next.light.angleTo(this.world.uLightDirection.value);
      const share = lag > 0.06 || this.averaged < FIRST_PICTURES ? 4 : 1;
      for (let i = 0; i < share && this.state === 'painting'; i += 1) this.paintTile(renderer);
      if (this.state !== 'painting') this.swap();
    }
    this.refreshUniforms(viewer);
  }

  /** After a jump in time or place a picture is no guide to what should be seen now. */
  private jumpedSince(picture: CloudPicture, viewer: Vector3): boolean {
    return (
      picture.light.angleTo(this.world.uLightDirection.value) > 0.12 ||
      picture.eye.distanceTo(viewer) > 300
    );
  }

  /** While paused and standing still nothing changes, so nothing needs repainting. */
  private outdated(viewer: Vector3): boolean {
    const { eye, offset, light } = this.shown;
    return (
      offset.distanceTo(this.world.uCloudOffset.value) > 4 ||
      eye.distanceTo(viewer) > 25 ||
      light.angleTo(this.world.uLightDirection.value) > 0.01
    );
  }

  private begin(viewer: Vector3): void {
    const picture = this.next;
    picture.eye.copy(viewer);
    picture.offset.copy(this.world.uCloudOffset.value);
    picture.light.copy(this.world.uLightDirection.value);
    this.turn = (this.turn + 1) % 1024;
    const u = this.material.uniforms;
    u.uEye.value.copy(picture.eye);
    u.uCloudOffset.value.copy(picture.offset);
    u.uLight.value.copy(picture.light);
    u.uLight.value.y = Math.max(u.uLight.value.y, 0.06);
    u.uLight.value.normalize();
    u.uTurn.value = this.turn;
    u.uSize.value = this.resolution;
    u.uKeep.value = Math.min(LONGEST_MEMORY, this.averaged / (this.averaged + 1));
    this.averaged += 1;
    u.uPrevious.value = this.shown.target.texture;
    this.shiftSince(this.shown, viewer, u.uPreviousShift.value);
    this.tile = 0;
    this.state = 'painting';
  }

  private paintTile(renderer: WebGLRenderer): void {
    const size = Math.ceil(this.resolution / TILES);
    const column = this.tile % TILES;
    const row = Math.floor(this.tile / TILES);
    const { target } = this.next;
    target.scissor.set(column * size, row * size, size, size);
    const previous = renderer.getRenderTarget();
    renderer.setRenderTarget(target);
    this.quad.render(renderer);
    renderer.setRenderTarget(previous);
    this.tile += 1;
    if (this.tile >= TILES * TILES) this.state = 'fading';
  }

  private swap(): void {
    const finished = this.next;
    this.next = this.shown;
    this.shown = finished;
    this.fade = 0;
  }

  private refreshUniforms(viewer: Vector3): void {
    const u = this.uniforms;
    u.uCloudMapNew.value = this.shown.target.texture;
    // While the next picture is being painted the old one is incomplete, so only the new one shows.
    u.uCloudMapOld.value = this.next.target.texture;
    u.uCloudMapBlend.value = this.state === 'fading' ? this.fade : 1;
    this.shiftSince(this.shown, viewer, u.uCloudShiftNew.value);
    this.shiftSince(this.next, viewer, u.uCloudShiftOld.value);
  }

  /** How far the viewer has moved relative to the clouds since a picture was painted. */
  private shiftSince(picture: CloudPicture, viewer: Vector3, result: Vector3): void {
    const offset = this.world.uCloudOffset.value;
    result.copy(viewer).sub(picture.eye);
    result.x += offset.x - picture.offset.x;
    result.z += offset.y - picture.offset.y;
  }
}
