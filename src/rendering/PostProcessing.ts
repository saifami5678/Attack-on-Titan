import {
  ClampToEdgeWrapping,
  DepthTexture,
  HalfFloatType,
  LinearFilter,
  Matrix4,
  NearestFilter,
  NoBlending,
  RGBAFormat,
  RGBFormat,
  RedFormat,
  ShaderMaterial,
  UnsignedByteType,
  UnsignedInt101111Type,
  UnsignedIntType,
  Vector2,
  WebGLRenderTarget,
  type IUniform,
  type PerspectiveCamera,
  type Scene,
  type Texture,
  type WebGLRenderer,
} from 'three';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import type { QualityPreset } from './QualityPresets';
import type { FrameLook } from './Renderer';

/**
 * Turns the raw picture into the final image.
 *
 * The scene is first drawn with real-world brightness, where the sun can be a
 * thousand times brighter than a shadow. This stage then adds glare, darkens tight
 * corners, and compresses the brightness range to what a screen can show, much as
 * film does.
 */
const BLOOM_LEVELS = 5;

const VERTEX = /* glsl */ `
varying vec2 vUv;
void main() {
	vUv = uv;
	gl_Position = vec4( position.xy, 0.0, 1.0 );
}
`;

const SHRINK_FRAGMENT = /* glsl */ `
varying vec2 vUv;
uniform sampler2D uImage;
uniform vec2 uTexel;
uniform float uFirst;

vec3 grab( vec2 offset ) {
	return min( texture2D( uImage, vUv + offset * uTexel ).rgb, vec3( 400.0 ) );
}
float share( vec3 c ) {
	// On the first step, very bright single pixels count less so they cannot flicker.
	return mix( 1.0, 1.0 / ( 1.0 + max( c.r, max( c.g, c.b ) ) * 0.25 ), uFirst );
}
void main() {
	vec3 a = grab( vec2( -1.0, -1.0 ) );
	vec3 b = grab( vec2( 1.0, -1.0 ) );
	vec3 c = grab( vec2( -1.0, 1.0 ) );
	vec3 d = grab( vec2( 1.0, 1.0 ) );
	vec3 e = grab( vec2( 0.0 ) );
	float wa = share( a ), wb = share( b ), wc = share( c ), wd = share( d ), we = share( e ) * 2.0;
	gl_FragColor = vec4( ( a * wa + b * wb + c * wc + d * wd + e * we ) / ( wa + wb + wc + wd + we ), 1.0 );
}
`;

const GROW_FRAGMENT = /* glsl */ `
varying vec2 vUv;
uniform sampler2D uImage;
uniform sampler2D uBase;
uniform vec2 uTexel;
uniform float uSpread;
void main() {
	vec3 sum = texture2D( uImage, vUv ).rgb * 4.0;
	sum += texture2D( uImage, vUv + vec2( 1.0, 0.0 ) * uTexel ).rgb * 2.0;
	sum += texture2D( uImage, vUv - vec2( 1.0, 0.0 ) * uTexel ).rgb * 2.0;
	sum += texture2D( uImage, vUv + vec2( 0.0, 1.0 ) * uTexel ).rgb * 2.0;
	sum += texture2D( uImage, vUv - vec2( 0.0, 1.0 ) * uTexel ).rgb * 2.0;
	sum += texture2D( uImage, vUv + uTexel ).rgb + texture2D( uImage, vUv - uTexel ).rgb;
	sum += texture2D( uImage, vUv + vec2( 1.0, -1.0 ) * uTexel ).rgb + texture2D( uImage, vUv + vec2( -1.0, 1.0 ) * uTexel ).rgb;
	gl_FragColor = vec4( mix( texture2D( uBase, vUv ).rgb, sum / 16.0, uSpread ), 1.0 );
}
`;

