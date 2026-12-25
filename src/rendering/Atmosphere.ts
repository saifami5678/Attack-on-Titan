import type { Direction } from '../simulation/Celestial';

/**
 * A physical model of sunlight passing through air.
 *
 * Nothing here is a hand-picked sky colour. Air molecules scatter blue light more
 * than red, haze scatters all colours forwards, and ozone absorbs a little green.
 * From those measured properties the blue noon sky, white horizon, red sunset and
 * the colour of the sunlight itself all follow.
 *
 * It runs in a background worker and produces a small table that the graphics
 * chip only has to look up, which keeps a realistic sky affordable on modest PCs.
 */

// Distances are in kilometres, scattering strengths per kilometre (red, green, blue).
const GROUND_RADIUS = 6360;
const TOP_RADIUS = 6460;
const RAYLEIGH = [5.802e-3, 13.558e-3, 33.1e-3];
const RAYLEIGH_HEIGHT = 8;
const MIE_SCATTER = 3.996e-3;
const MIE_EXTINCTION = 4.44e-3;
const MIE_HEIGHT = 1.2;
const OZONE = [0.65e-3, 1.881e-3, 0.085e-3];
const GROUND_ALBEDO = 0.25;
/** Strength of haze's forward glare; must match the sky shader. */
export const MIE_ANISOTROPY = 0.8;

/** Height above sea level from which the sky is computed. */
const VIEWER_ALTITUDE = 0.4;

/** Brightness of sunlight above the atmosphere, in the renderer's own units. */
export const SUN_ILLUMINANCE = 10;
/**
 * Real moonlight is 400,000 times weaker than sunlight; this is about 300 times brighter
 * than that, so that nights stay playable. Eyes that keep adapting in the dark
 * (Lighting.exposure) do the rest. Any brighter, and the moon would outshine dusk.
 */
export const MOON_ILLUMINANCE = 0.008;
const MOON_TINT = [0.78, 0.89, 1.12];
/** Faint glow of the moonless night sky. */
const AIRGLOW = [0.00016, 0.00021, 0.00034];
/** Part of the sunlight that clouds send back, and part of the sky they fill as seen from below. */
const CLOUD_WHITENESS = 0.55;
const CLOUD_SHARE = 0.26;
/** Height of the middle of the clouds above sea level, in kilometres; see Clouds.ts. */
export const CLOUD_ALTITUDE_KM = 3;

export const SKY_TABLE_WIDTH = 48;
export const SKY_TABLE_HEIGHT = 64;

const TRANSMITTANCE_ANGLES = 128;
const TRANSMITTANCE_HEIGHTS = 32;
const MULTI_SIZE = 16;

type Rgb = [number, number, number];

function rayleighPhase(cosine: number): number {
  return (3 / (16 * Math.PI)) * (1 + cosine * cosine);
}

export function miePhase(cosine: number, g = MIE_ANISOTROPY): number {
  const g2 = g * g;
  const base = 1 + g2 - 2 * g * cosine;
  return (
    ((3 / (8 * Math.PI)) * (1 - g2) * (1 + cosine * cosine)) / ((2 + g2) * base * Math.sqrt(base))
  );
}

/** Distance from a point to the edge of a sphere, along a direction, from inside it. */
function distanceToSphere(radius: number, sine: number, sphereRadius: number): number {
  const discriminant = radius * radius * (sine * sine - 1) + sphereRadius * sphereRadius;
  return -radius * sine + Math.sqrt(Math.max(0, discriminant));
}

function hitsGround(radius: number, sine: number): boolean {
  return (
    sine < 0 && radius * radius * (sine * sine - 1) + GROUND_RADIUS * GROUND_RADIUS >= 0
  );
}

/** How much the sun's disc clears the horizon, 0 to 1, seen from a given height. */
function sunDiscVisibility(radius: number, sunSine: number): number {
  const ratio = GROUND_RADIUS / radius;
  const horizonSine = -Math.sqrt(Math.max(0, 1 - ratio * ratio));
  const t = Math.min(1, Math.max(0, (sunSine - horizonSine + 0.005) / 0.01));
  return t * t * (3 - 2 * t);
}

/**
 * How much of the moon's light is shown, 0 to 1, for a sun at a given height (sine). The
 * moon is brightened (MOON_ILLUMINANCE), so it is let in only as dusk fades: by the time
 * the sun is 8 degrees down. Real moonlight would be outshone by dusk until then anyway.
 */
