import {
  BufferAttribute,
  DoubleSide,
  DynamicDrawUsage,
  Frustum,
  Group,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Matrix4,
  Mesh,
  MeshDepthMaterial,
  MeshLambertMaterial,
  MeshStandardMaterial,
  RGBADepthPacking,
  Sphere,
  Vector3,
  type Camera,
  type DataTexture,
  type IUniform,
  type Material,
  type Texture,
} from 'three';
import { CLIP_FRAMES, FALL_LYING, ROWS_PER_CLIP, ROWS_PER_TITAN, TITAN_CLIP } from '../people/Clips';
import { figureUrl, type FigureShape } from '../people/Figures';
import { loadPicture } from '../people/HumanModel';
import { HAIR_COLOURS } from '../people/town/Residents';
import { MOST_TITANS, TITAN_SKIN_TONES, type Titan } from '../titans/TitanSystem';
import { FADE, POSE_FUNCTIONS, createCrowdUniforms, poseDefines, type CrowdUniforms } from './CrowdMaterial';
import type { QualityPreset } from './QualityPresets';
import type { WallHorizon } from './WallHorizon';
import { applyWorldShading, replaceOnce, type WorldUniforms } from './WorldShading';

/**
 * Each shape is used while a Titan looks no bigger than a person would at this many metres,
 * so a Titan ten metres tall keeps its finest shape five times further away. The last
 * shape is used beyond.
 */
const LEVEL_DISTANCES = [9, 24, 70];
const LEVELS = 4;
/** The shape that casts the shadow of each level. */
const SHADOW_LEVELS = [2, 2, 3, 3];
/** Levels below this move smoothly. */
const SMOOTH_LEVELS = 2;
/** At most this many Titans are drawn with the finest shape at once. */
const FINEST = 2;
/** Titans further away than this are lost in the haze. */
const FURTHEST = 3200;

const smoothstep = (value: number): number => {
  const t = Math.min(1, Math.max(0, value));
  return t * t * (3 - 2 * t);
};

/**
 * Where the middle of a Titan's body is, as shares of its height above and ahead of its
 * feet, and how far the body reaches from there. It moves forwards and down as the Titan
 * falls on its face.
 * @param fallen how far the falling movement has come, 0 to 1, or 0 for one that stands
 */
export function bodyBounds(fallen: number): { up: number; ahead: number; reach: number } {
  const lying = smoothstep(fallen / FALL_LYING);
  return { up: 0.5 - 0.3 * lying, ahead: 0.15 * lying, reach: 0.62 + 0.03 * lying };
}

interface Level {
  mesh: Mesh<InstancedBufferGeometry>;
  place: InstancedBufferAttribute;
  clips: InstancedBufferAttribute;
  look: InstancedBufferAttribute;
  style: InstancedBufferAttribute;
  count: number;
}

interface FigureDrawing {
  materials: Material[];
  levels: Level[];
}

/** The shared picture of hair, eyebrows and eyes, as made by tools/build-titans.mjs. */
const PICTURE = 2048;
/** How far apart the eye colours lie in the picture, from left to right. */
export const EYE_STEP = 256 / PICTURE;

/** Seen by the vertex shader: per Titan, its skin tone, hair colour and eyes. */
const COLOUR_VERTEX = /* glsl */ `
uniform vec3 uSkinTones[ ${TITAN_SKIN_TONES.length} ];
uniform vec3 uHairColours[ ${HAIR_COLOURS.length} ];
uniform float uEyeStep;
varying vec3 vSkin;
varying vec3 vHair;
varying vec2 vPicture;
varying float vStuff;
varying vec3 vRest;
varying float vSize;
`;

/**
 * Surfaces as numbered by tools/build-titans.mjs: skin 0, hair 3, eye 4, eyebrow 5. The skin
 * has no picture. Its colour is made here: the Titan's own tone, made uneven by blotches,
 * redder where blood shows (ears, nose, cheeks, knuckles, knees), the lips, and faint veins
 * where the skin is thin. Close by, fine bumps catch the light.
 * Everything is measured on the body at rest, so the marks move with the skin.
 */
