import { describe, expect, it } from 'vitest';
import {
  Atmosphere,
  CLOUD_ALTITUDE_KM,
  lightOfMoment,
  moonShare,
} from '../../src/rendering/Atmosphere';
import { adaptedExposure } from '../../src/rendering/Lighting';
import { LATITUDE, skyTurn, sunDirection, type Direction } from '../../src/simulation/Celestial';

/** The same sum as onStarSphere in Sky.ts: a direction in the world on the turning sphere of the stars. */
function onStarSphere(direction: Direction, turn: number): [number, number, number] {
  const north = -direction.z;
  const still = [
    Math.cos(LATITUDE) * direction.y - Math.sin(LATITUDE) * north,
    -direction.x,
    Math.sin(LATITUDE) * direction.y + Math.cos(LATITUDE) * north,
  ];
  const c = Math.cos(turn);
  const s = Math.sin(turn);
  return [c * still[0] + s * still[1], s * still[0] - c * still[1], still[2]];
}

/** Elevation of the sun in degrees: the hour of the evening when it stands there. */
function eveningHour(degrees: number, day: number): number {
  const target = Math.sin((degrees * Math.PI) / 180);
  for (let hour = 12; hour < 24; hour += 0.001) {
    if (sunDirection(hour, day).y < target) return hour;
  }
  throw new Error(`The sun never sinks to ${degrees} degrees on day ${day}`);
}

describe('the starry sky', () => {
  it('turns with the sun, so the sun keeps its place among the stars all day', () => {
    const day = 52;
    const at = (hour: number): [number, number, number] =>
      onStarSphere(sunDirection(hour, day), skyTurn(hour, day));
    const morning = at(7);
    for (const hour of [10, 12.5, 16, 19]) {
      const later = at(hour);
      for (let i = 0; i < 3; i += 1) expect(later[i]).toBeCloseTo(morning[i], 9);
    }
    // At the spring equinox the sun stands where the equator meets the zero line of the stars.
    const equinox = onStarSphere(sunDirection(12, 0), skyTurn(12, 0));
    expect(equinox[0]).toBeCloseTo(1, 6);
    expect(Math.hypot(equinox[1], equinox[2])).toBeLessThan(1e-6);
  });

  it('brings the stars round about four minutes earlier every night', () => {
    for (const day of [0, 52, 90, 200]) {
      const gain = skyTurn(22, day + 1) - skyTurn(22, day);
      const degrees = (gain * 180) / Math.PI;
      expect(degrees).toBeGreaterThan(0.85);
      expect(degrees).toBeLessThan(1.15);
    }
  });
});

describe('twilight', () => {
  const atmosphere = new Atmosphere();

  it('lets the clouds keep the sunlight, red, after it has left the ground', () => {
    const justSet = -0.02;
    expect(atmosphere.sunlightAtGround(justSet)).toEqual([0, 0, 0]);
    const onClouds = atmosphere.sunlightAt(CLOUD_ALTITUDE_KM, justSet);
    expect(onClouds[0]).toBeGreaterThan(0.01);
    expect(onClouds[2] / onClouds[0]).toBeLessThan(0.2);
    // Higher up the light is also stronger by day.
    expect(atmosphere.sunlightAt(CLOUD_ALTITUDE_KM, 0.5)[2]).toBeGreaterThan(atmosphere.sunlightAtGround(0.5)[2]);
  });

  it('lets the brightened moon in only as dusk fades', () => {
    expect(moonShare(0.3)).toBe(0);
    expect(moonShare(0)).toBe(0);
    expect(moonShare(-0.2)).toBe(1);
    let previous = 0;
    for (let sine = 0; sine >= -0.2; sine -= 0.01) {
      expect(moonShare(sine)).toBeGreaterThanOrEqual(previous);
      previous = moonShare(sine);
    }
  });

  it('fades the land slowly from sunset into night, and never brightens it again', () => {
    const day = 52;
    const highMoon: Direction = { x: 0, y: 0.5, z: Math.sqrt(0.75) };
    for (const moonLit of [0, 1]) {
      const looks: number[] = [];
      for (const degrees of [0, -1, -2, -3, -4, -6, -8, -10, -13, -18, -24]) {
        const sun = sunDirection(eveningHour(degrees, day), day);
        const { illuminance } = lightOfMoment(atmosphere, sun, highMoon, moonLit);
        // How bright the land appears: its light times the exposure the eyes choose for it.
        looks.push(illuminance * adaptedExposure(Math.log(illuminance)));
      }
      for (let i = 1; i < looks.length; i += 1) expect(looks[i]).toBeLessThanOrEqual(looks[i - 1] * 1.05);
      // From 3 to 6 degrees below the horizon the land dims, but stays visible.
      expect(looks[3] / looks[5]).toBeLessThan(5);
      // The night stays well darker than sunset, with or without the moon, yet not black.
      expect(looks[looks.length - 1]).toBeLessThan(looks[0] * 0.3);
      expect(looks[looks.length - 1]).toBeGreaterThan(looks[0] * 0.03);
    }
  });
});