export function moonShare(sunSine: number): number {
  const t = Math.min(1, Math.max(0, -sunSine / 0.14));
  return t * t * (3 - 2 * t);
}

export interface SkyTable {
  /**
   * RGBA floats. The first SKY_TABLE_HEIGHT rows hold light scattered by air, the
   * rest hold haze light before its directional glare is applied. Across: angle away
   * from the sun (0-180 degrees). Down: height above the horizon (0-90, finer low down).
   */
  data: Float32Array;
}

export class Atmosphere {
  private readonly transmittance = new Float32Array(
    TRANSMITTANCE_ANGLES * TRANSMITTANCE_HEIGHTS * 3,
  );
  private readonly multiple = new Float32Array(MULTI_SIZE * MULTI_SIZE * 3);

  constructor() {
    this.buildTransmittance();
    this.buildMultipleScattering();
  }

  /** Fraction of light that survives the trip from space to a point, per colour. */
  private buildTransmittance(): void {
    const steps = 40;
    for (let row = 0; row < TRANSMITTANCE_HEIGHTS; row += 1) {
      const fraction = row / (TRANSMITTANCE_HEIGHTS - 1);
      const radius = GROUND_RADIUS + fraction * fraction * (TOP_RADIUS - GROUND_RADIUS);
      for (let column = 0; column < TRANSMITTANCE_ANGLES; column += 1) {
        const s = (column / (TRANSMITTANCE_ANGLES - 1)) * 2 - 1;
        const sine = Math.sign(s) * s * s;
        const length = distanceToSphere(radius, sine, TOP_RADIUS);
        let rayleigh = 0;
        let mie = 0;
        let ozone = 0;
        let previous = 0;
        for (let i = 1; i <= steps; i += 1) {
          const t = length * (i / steps) * (i / steps);
          const middle = (t + previous) / 2;
          const segment = t - previous;
          previous = t;
          const r = Math.sqrt(radius * radius + middle * middle + 2 * radius * middle * sine);
          const height = Math.max(0, r - GROUND_RADIUS);
          rayleigh += Math.exp(-height / RAYLEIGH_HEIGHT) * segment;
          mie += Math.exp(-height / MIE_HEIGHT) * segment;
          ozone += Math.max(0, 1 - Math.abs(height - 25) / 15) * segment;
        }
        const index = (row * TRANSMITTANCE_ANGLES + column) * 3;
        for (let c = 0; c < 3; c += 1) {
          this.transmittance[index + c] = Math.exp(
            -(RAYLEIGH[c] * rayleigh + MIE_EXTINCTION * mie + OZONE[c] * ozone),
          );
        }
      }
    }
  }

  private lookupTransmittance(radius: number, sine: number, out: Rgb): void {
    const s = Math.sign(sine) * Math.sqrt(Math.min(1, Math.abs(sine)));
    const x = ((s + 1) / 2) * (TRANSMITTANCE_ANGLES - 1);
    const y =
      Math.sqrt(
        Math.min(1, Math.max(0, (radius - GROUND_RADIUS) / (TOP_RADIUS - GROUND_RADIUS))),
      ) *
      (TRANSMITTANCE_HEIGHTS - 1);
    const x0 = Math.min(TRANSMITTANCE_ANGLES - 2, Math.floor(x));
    const y0 = Math.min(TRANSMITTANCE_HEIGHTS - 2, Math.floor(y));
    const fx = x - x0;
    const fy = y - y0;
    const i = (y0 * TRANSMITTANCE_ANGLES + x0) * 3;
    const below = i + TRANSMITTANCE_ANGLES * 3;
    const table = this.transmittance;
    for (let c = 0; c < 3; c += 1) {
      out[c] =
        (table[i + c] * (1 - fx) + table[i + 3 + c] * fx) * (1 - fy) +
        (table[below + c] * (1 - fx) + table[below + 3 + c] * fx) * fy;
    }
  }