const CONTACT_FRAGMENT = /* glsl */ `
varying vec2 vUv;
uniform highp sampler2D uDepth;
uniform mat4 uInverseProjection;
uniform float uPixelsPerMetre;
uniform vec2 uTexel;

vec3 viewPoint( vec2 at ) {
	vec4 p = uInverseProjection * vec4( vec3( at, textureLod( uDepth, at, 0.0 ).r ) * 2.0 - 1.0, 1.0 );
	return p.xyz / p.w;
}
void main() {
	vec3 centre = viewPoint( vUv );
	float away = -centre.z;
	if ( away > 90.0 ) { gl_FragColor = vec4( 1.0 ); return; }
	vec3 right = viewPoint( vUv + vec2( uTexel.x, 0.0 ) ) - centre;
	vec3 left = centre - viewPoint( vUv - vec2( uTexel.x, 0.0 ) );
	vec3 up = viewPoint( vUv + vec2( 0.0, uTexel.y ) ) - centre;
	vec3 down = centre - viewPoint( vUv - vec2( 0.0, uTexel.y ) );
	// Taking the smaller step on each side avoids false edges at outlines.
	vec3 normal = normalize( cross( abs( right.z ) < abs( left.z ) ? right : left, abs( up.z ) < abs( down.z ) ? up : down ) );
	float turn = fract( 52.9829189 * fract( dot( gl_FragCoord.xy, vec2( 0.06711056, 0.00583715 ) ) ) ) * 6.2831853;
	const int SAMPLES = 12;
	const float REACH = 0.85;
	float pixels = clamp( uPixelsPerMetre * REACH / away, 3.0, 70.0 );
	float blocked = 0.0;
	for ( int i = 0; i < SAMPLES; i ++ ) {
		float ring = sqrt( ( float( i ) + 0.5 ) / float( SAMPLES ) );
		float angle = float( i ) * 2.3999632 + turn;
		vec3 ray = viewPoint( vUv + vec2( cos( angle ), sin( angle ) ) * ring * pixels * uTexel ) - centre;
		float reach = dot( ray, ray );
		blocked += max( 0.0, dot( ray, normal ) - 0.01 - 0.0012 * away ) / ( reach + 0.04 ) * smoothstep( REACH * REACH * 1.6, 0.0, reach );
	}
	float open = clamp( 1.0 - blocked * 0.95 / float( SAMPLES ), 0.0, 1.0 );
	gl_FragColor = vec4( mix( open, 1.0, smoothstep( 45.0, 90.0, away ) ) );
}
`;