const COLOUR_FRAGMENT = /* glsl */ `
uniform sampler2D uColour;
uniform sampler2D uDetail;
varying vec3 vSkin;
varying vec3 vHair;
varying vec2 vPicture;
varying float vStuff;
varying vec3 vRest;
varying float vSize;
varying float vShown;

float titanHash( vec3 p ) {
	p = fract( p * 0.3183099 + 0.1 );
	p *= 17.0;
	return fract( p.x * p.y * p.z * ( p.x + p.y + p.z ) );
}

/** Smooth noise between 0 and 1, changing about once per unit. Its grid shows when looked at closely, so fine patterns turn it. */
float titanNoise( vec3 x ) {
	vec3 i = floor( x );
	vec3 f = fract( x );
	f = f * f * ( 3.0 - 2.0 * f );
	return mix(
		mix( mix( titanHash( i ), titanHash( i + vec3( 1.0, 0.0, 0.0 ) ), f.x ),
			mix( titanHash( i + vec3( 0.0, 1.0, 0.0 ) ), titanHash( i + vec3( 1.0, 1.0, 0.0 ) ), f.x ), f.y ),
		mix( mix( titanHash( i + vec3( 0.0, 0.0, 1.0 ) ), titanHash( i + vec3( 1.0, 0.0, 1.0 ) ), f.x ),
			mix( titanHash( i + vec3( 0.0, 1.0, 1.0 ) ), titanHash( i + vec3( 1.0, 1.0, 1.0 ) ), f.x ), f.y ),
		f.z );
}

/** How much a pattern this many units across still shows when a pixel covers this much: none once it is finer than a pixel. */
float titanVisible( float across, float pixel ) {
	return 1.0 - smoothstep( 0.5 * across, 1.5 * across, pixel );
}
`;

/** Takes a surface apart: its kind, and for the skin its redness, lips and veins. */
const SURFACE = /* glsl */ `
	float stuff = floor( vStuff + 0.5 );
	bool skinned = stuff < 0.5;
	bool eye = abs( stuff - 4.0 ) < 0.5;
	bool hairy = abs( stuff - 3.0 ) < 0.5 || abs( stuff - 5.0 ) < 0.5;
	float lips = skinned ? clamp( vPicture.x * 2.0 - 1.0, 0.0, 1.0 ) : 0.0;
	float flush = skinned && vPicture.x <= 0.5 ? vPicture.x * 2.0 : 0.0;
	float thin = skinned ? vPicture.y : 0.0;
	// Metres of the body at rest that one pixel covers.
	float pixel = length( fwidth( vRest ) );
	float vein = 0.0;
	#ifdef TITAN_MARKS
		{
			// Veins: thin lines where a smooth pattern crosses its middle.
			float a = 1.0 - abs( 2.0 * titanNoise( vRest * vec3( 11.0, 4.0, 11.0 ) ) - 1.0 );
			float b = 1.0 - abs( 2.0 * titanNoise( vRest * vec3( 23.0, 9.0, 23.0 ) + 7.3 ) - 1.0 );
			vein = thin * max( smoothstep( 0.9, 0.97, a ), 0.6 * smoothstep( 0.92, 0.98, b ) ) * titanVisible( 0.006, pixel );
		}
	#endif`;

const SKIN_COLOUR = /* glsl */ `
	vec3 surfaceColour;
	if ( skinned ) {
		surfaceColour = vSkin;
		#ifdef TITAN_MARKS
			float blotch = titanNoise( vRest * 6.0 );
			float mottle = titanNoise( vRest * 21.0 + 3.1 );
			surfaceColour *= 0.94 + 0.12 * blotch;
			// Some patches redder, as blood shows more there.
			flush = clamp( flush + 0.35 * ( mottle - 0.45 ), 0.0, 1.0 );
			surfaceColour *= mix( vec3( 1.0 ), vec3( 0.83, 0.88, 0.98 ), 0.55 * vein );
		#endif
		surfaceColour *= mix( vec3( 1.0 ), vec3( 1.0, 0.8, 0.8 ), 0.6 * flush );
		surfaceColour *= mix( vec3( 1.0 ), vec3( 0.92, 0.7, 0.7 ), lips );
	} else {
		vec4 shape = texture2D( uDetail, vPicture );
		if ( hairy ) {
			#ifdef TITAN_COVERAGE
				// With edge smoothing, the share of the pixel that hair covers is drawn: hair with
				// a crisp edge, eyebrows thinning out softly.
				diffuseColor.a = stuff > 4.5
					? smoothstep( 0.1, 0.7, shape.b )
					: clamp( ( shape.b - 0.4 ) / max( fwidth( shape.b ), 0.0001 ) + 0.5, 0.0, 1.0 );
				if ( diffuseColor.a <= 0.0 ) discard;
			#else
				// Single hairs are finer than a pixel, so their edge dissolves instead of ending in a line.
				float strand = fract( 52.9829189 * fract( dot( gl_FragCoord.xy, vec2( 0.00583715, 0.06711056 ) ) ) );
				if ( shape.b < 0.3 + 0.4 * strand ) discard;
			#endif
		}
		surfaceColour = texture2D( uColour, vPicture ).rgb;
		// Hair and eyebrows are painted grey, and every Titan has its own colour.
		if ( hairy ) surfaceColour *= 2.5 * vHair;
		// The eyes lie in the shade of their sockets.
		if ( eye ) surfaceColour *= 0.9;
	}
	diffuseColor.rgb = surfaceColour;`;