  private lookupMultiple(radius: number, sunSine: number, out: Rgb): void {
    const x = Math.min(1, Math.max(0, sunSine * 0.5 + 0.5)) * (MULTI_SIZE - 1);
    const y =
      Math.min(1, Math.max(0, (radius - GROUND_RADIUS) / (TOP_RADIUS - GROUND_RADIUS))) *
      (MULTI_SIZE - 1);
    const x0 = Math.min(MULTI_SIZE - 2, Math.floor(x));
    const y0 = Math.min(MULTI_SIZE - 2, Math.floor(y));
    const fx = x - x0;
    const fy = y - y0;
    const i = (y0 * MULTI_SIZE + x0) * 3;
    const below = i + MULTI_SIZE * 3;
    const table = this.multiple;
    for (let c = 0; c < 3; c += 1) {
      out[c] =
        (table[i + c] * (1 - fx) + table[i + 3 + c] * fx) * (1 - fy) +
        (table[below + c] * (1 - fx) + table[below + 3 + c] * fx) * fy;
    }
  }

  /**
   * Light that bounces more than once before reaching the eye (Hillaire's 2020
   * approximation). Without it, twilight and the sky opposite the sun are too dark.
   */
  private buildMultipleScattering(): void {
    const rings = 6;
    const spokes = 8;
    const steps = 16;
    const uniformPhase = 1 / (4 * Math.PI);
    const sunlight: Rgb = [0, 0, 0];
    for (let row = 0; row < MULTI_SIZE; row += 1) {
      const radius =
        GROUND_RADIUS +
        0.01 +
        (row / (MULTI_SIZE - 1)) * (TOP_RADIUS - GROUND_RADIUS - 0.02);
      for (let column = 0; column < MULTI_SIZE; column += 1) {
        const sunSine = (column / (MULTI_SIZE - 1)) * 2 - 1;
        const sunCosine = Math.sqrt(1 - sunSine * sunSine);
        const second: Rgb = [0, 0, 0];
        const transfer: Rgb = [0, 0, 0];
        for (let ring = 0; ring < rings; ring += 1) {
          const sine = ((ring + 0.5) / rings) * 2 - 1;
          const cosine = Math.sqrt(1 - sine * sine);
          for (let spoke = 0; spoke < spokes; spoke += 1) {
            const viewSun =
              cosine * sunCosine * Math.cos(((spoke + 0.5) / spokes) * 2 * Math.PI) +
              sine * sunSine;
            const grounded = hitsGround(radius, sine);
            const length = grounded
              ? -radius * sine -
                Math.sqrt(
                  Math.max(0, radius * radius * (sine * sine - 1) + GROUND_RADIUS ** 2),
                )
              : distanceToSphere(radius, sine, TOP_RADIUS);
            const segment = length / steps;
            const through: Rgb = [1, 1, 1];
            for (let i = 0; i < steps; i += 1) {
              const t = (i + 0.5) * segment;
              const r = Math.sqrt(radius * radius + t * t + 2 * radius * t * sine);
              const height = Math.max(0, r - GROUND_RADIUS);
              const localSun = (radius * sunSine + t * viewSun) / r;
              const airRayleigh = Math.exp(-height / RAYLEIGH_HEIGHT);
              const airMie = Math.exp(-height / MIE_HEIGHT);
              const airOzone = Math.max(0, 1 - Math.abs(height - 25) / 15);
              this.lookupTransmittance(r, localSun, sunlight);
              const visible = sunDiscVisibility(r, localSun);
              for (let c = 0; c < 3; c += 1) {
                const scatter = RAYLEIGH[c] * airRayleigh + MIE_SCATTER * airMie;
                const extinction =
                  RAYLEIGH[c] * airRayleigh + MIE_EXTINCTION * airMie + OZONE[c] * airOzone;
                const passed = Math.exp(-extinction * segment);
                const gathered = extinction > 1e-9 ? (1 - passed) / extinction : segment;
                second[c] +=
                  through[c] * scatter * gathered * sunlight[c] * visible * uniformPhase;
                transfer[c] += through[c] * scatter * gathered;
                through[c] *= passed;
              }
            }
            if (grounded) {
              const localSun = (radius * sunSine + length * viewSun) / GROUND_RADIUS;
              this.lookupTransmittance(GROUND_RADIUS, localSun, sunlight);
              for (let c = 0; c < 3; c += 1) {
                second[c] +=
                  (through[c] * sunlight[c] * Math.max(0, localSun) * GROUND_ALBEDO) / Math.PI;
              }
            }
          }
        }
        const samples = rings * spokes;
        const index = (row * MULTI_SIZE + column) * 3;
        for (let c = 0; c < 3; c += 1) {
          // The bounces repeat endlessly, each weaker: a geometric series.
          this.multiple[index + c] = second[c] / samples / (1 - transfer[c] / samples);
        }
      }
    }
  }