const FINAL_FRAGMENT = /* glsl */ `
varying vec2 vUv;
uniform sampler2D uImage;
uniform sampler2D uBloom;
uniform sampler2D uContact;
uniform vec2 uTexel;
uniform float uBloomAmount;
uniform float uNight;
uniform float uRelief;
uniform float uSharpen;
#include <tonemapping_pars_fragment>

// Very bright pixels are squeezed before averaging, so edges against the sky stay smooth.
vec3 squeeze( vec3 c ) { return c / ( 1.0 + max( c.r, max( c.g, c.b ) ) * toneMappingExposure ); }
vec3 unsqueeze( vec3 c ) { return c / max( 1e-3, 1.0 - max( c.r, max( c.g, c.b ) ) * toneMappingExposure ); }
float lightness( vec3 c ) { return dot( c, vec3( 0.299, 0.587, 0.114 ) ) * toneMappingExposure; }

vec3 readScene() {
	#ifdef SMOOTH_EDGES
		// FXAA: finds jagged edges by contrast and blurs only along them.
		vec3 m = squeeze( texture2D( uImage, vUv ).rgb );
		vec3 nw = squeeze( texture2D( uImage, vUv + vec2( -0.5, 0.5 ) * uTexel ).rgb );
		vec3 ne = squeeze( texture2D( uImage, vUv + vec2( 0.5, 0.5 ) * uTexel ).rgb );
		vec3 sw = squeeze( texture2D( uImage, vUv + vec2( -0.5, -0.5 ) * uTexel ).rgb );
		vec3 se = squeeze( texture2D( uImage, vUv + vec2( 0.5, -0.5 ) * uTexel ).rgb );
		float lm = lightness( m ), lnw = lightness( nw ), lne = lightness( ne ), lsw = lightness( sw ), lse = lightness( se );
		float low = min( lm, min( min( lnw, lne ), min( lsw, lse ) ) );
		float high = max( lm, max( max( lnw, lne ), max( lsw, lse ) ) );
		if ( high - low < max( 0.02, high * 0.1 ) ) return unsqueeze( m );
		vec2 along = vec2( ( lsw + lse ) - ( lnw + lne ), ( lnw + lsw ) - ( lne + lse ) );
		float soften = max( ( lnw + lne + lsw + lse ) * 0.03, 0.0078 );
		float scale = 1.0 / ( min( abs( along.x ), abs( along.y ) ) + soften );
		along = clamp( along * scale, vec2( -6.0 ), vec2( 6.0 ) ) * uTexel;
		vec3 narrow = 0.5 * ( squeeze( texture2D( uImage, vUv + along * -0.1667 ).rgb ) + squeeze( texture2D( uImage, vUv + along * 0.1667 ).rgb ) );
		vec3 broad = narrow * 0.5 + 0.25 * ( squeeze( texture2D( uImage, vUv - along * 0.5 ).rgb ) + squeeze( texture2D( uImage, vUv + along * 0.5 ).rgb ) );
		float lb = lightness( broad );
		return unsqueeze( lb < low || lb > high ? narrow : broad );
	#elif defined( SHARPEN )
		// Contrast-adaptive sharpening: each pixel is set apart from its four neighbours, less
		// where the contrast is already high, so that edges do not get bright or dark rims.
		vec3 m = squeeze( texture2D( uImage, vUv ).rgb ) * toneMappingExposure;
		vec3 n = squeeze( texture2D( uImage, vUv + vec2( 0.0, uTexel.y ) ).rgb ) * toneMappingExposure;
		vec3 s = squeeze( texture2D( uImage, vUv - vec2( 0.0, uTexel.y ) ).rgb ) * toneMappingExposure;
		vec3 e = squeeze( texture2D( uImage, vUv + vec2( uTexel.x, 0.0 ) ).rgb ) * toneMappingExposure;
		vec3 w = squeeze( texture2D( uImage, vUv - vec2( uTexel.x, 0.0 ) ).rgb ) * toneMappingExposure;
		vec3 low = min( m, min( min( n, s ), min( e, w ) ) );
		vec3 high = max( m, max( max( n, s ), max( e, w ) ) );
		vec3 room = sqrt( clamp( min( low, 1.0 - high ) / max( high, vec3( 1e-4 ) ), 0.0, 1.0 ) );
		vec3 weight = room * ( -1.0 / mix( 8.0, 5.0, uSharpen ) );
		vec3 sharp = clamp( ( m + ( n + s + e + w ) * weight ) / ( 1.0 + 4.0 * weight ), 0.0, 0.999 );
		return unsqueeze( sharp / toneMappingExposure );
	#else
		return texture2D( uImage, vUv ).rgb;
	#endif
}

void main() {
	vec3 colour = readScene();
	#ifdef CONTACT_SHADING
		float open = 0.0;
		for ( int y = 0; y < 4; y ++ ) for ( int x = 0; x < 4; x ++ )
			open += texture2D( uContact, vUv + ( vec2( x, y ) - 1.5 ) * uTexel * 2.0 ).r;
		colour *= mix( 0.35, 1.0, open / 16.0 );
	#endif
	#ifdef BLOOM
		colour = mix( colour, texture2D( uBloom, vUv ).rgb, uBloomAmount );
	#endif

	// In dim light human eyes lose colour and favour blue. Around a lamp they see colours again.
	float brightness = dot( colour, vec3( 0.2126, 0.7152, 0.0722 ) );
	float warmth = smoothstep( 0.0, 0.5, ( colour.r - colour.b ) / max( colour.r, 1e-5 ) );
	colour = mix( colour, brightness * vec3( 0.78, 0.94, 1.3 ), uNight * 0.55 * ( 1.0 - 0.9 * warmth ) );

	// Standing in shade under a bright sky, eyes adapt to both at once. Landscape
	// photographers do the same with a graduated filter; this evens out the two.
	float level = max( brightness * toneMappingExposure, 2e-4 );
	colour *= pow( level / 0.2, -0.4 * uRelief );

	vec3 mapped = AgXToneMapping( colour );
	// AgX is deliberately flat; this restores the contrast and richness of a finished photo.
	float grey = dot( mapped, vec3( 0.2126, 0.7152, 0.0722 ) );
	mapped = max( vec3( 0.0 ), mix( vec3( grey ), mapped, mix( 1.25, 1.08, uRelief ) ) );
	mapped = pow( mapped, vec3( mix( 1.2, 1.08, uRelief ) ) ) * 1.15;

	vec2 fromCentre = vUv - 0.5;
	mapped *= 1.0 - dot( fromCentre, fromCentre ) * 0.28;
	gl_FragColor = sRGBTransferOETF( vec4( clamp( mapped, 0.0, 1.0 ), 1.0 ) );

	// A trace of noise hides colour bands in smooth skies.
	float grain = fract( 52.9829189 * fract( dot( gl_FragCoord.xy, vec2( 0.06711056, 0.00583715 ) ) ) ) - 0.5;
	gl_FragColor.rgb += grain / 255.0;
}
`;