/** Close by, on good graphics: the fine bumps of the skin, and veins standing out a little. */
const SKIN_BUMPS = /* glsl */ `
	#ifdef TITAN_BUMPS
	{
		float rough = skinned ? 1.0 - lips : 0.0;
		const mat3 turn = mat3( 0.48, -0.6, 0.64, 0.8, 0.6, 0.0, -0.384, 0.528, 0.768 );
		float bumps = rough * (
			0.0004 * titanNoise( turn * vRest * 90.0 ) * titanVisible( 0.011, pixel ) +
			0.0001 * titanNoise( turn * ( turn * vRest ) * 240.0 ) * titanVisible( 0.004, pixel )
		) + 0.0007 * vein;
		// Bumps in metres of the world: the Titan is this many times bigger than its figure.
		bumps *= vSize;
		vec3 stepX = dFdx( -vViewPosition );
		vec3 stepY = dFdy( -vViewPosition );
		vec3 acrossY = cross( stepY, normal );
		vec3 acrossX = cross( normal, stepX );
		float area = dot( stepX, acrossY );
		vec3 slope = sign( area ) * ( dFdx( bumps ) * acrossY + dFdy( bumps ) * acrossX );
		normal = normalize( abs( area ) * normal - slope );
	}
	#endif`;

/** The shared picture of hair, eyebrows and eyes, and its shape picture (where the hair is). */
export interface TitanPictures {
  colour: Texture;
  detail: Texture;
}

/**
 * Draws the Titans with the same baked movements and shader skinning as the townspeople
 * (see Crowd.ts and CrowdMaterial.ts). Each has its own skin tone, hair and eye colour
 * (TitanSystem.chooseLooks); the skin is made in the shader, the hair, eyebrows and eyes
 * come from one shared picture.
 */
export class TitanDrawing {
  readonly group = new Group();
  private readonly frustum = new Frustum();
  private readonly viewProjection = new Matrix4();
  private readonly bounds = new Sphere();
  private readonly seen: { titan: Titan; distance: number }[] = [];
  private drawn = 0;

  /** Loads the shared picture, at a size that suits the graphics, and prepares the drawing. */
  static async create(
    shapes: readonly FigureShape[],
    poses: DataTexture,
    world: WorldUniforms,
    preset: QualityPreset,
  ): Promise<TitanDrawing> {
    const size = Math.min(PICTURE, 2 * preset.crowd.textureSize);
    const [colour, detail] = await Promise.all([
      loadPicture(figureUrl('titans_colour.jpg', 'titan'), size, true, preset.anisotropy),
      loadPicture(figureUrl('titans_detail.jpg', 'titan'), size, false, preset.anisotropy),
    ]);
    return new TitanDrawing(shapes, poses, world, preset, { colour, detail });
  }