  /** Colour and strength of direct sunlight at ground level, for a sun of brightness 1. */
  sunlightAtGround(sunSine: number): Rgb {
    return this.sunlightAt(VIEWER_ALTITUDE, sunSine);
  }

  /**
   * Direct sunlight at a height above sea level, in kilometres. High up, the sun sets later
   * and its light is redder for longer: clouds glow after sunset.
   */
  sunlightAt(altitude: number, sunSine: number): Rgb {
    const out: Rgb = [0, 0, 0];
    const radius = GROUND_RADIUS + altitude;
    this.lookupTransmittance(radius, sunSine, out);
    const visible = sunDiscVisibility(radius, sunSine);
    return [out[0] * visible, out[1] * visible, out[2] * visible];
  }

  /**
   * Sky light arriving from one direction, for a sun of brightness 1.
   * @param out six numbers: air-scattered RGB, then haze RGB without its glare shape
   */
  private marchSky(viewSine: number, viewSun: number, sunSine: number, out: Float64Array): void {
    const steps = 20;
    const origin = GROUND_RADIUS + VIEWER_ALTITUDE;
    const length = distanceToSphere(origin, viewSine, TOP_RADIUS);
    const phase = rayleighPhase(viewSun);
    const through: Rgb = [1, 1, 1];
    const sunlight: Rgb = [0, 0, 0];
    const bounced: Rgb = [0, 0, 0];
    out.fill(0);
    let previous = 0;
    for (let i = 1; i <= steps; i += 1) {
      const t = length * (i / steps) * (i / steps);
      const segment = t - previous;
      const middle = previous + segment * 0.4;
      previous = t;
      const r = Math.sqrt(origin * origin + middle * middle + 2 * origin * middle * viewSine);
      const height = Math.max(0, r - GROUND_RADIUS);
      const localSun = (origin * sunSine + middle * viewSun) / r;
      const airRayleigh = Math.exp(-height / RAYLEIGH_HEIGHT);
      const airMie = Math.exp(-height / MIE_HEIGHT);
      const airOzone = Math.max(0, 1 - Math.abs(height - 25) / 15);
      this.lookupTransmittance(r, localSun, sunlight);
      this.lookupMultiple(r, localSun, bounced);
      const visible = sunDiscVisibility(r, localSun);
      for (let c = 0; c < 3; c += 1) {
        const scatterRayleigh = RAYLEIGH[c] * airRayleigh;
        const scatterMie = MIE_SCATTER * airMie;
        const extinction = scatterRayleigh + MIE_EXTINCTION * airMie + OZONE[c] * airOzone;
        const passed = Math.exp(-extinction * segment);
        const gathered =
          through[c] * (extinction > 1e-9 ? (1 - passed) / extinction : segment);
        out[c] +=
          gathered *
          (scatterRayleigh * phase * sunlight[c] * visible +
            (scatterRayleigh + scatterMie) * bounced[c]);
        out[3 + c] += gathered * scatterMie * sunlight[c] * visible;
        through[c] *= passed;
      }
    }
  }

  /** Builds the lookup table the sky shader reads, for the current sun and moon. */
  buildSkyTable(sun: Direction, moon: Direction, moonLit: number): SkyTable {
    const width = SKY_TABLE_WIDTH;
    const rows = SKY_TABLE_HEIGHT;
    const data = new Float32Array(width * rows * 2 * 4);
    const light = new Float64Array(6);
    const sunCosine = Math.sqrt(Math.max(0, 1 - sun.y * sun.y));
    const moonCosine = Math.sqrt(Math.max(0, 1 - moon.y * moon.y));
    const sunMatters = sun.y > -0.32;
    const moonStrength = MOON_ILLUMINANCE * moonLit * moonShare(sun.y);

    for (let row = 0; row < rows; row += 1) {
      const v = row / (rows - 1);
      const elevation = v * v * (Math.PI / 2);
      const viewSine = Math.sin(elevation);
      const viewCosine = Math.cos(elevation);

      const night: Rgb = [...AIRGLOW] as Rgb;
      if (moonStrength > 0 && moon.y > -0.1) {
        // Moonlit sky is averaged around the compass; its glow is added in the shader.
        this.marchSky(viewSine, viewSine * moon.y + viewCosine * moonCosine * 0.1, moon.y, light);
        for (let c = 0; c < 3; c += 1) {
          night[c] += (light[c] + light[3 + c] * 0.08) * moonStrength * MOON_TINT[c];
        }
      }

      for (let column = 0; column < width; column += 1) {
        const index = (row * width + column) * 4;
        const haze = index + width * rows * 4;
        if (sunMatters) {
          const azimuth = (column / (width - 1)) * Math.PI;
          const viewSun = viewCosine * sunCosine * Math.cos(azimuth) + viewSine * sun.y;
          this.marchSky(viewSine, viewSun, sun.y, light);
        } else {
          light.fill(0);
        }
        for (let c = 0; c < 3; c += 1) {
          data[index + c] = light[c] * SUN_ILLUMINANCE + night[c];
          data[haze + c] = light[3 + c] * SUN_ILLUMINANCE;
        }
        data[index + 3] = 1;
        data[haze + 3] = 1;
      }
    }
    return { data };
  }
}