type Uniforms = Record<string, IUniform>;

function createStage(name: string, fragmentShader: string, uniforms: Uniforms): ShaderMaterial {
  return new ShaderMaterial({
    name,
    vertexShader: VERTEX,
    fragmentShader,
    uniforms,
    depthTest: false,
    depthWrite: false,
    blending: NoBlending,
    toneMapped: false,
  });
}

function createColourTarget(width: number, height: number): WebGLRenderTarget {
  // 32 bits per pixel instead of 64: half the memory traffic, which is what limits built-in graphics.
  return new WebGLRenderTarget(width, height, {
    format: RGBFormat,
    type: UnsignedInt101111Type,
    minFilter: LinearFilter,
    magFilter: LinearFilter,
    wrapS: ClampToEdgeWrapping,
    wrapT: ClampToEdgeWrapping,
    depthBuffer: false,
  });
}

export class PostProcessing {
  private sceneTarget: WebGLRenderTarget | null = null;
  private contactTarget: WebGLRenderTarget | null = null;
  private shrinkTargets: WebGLRenderTarget[] = [];
  private growTargets: WebGLRenderTarget[] = [];
  private readonly quad = new FullScreenQuad();
  private readonly size = new Vector2(1, 1);
  private preset: QualityPreset | null = null;

  private readonly shrink = createStage('BloomShrink', SHRINK_FRAGMENT, {
    uImage: { value: null },
    uTexel: { value: new Vector2() },
    uFirst: { value: 0 },
  });
  private readonly grow = createStage('BloomGrow', GROW_FRAGMENT, {
    uImage: { value: null },
    uBase: { value: null },
    uTexel: { value: new Vector2() },
    uSpread: { value: 0.62 },
  });
  private readonly contact = createStage('ContactShading', CONTACT_FRAGMENT, {
    uDepth: { value: null },
    uInverseProjection: { value: new Matrix4() },
    uPixelsPerMetre: { value: 1 },
    uTexel: { value: new Vector2() },
  });
  private readonly final = createStage('FinalImage', FINAL_FRAGMENT, {
    uImage: { value: null },
    uBloom: { value: null },
    uContact: { value: null },
    uTexel: { value: new Vector2() },
    uBloomAmount: { value: 0.045 },
    uNight: { value: 0 },
    uRelief: { value: 0 },
    uSharpen: { value: 0 },
    toneMappingExposure: { value: 1 },
  });

  constructor(private readonly renderer: WebGLRenderer) {}

  configure(preset: QualityPreset, width: number, height: number): void {
    this.preset = preset;
    this.size.set(Math.max(1, width), Math.max(1, height));
    this.releaseTargets();

    const target = new WebGLRenderTarget(width, height, {
      format: preset.contactShading ? RGBAFormat : RGBFormat,
      type: preset.contactShading ? HalfFloatType : UnsignedInt101111Type,
      samples: preset.multisampling,
      minFilter: LinearFilter,
      magFilter: LinearFilter,
      depthBuffer: true,
    });
    if (preset.contactShading) {
      const depth = new DepthTexture(width, height, UnsignedIntType);
      depth.minFilter = NearestFilter;
      depth.magFilter = NearestFilter;
      target.depthTexture = depth;
      this.contactTarget = new WebGLRenderTarget(Math.ceil(width / 2), Math.ceil(height / 2), {
        format: RedFormat,
        type: UnsignedByteType,
        depthBuffer: false,
      });
    }
    this.sceneTarget = target;

    if (preset.bloom) {
      let w = width;
      let h = height;
      for (let i = 0; i < BLOOM_LEVELS; i += 1) {
        w = Math.max(2, Math.floor(w / 2));
        h = Math.max(2, Math.floor(h / 2));
        this.shrinkTargets.push(createColourTarget(w, h));
        if (i < BLOOM_LEVELS - 1) this.growTargets.push(createColourTarget(w, h));
      }
    }

    const defines: Record<string, string> = {};
    if (preset.multisampling === 0) defines.SMOOTH_EDGES = '';
    else if (preset.sharpening > 0) defines.SHARPEN = '';
    this.final.uniforms.uSharpen.value = preset.sharpening;
    if (preset.bloom) defines.BLOOM = '';
    if (preset.contactShading) defines.CONTACT_SHADING = '';
    // Rebuilding the shader causes a hitch, so skip it when only the size has changed.
    if (JSON.stringify(defines) !== JSON.stringify(this.final.defines)) {
      this.final.defines = defines;
      this.final.needsUpdate = true;
    }
  }