  private constructor(
    shapes: readonly FigureShape[],
    poses: DataTexture,
    world: WorldUniforms,
    private readonly preset: QualityPreset,
    private readonly pictures: TitanPictures,
  ) {
    const crowd = createCrowdUniforms();
    crowd.uPoses.value = poses;
    const shared = {
      uColour: { value: pictures.colour },
      uDetail: { value: pictures.detail },
      uEyeStep: { value: EYE_STEP },
      uSkinTones: { value: TITAN_SKIN_TONES.map(([r, g, b]) => new Vector3(r, g, b)) },
      uHairColours: { value: HAIR_COLOURS.map(([r, g, b]) => new Vector3(r, g, b)) },
    };
    this.figures = shapes.map((shape, index) => {
      const neck = shape.bones.find((bone) => bone.name === 'neck')?.at;
      if (!neck) throw new Error(`The Titan ${shape.name} has no neck`);
      const own = { ...shared, uFirstRow: { value: index * ROWS_PER_TITAN }, uNeck: { value: neck.clone() } };
      const coverage = preset.multisampling > 0;
      const near = createSkinMaterial(world, crowd, own, true, preset.richGround, coverage);
      const far = createSkinMaterial(world, crowd, own, false, false, coverage);
      const shadow = createShadowMaterial(crowd, own);
      return { materials: [near, far, shadow], levels: createLevels(shape, near, far, shadow) };
    });
    for (const figure of this.figures) for (const { mesh } of figure.levels) this.group.add(mesh);
  }

  private readonly figures: FigureDrawing[];

  /** Titans drawn in the last picture. */
  get count(): number {
    return this.drawn;
  }

  /** Chooses which Titans are drawn, and how, for the next picture. */
  update(titans: readonly Titan[], camera: Camera, viewer: Vector3, horizon: WallHorizon | null): void {
    const { seen, bounds } = this;
    this.viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.viewProjection);
    seen.length = 0;
    for (const titan of titans) {
      if (!titan.active || titan.shown <= 0.002) continue;
      const distance = Math.hypot(titan.x - viewer.x, titan.y + titan.height / 2 - viewer.y, titan.z - viewer.z);
      if (distance > FURTHEST) continue;
      const { up, ahead, reach } = bodyBounds(titan.now === TITAN_CLIP.fall ? titan.nowTime : 0);
      bounds.center.set(
        titan.x - Math.sin(titan.yaw) * ahead * titan.height,
        titan.y + up * titan.height,
        titan.z - Math.cos(titan.yaw) * ahead * titan.height,
      );
      bounds.radius = reach * titan.height + 1;
      if (!this.frustum.intersectsSphere(bounds)) continue;
      if (horizon?.hides(titan.x, titan.z, 0.3 * titan.height, titan.y + titan.height)) continue;
      seen.push({ titan, distance });
    }
    seen.sort((a, b) => a.distance - b.distance);

    for (const figure of this.figures) for (const level of figure.levels) level.count = 0;
    let finest = 0;
    for (const { titan, distance } of seen) {
      let level = LEVEL_DISTANCES.findIndex((limit) => distance / titan.size < limit);
      if (level < 0) level = LEVELS - 1;
      level = Math.max(level, this.preset.personDetail);
      if (level === 0 && finest >= FINEST) level = 1;
      if (level === 0) finest += 1;
      write(this.figures[titan.figure].levels[level], titan);
    }
    for (const figure of this.figures) {
      for (const level of figure.levels) {
        const { mesh, count } = level;
        mesh.visible = count > 0;
        mesh.geometry.instanceCount = count;
        if (count === 0) continue;
        for (const attribute of [level.place, level.clips, level.look, level.style]) {
          attribute.clearUpdateRanges();
          attribute.addUpdateRange(0, count * 4);
          attribute.needsUpdate = true;
        }
      }
    }
    this.drawn = seen.length;
  }

  dispose(): void {
    for (const { materials, levels } of this.figures) {
      for (const { mesh } of levels) mesh.geometry.dispose();
      for (const material of materials) material.dispose();
    }
    this.pictures.colour.dispose();
    this.pictures.detail.dispose();
  }
}