/** Reads the sky table the same way the shader does. */
export function readSkyTable(
  table: SkyTable,
  elevationSine: number,
  azimuthFromSun: number,
  viewSun: number,
  out: Rgb,
): void {
  const elevation = Math.asin(Math.min(1, Math.max(0, elevationSine)));
  const row = Math.round(Math.sqrt(elevation / (Math.PI / 2)) * (SKY_TABLE_HEIGHT - 1));
  const column = Math.round((azimuthFromSun / Math.PI) * (SKY_TABLE_WIDTH - 1));
  const index = (row * SKY_TABLE_WIDTH + column) * 4;
  const haze = index + SKY_TABLE_WIDTH * SKY_TABLE_HEIGHT * 4;
  const glare = miePhase(viewSun);
  for (let c = 0; c < 3; c += 1) {
    out[c] = table.data[index + c] + table.data[haze + c] * glare;
  }
}

/**
 * Condenses the whole sky, plus light reflected up from the ground, into nine
 * colours ("spherical harmonics") that describe soft light from every direction.
 * @returns 27 numbers: nine RGB coefficients in Three.js LightProbe order
 */
export function skyToAmbient(table: SkyTable, sun: Direction, directLight: Rgb): Float32Array {
  const coefficients = new Float32Array(27);
  const rings = 24;
  const spokes = 32;
  const colour: Rgb = [0, 0, 0];
  const skyOnGround: Rgb = [0, 0, 0];
  // Sunlit clouds are several times brighter than the blue between them. Without their
  // white light, every shadow would be far too dark and too blue.
  const clouds = directLight.map((light) => (light * CLOUD_WHITENESS * CLOUD_SHARE) / Math.PI);
  const horizontal = Math.hypot(sun.x, sun.z) || 1;
  const sunX = sun.x / horizontal;
  const sunZ = sun.z / horizontal;

  const accumulate = (x: number, y: number, z: number, rgb: Rgb, solidAngle: number): void => {
    const basis = [
      0.282095,
      0.488603 * y,
      0.488603 * z,
      0.488603 * x,
      1.092548 * x * y,
      1.092548 * y * z,
      0.315392 * (3 * z * z - 1),
      1.092548 * x * z,
      0.546274 * (x * x - y * y),
    ];
    for (let i = 0; i < 9; i += 1) {
      for (let c = 0; c < 3; c += 1) coefficients[i * 3 + c] += rgb[c] * basis[i] * solidAngle;
    }
  };

  // Equal steps in height give equal areas on a sphere, so every sample counts the same.
  const solidAngle = (2 * Math.PI) / (rings * spokes);
  for (let ring = 0; ring < rings; ring += 1) {
    const y = (ring + 0.5) / rings;
    const radius = Math.sqrt(1 - y * y);
    for (let spoke = 0; spoke < spokes; spoke += 1) {
      const azimuth = ((spoke + 0.5) / spokes) * 2 * Math.PI;
      const along = Math.cos(azimuth) * radius;
      const across = Math.sin(azimuth) * radius;
      const x = along * sunX - across * sunZ;
      const z = along * sunZ + across * sunX;
      const viewSun = x * sun.x + y * sun.y + z * sun.z;
      readSkyTable(table, y, azimuth > Math.PI ? 2 * Math.PI - azimuth : azimuth, viewSun, colour);
      for (let c = 0; c < 3; c += 1) colour[c] += clouds[c];
      accumulate(x, y, z, colour, solidAngle);
      for (let c = 0; c < 3; c += 1) skyOnGround[c] += colour[c] * y * solidAngle;
    }
  }

  const bounce: Rgb = [0, 0, 0];
  const groundColour = [0.16, 0.15, 0.1];
  for (let c = 0; c < 3; c += 1) {
    bounce[c] =
      ((skyOnGround[c] + directLight[c] * Math.max(0, sun.y)) * groundColour[c]) / Math.PI;
  }
  for (let ring = 0; ring < 8; ring += 1) {
    const y = -(ring + 0.5) / 8;
    const radius = Math.sqrt(1 - y * y);
    for (let spoke = 0; spoke < 8; spoke += 1) {
      const azimuth = ((spoke + 0.5) / 8) * 2 * Math.PI;
      accumulate(
        Math.cos(azimuth) * radius,
        y,
        Math.sin(azimuth) * radius,
        bounce,
        (2 * Math.PI) / 64,
      );
    }
  }
  return coefficients;
}