  /** Gets every material of a scene ready to draw, several at once, without holding up the app. */
  async prepare(scene: Scene, camera: PerspectiveCamera): Promise<void> {
    // Materials are adapted to what they are drawn into, so this has to be set first.
    this.renderer.setRenderTarget(this.sceneTarget);
    const ready = this.renderer.compileAsync(scene, camera);
    this.renderer.setRenderTarget(null);
    await ready;
  }

  private draw(material: ShaderMaterial, target: WebGLRenderTarget | null): void {
    this.renderer.setRenderTarget(target);
    this.quad.material = material;
    this.quad.render(this.renderer);
  }

  render(scene: Scene, camera: PerspectiveCamera, look: FrameLook): void {
    const target = this.sceneTarget;
    if (!target || !this.preset) throw new Error('PostProcessing was used before configure()');

    this.renderer.setRenderTarget(target);
    this.renderer.render(scene, camera);

    if (this.contactTarget) {
      const u = this.contact.uniforms;
      u.uDepth.value = target.depthTexture;
      u.uInverseProjection.value.copy(camera.projectionMatrixInverse);
      u.uPixelsPerMetre.value = camera.projectionMatrix.elements[5] * this.size.y * 0.5;
      u.uTexel.value.set(1 / this.size.x, 1 / this.size.y);
      this.draw(this.contact, this.contactTarget);
    }

    if (this.preset.bloom) this.renderBloom(target.texture);

    const u = this.final.uniforms;
    u.uImage.value = target.texture;
    u.uBloom.value = this.growTargets[0]?.texture ?? null;
    u.uContact.value = this.contactTarget?.texture ?? null;
    u.uTexel.value.set(1 / this.size.x, 1 / this.size.y);
    u.uNight.value = look.night;
    u.uRelief.value = look.relief;
    u.toneMappingExposure.value = look.exposure;
    this.draw(this.final, null);
  }

  /** Glare: the picture is shrunk several times, then the small blurry copies are added back. */
  private renderBloom(source: Texture): void {
    let image = source;
    let width = this.size.x;
    let height = this.size.y;
    this.shrinkTargets.forEach((target, i) => {
      const u = this.shrink.uniforms;
      u.uImage.value = image;
      u.uTexel.value.set(1 / width, 1 / height);
      u.uFirst.value = i === 0 ? 1 : 0;
      this.draw(this.shrink, target);
      image = target.texture;
      width = target.width;
      height = target.height;
    });
    for (let i = this.growTargets.length - 1; i >= 0; i -= 1) {
      const u = this.grow.uniforms;
      const smaller = this.shrinkTargets[i + 1];
      u.uImage.value = image;
      u.uBase.value = this.shrinkTargets[i].texture;
      u.uTexel.value.set(1 / smaller.width, 1 / smaller.height);
      this.draw(this.grow, this.growTargets[i]);
      image = this.growTargets[i].texture;
    }
  }

  private releaseTargets(): void {
    this.sceneTarget?.depthTexture?.dispose();
    this.sceneTarget?.dispose();
    this.contactTarget?.dispose();
    for (const target of [...this.shrinkTargets, ...this.growTargets]) target.dispose();
    this.sceneTarget = null;
    this.contactTarget = null;
    this.shrinkTargets = [];
    this.growTargets = [];
  }

  dispose(): void {
    this.releaseTargets();
    this.quad.dispose();
    for (const material of [this.shrink, this.grow, this.contact, this.final]) material.dispose();
  }
}