function createLevels(shape: FigureShape, near: Material, far: Material, shadow: MeshDepthMaterial): Level[] {
  const shared = {
    position: new BufferAttribute(shape.positions, 3),
    normal: new BufferAttribute(shape.normals, 4, true),
    aDetail: new BufferAttribute(shape.details, 4, true),
    aJoints: new BufferAttribute(shape.joints, 4),
    aShares: new BufferAttribute(shape.shares, 4, true),
  };
  const index = new BufferAttribute(shape.triangles, 1);
  return shape.levels.map(({ start, count }, level) => {
    const geometry = new InstancedBufferGeometry();
    geometry.setIndex(index);
    for (const [name, attribute] of Object.entries(shared)) geometry.setAttribute(name, attribute);
    const perTitan = (name: string): InstancedBufferAttribute => {
      const attribute = new InstancedBufferAttribute(new Float32Array(MOST_TITANS * 4), 4);
      attribute.setUsage(DynamicDrawUsage);
      geometry.setAttribute(name, attribute);
      return attribute;
    };
    const drawing = { place: perTitan('aPlace'), clips: perTitan('aClips'), look: perTitan('aLook'), style: perTitan('aStyle') };
    geometry.setDrawRange(start, count);
    geometry.instanceCount = 0;
    const mesh = new Mesh(geometry, level < SMOOTH_LEVELS ? near : far);
    mesh.name = `Titan ${shape.name} ${level}`;
    mesh.frustumCulled = false;
    mesh.visible = false;
    mesh.receiveShadow = true;
    mesh.castShadow = true;
    mesh.customDepthMaterial = shadow;
    const outline = shape.levels[SHADOW_LEVELS[level]];
    mesh.onBeforeShadow = () => geometry.setDrawRange(outline.start, outline.count);
    mesh.onAfterShadow = () => geometry.setDrawRange(start, count);
    return { mesh, ...drawing, count: 0 };
  });
}

function write(level: Level, titan: Titan): void {
  const i = level.count * 4;
  level.count += 1;
  const row = (clip: number, time: number): number => clip * ROWS_PER_CLIP + Math.min(0.9999, Math.max(0, time)) * CLIP_FRAMES;
  const { skin, hair, eyes, marks } = titan.looks;
  level.place.array.set([titan.x, titan.y, titan.z, titan.yaw], i);
  level.clips.array.set([row(titan.now, titan.nowTime), row(titan.before, titan.beforeTime), smoothstep(titan.change), titan.size], i);
  level.look.array.set([titan.headYaw, titan.headPitch, titan.slopeX, titan.slopeZ], i);
  // Skin tone, hair colour, and the eye colour with the place of the marks after the point.
  level.style.array.set([skin, hair, eyes + 0.99 * marks, titan.shown], i);
}

/**
 * Close by, the skin has blotches, spots and veins; on good graphics (glossy) also fine
 * bumps. Far away, its tone, redness and lips are enough.
 */