/** Total brightness falling on flat open ground, used to set the camera exposure. */
export function groundIlluminance(ambient: Float32Array, direct: Rgb, lightSine: number): number {
  const luminance = (r: number, g: number, b: number): number =>
    r * 0.2126 + g * 0.7152 + b * 0.0722;
  let sky = 0;
  const weights = [0.886227, 2 * 0.511664];
  for (let i = 0; i < 2; i += 1) {
    sky += weights[i] * luminance(ambient[i * 3], ambient[i * 3 + 1], ambient[i * 3 + 2]);
  }
  // Remaining terms for a surface facing straight up (x = 0, y = 1, z = 0).
  sky -= 0.247708 * luminance(ambient[18], ambient[19], ambient[20]);
  sky -= 0.429043 * luminance(ambient[24], ambient[25], ambient[26]);
  return Math.max(0, sky) + luminance(...direct) * Math.max(0, lightSine);
}

/** Everything about the light of one moment that does not depend on the land. */
export interface MomentLight {
  table: SkyTable;
  /** Colour and strength of the main light: the sun, or once it is well down, the moon. */
  directLight: Rgb;
  directIsMoon: boolean;
  /** Soft light from all directions; see skyToAmbient. */
  ambient: Float32Array;
  /** Light falling on open level ground, for the camera exposure. */
  illuminance: number;
  /** Sunlight and moonlight where the clouds are (CLOUD_ALTITUDE_KM). */
  cloudSunlight: Rgb;
  cloudMoonlight: Rgb;
}

/** The sky, the sun or moon, soft light and the light on the clouds, for one position of sun and moon. */
export function lightOfMoment(
  atmosphere: Atmosphere,
  sun: Direction,
  moon: Direction,
  moonLit: number,
): MomentLight {
  const table = atmosphere.buildSkyTable(sun, moon, moonLit);
  // Moonlight takes over gradually as dusk fades.
  const moonStrength = MOON_ILLUMINANCE * moonLit * moonShare(sun.y);
  const asSun = (rgb: Rgb): Rgb => [rgb[0] * SUN_ILLUMINANCE, rgb[1] * SUN_ILLUMINANCE, rgb[2] * SUN_ILLUMINANCE];
  const asMoon = (rgb: Rgb): Rgb => [
    rgb[0] * moonStrength * MOON_TINT[0],
    rgb[1] * moonStrength * MOON_TINT[1],
    rgb[2] * moonStrength * MOON_TINT[2],
  ];
  const directIsMoon = sun.y < -0.022;
  const directLight = directIsMoon
    ? asMoon(atmosphere.sunlightAtGround(moon.y))
    : asSun(atmosphere.sunlightAtGround(sun.y));
  const ambient = skyToAmbient(table, sun, directLight);
  return {
    table,
    directLight,
    directIsMoon,
    ambient,
    illuminance: groundIlluminance(ambient, directLight, (directIsMoon ? moon : sun).y),
    cloudSunlight: asSun(atmosphere.sunlightAt(CLOUD_ALTITUDE_KM, sun.y)),
    cloudMoonlight: asMoon(atmosphere.sunlightAt(CLOUD_ALTITUDE_KM, moon.y)),
  };
}

export { MOON_TINT };
