import { DoubleSide, MeshStandardMaterial, Vector3, Vector4, type IUniform, type Texture } from 'three';
import { applyWorldShading, replaceOnce, type WorldUniforms } from './WorldShading';

export interface HumanUniforms extends Record<string, IUniform> {
  /** Height of the feet in the world, how high the clothes are wet, and how wet they are. */
  uWet: IUniform<Vector3>;
  /**
   * Indoors: the light of the room's fire or lantern (xyz), and the share of the sky's light
   * that reaches the body through doors and windows (w, 1 outdoors).
   */
  uRoom: IUniform<Vector4>;
}

export function createHumanUniforms(): HumanUniforms {
  return { uWet: { value: new Vector3(0, 0, 0) }, uRoom: { value: new Vector4(0, 0, 0, 1) } };
}

/** Numbers given to each surface by tools/build-human.mjs: skin 0, cloth 1, leather 2, hair 3, eye 4, lash 5. */
const FRAGMENT_FUNCTIONS = /* glsl */ `
uniform sampler2D uHumanColour;
uniform sampler2D uHumanDetail;
uniform vec3 uWet;
uniform vec4 uRoom;
varying vec2 vPicture;
varying float vStuff;
float humanSkin = 0.0;
`;

/** One material for a whole person. What each part is made of comes with the model. */
export function createHumanMaterial(
  uniforms: WorldUniforms,
  own: HumanUniforms,
  colour: Texture,
  detail: Texture,
): MeshStandardMaterial {
  const material = new MeshStandardMaterial({ roughness: 1, metalness: 0, side: DoubleSide });
  material.name = 'Human';
  material.onBeforeCompile = (shader) => {
    applyWorldShading(shader, uniforms, { fragmentFunctions: FRAGMENT_FUNCTIONS });
    Object.assign(shader.uniforms, own, { uHumanColour: { value: colour }, uHumanDetail: { value: detail } });

    let vertex = shader.vertexShader;
    vertex = replaceOnce(vertex, '#include <common>', '#include <common>\nattribute float _material;\nvarying vec2 vPicture;\nvarying float vStuff;');
    vertex = replaceOnce(vertex, '#include <begin_vertex>', '#include <begin_vertex>\n\tvPicture = uv;\n\tvStuff = _material;');
    shader.vertexShader = vertex;

    let fragment = shader.fragmentShader;
    fragment = replaceOnce(
      fragment,
      '#include <map_fragment>',
      /* glsl */ `
	float stuff = floor( vStuff + 0.5 );
	vec4 shape = texture2D( uHumanDetail, vPicture );
	if ( stuff > 2.5 && ( stuff < 3.5 || stuff > 4.5 ) ) {
		// Single hairs are finer than a pixel, so their edge dissolves instead of ending in a line.
		float grain = fract( 52.9829189 * fract( dot( gl_FragCoord.xy, vec2( 0.06711056, 0.00583715 ) ) ) );
		if ( shape.b < 0.2 + 0.6 * grain ) discard;
	}
	diffuseColor.rgb = texture2D( uHumanColour, vPicture ).rgb;
	float skin = 1.0 - step( 0.5, stuff );
	float surfaceRoughness = stuff < 0.5 ? 0.5 : stuff < 1.5 ? 0.93 : stuff < 2.5 ? 0.46 : stuff < 3.5 ? 0.6 : stuff < 4.5 ? 0.1 : 0.8;
	float wet = uWet.z * ( 1.0 - smoothstep( uWet.y - 0.06, uWet.y + 0.06, vWorldPoint.y - uWet.x ) );
	diffuseColor.rgb *= 1.0 - wet * ( stuff < 0.5 ? 0.06 : 0.36 );
	surfaceRoughness = mix( surfaceRoughness, 0.3, wet * 0.75 );`,
    );
    fragment = replaceOnce(fragment, '#include <roughnessmap_fragment>', 'float roughnessFactor = surfaceRoughness;');
    fragment = replaceOnce(
      fragment,
      '#include <normal_fragment_begin>',
      /* glsl */ `
	vec3 normal = normalize( vNormal ) * ( gl_FrontFacing ? 1.0 : -1.0 );
	{
		// Folds and seams, read from the picture. Its directions follow from how it changes per pixel.
		vec2 lean = shape.xy * 2.0 - 1.0;
		vec3 stepX = dFdx( -vViewPosition );
		vec3 stepY = dFdy( -vViewPosition );
		vec2 pictureX = dFdx( vPicture );
		vec2 pictureY = dFdy( vPicture );
		vec3 acrossY = cross( stepY, normal );
		vec3 acrossX = cross( normal, stepX );
		vec3 along = acrossY * pictureX.x + acrossX * pictureY.x;
		vec3 down = acrossY * pictureX.y + acrossX * pictureY.y;
		float longest = max( dot( along, along ), dot( down, down ) );
		if ( longest > 0.0 ) normal = normalize( normal + ( along * lean.x - down * lean.y ) * inversesqrt( longest ) );
	}
	vec3 nonPerturbedNormal = normal;`,
    );
    fragment = replaceOnce(
      fragment,
      '#include <aomap_fragment>',
      /* glsl */ `
	{
		// Indoors only some of the sky's light gets in; street lamps stay outside, the room's own light is there.
		reflectedLight.indirectDiffuse *= uRoom.w;
		reflectedLight.indirectSpecular *= uRoom.w;
		// Light that enters skin comes out again nearby, reddened. It softens the edge of shadows on a face.
		float facing = dot( normal, normalize( ( viewMatrix * vec4( uLightDirection, 0.0 ) ).xyz ) );
		float scattered = max( 0.0, ( facing + 0.4 ) / 1.4 ) - max( 0.0, facing );
		reflectedLight.indirectDiffuse += diffuseColor.rgb * uLightColour * worldSunlight * scattered * skin * vec3( 0.12, 0.035, 0.02 );
		reflectedLight.indirectDiffuse += diffuseColor.rgb * ( ( lampLight( vWorldPoint, 1.0 ) + streetBounce( 0.5 ) ) * uRoom.w + uRoom.xyz );
	}`,
    );
    shader.fragmentShader = fragment;
  };
  material.customProgramCacheKey = () => 'human';
  return material;
}