function createSkinMaterial(
  world: WorldUniforms,
  crowd: CrowdUniforms,
  own: Record<string, IUniform>,
  close: boolean,
  glossy: boolean,
  coverage: boolean,
): MeshStandardMaterial | MeshLambertMaterial {
  const material = glossy
    ? new MeshStandardMaterial({ roughness: 0.5, metalness: 0, side: DoubleSide })
    : new MeshLambertMaterial({ side: DoubleSide });
  material.name = close ? 'Titan' : 'Distant Titan';
  // With edge smoothing (multisampling), hair covers part of a pixel instead of a pattern of whole pixels.
  material.alphaToCoverage = coverage;
  material.defines = {
    ...poseDefines(close),
    ...(close ? { TITAN_MARKS: '' } : {}),
    ...(close && glossy ? { TITAN_BUMPS: '' } : {}),
    ...(coverage ? { TITAN_COVERAGE: '' } : {}),
  };
  material.onBeforeCompile = (shader) => {
    applyWorldShading(shader, world, { fragmentFunctions: COLOUR_FRAGMENT, airFromVertex: true });
    Object.assign(shader.uniforms, crowd, own);
    let vertex = shader.vertexShader;
    vertex = replaceOnce(vertex, '#include <common>', `#include <common>\n${POSE_FUNCTIONS}\n${COLOUR_VERTEX}`);
    vertex = replaceOnce(
      vertex,
      '#include <beginnormal_vertex>',
      /* glsl */ `vec3 crowdPoint;
	vec3 objectNormal;
	crowdPose( crowdPoint, objectNormal );
	{
		// The tone lies between two neighbouring tones.
		float tone = clamp( aStyle.x, 0.0, ${TITAN_SKIN_TONES.length - 1}.0 );
		int lower = int( min( floor( tone ), ${TITAN_SKIN_TONES.length - 2}.0 ) );
		vSkin = mix( uSkinTones[ lower ], uSkinTones[ lower + 1 ], tone - float( lower ) );
	}
	vHair = uHairColours[ int( aStyle.y + 0.5 ) ];
	vStuff = aDetail.z * 65535.0;
	// Eyes point at the first eye colour in the picture; this Titan's lies further along.
	vPicture = aDetail.xy + vec2( abs( vStuff - 4.0 ) < 0.5 ? floor( aStyle.z ) * uEyeStep : 0.0, 0.0 );
	vRest = position + fract( aStyle.z ) * vec3( 37.0, 11.0, 23.0 );
	vSize = aClips.w;`,
    );
    vertex = replaceOnce(vertex, '#include <begin_vertex>', 'vec3 transformed = crowdPoint;');
    shader.vertexShader = vertex;

    let fragment = shader.fragmentShader;
    fragment = replaceOnce(fragment, '#include <map_fragment>', `${FADE}\n${SURFACE}\n${SKIN_COLOUR}`);
    if (glossy) {
      // Skin is a little oily; lips more so, and the eyes are wet.
      fragment = replaceOnce(
        fragment,
        '#include <roughnessmap_fragment>',
        'float roughnessFactor = eye ? 0.06 : hairy ? 0.6 : 0.52 - 0.14 * lips;',
      );
    }
    fragment = replaceOnce(
      fragment,
      '#include <normal_fragment_begin>',
      /* glsl */ `
	vec3 normal = normalize( vNormal ) * ( gl_FrontFacing ? 1.0 : -1.0 );
	${SKIN_BUMPS}
	vec3 nonPerturbedNormal = normal;`,
    );
    fragment = replaceOnce(
      fragment,
      '#include <aomap_fragment>',
      'reflectedLight.indirectDiffuse += diffuseColor.rgb * ( lampLight( vWorldPoint, 1.0 ) + streetBounce( 0.5 ) );',
    );
    shader.fragmentShader = fragment;
  };
  material.customProgramCacheKey = () => `titan-${close ? 'near' : 'far'}-${glossy ? 'glossy' : 'matt'}-${coverage ? 'cover' : 'dither'}`;
  return material;
}

/**
 * Hair and eyebrows cast the shadow of their strands, not of the cards they are painted on.
 * Eyes cast none: the simpler shapes that cast shadows let them stand out of the face.
 */
function createShadowMaterial(crowd: CrowdUniforms, own: Record<string, IUniform>): MeshDepthMaterial {
  const material = new MeshDepthMaterial({ depthPacking: RGBADepthPacking, side: DoubleSide });
  material.name = 'Titan shadow';
  material.defines = poseDefines(false);
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, crowd, own);
    shader.vertexShader = replaceOnce(
      shader.vertexShader,
      '#include <common>',
      `#include <common>\n${POSE_FUNCTIONS}\nvarying vec2 vPicture;\nvarying float vStuff;`,
    );
    shader.vertexShader = replaceOnce(
      shader.vertexShader,
      '#include <begin_vertex>',
      /* glsl */ `vec3 transformed;
	vec3 crowdFacing;
	crowdPose( transformed, crowdFacing );
	vPicture = aDetail.xy;
	vStuff = aDetail.z * 65535.0;`,
    );
    shader.fragmentShader = replaceOnce(
      shader.fragmentShader,
      '#include <common>',
      '#include <common>\nuniform sampler2D uDetail;\nvarying float vShown;\nvarying vec2 vPicture;\nvarying float vStuff;',
    );
    shader.fragmentShader = replaceOnce(
      shader.fragmentShader,
      '#include <clipping_planes_fragment>',
      /* glsl */ `#include <clipping_planes_fragment>${FADE}
	float stuff = floor( vStuff + 0.5 );
	if ( abs( stuff - 4.0 ) < 0.5 ) discard;
	if ( ( abs( stuff - 3.0 ) < 0.5 || abs( stuff - 5.0 ) < 0.5 ) && texture2D( uDetail, vPicture ).b < 0.5 ) discard;`,
    );
  };
  material.customProgramCacheKey = () => 'titan-shadow';
  return material;
}
