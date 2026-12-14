import { DAYS_PER_YEAR } from './SimulationClock';

/**
 * Where the sun and moon are in the sky. World axes: +X east, +Y up, -Z north.
 */
export interface Direction {
  x: number;
  y: number;
  z: number;
}

const DEGREES = Math.PI / 180;
/** The tilt of the planet, which is what causes seasons. */
const AXIAL_TILT = 23.44 * DEGREES;
const LATITUDE = 44 * DEGREES;
const LUNAR_MONTH_DAYS = 29.53;
/** Days since new moon at the start of the simulation; 12 gives a nearly full first night. */
const INITIAL_MOON_AGE = 12;

function skyDirection(hourAngle: number, declination: number): Direction {
  const sinLat = Math.sin(LATITUDE);
  const cosLat = Math.cos(LATITUDE);
  const sinDec = Math.sin(declination);
  const cosDec = Math.cos(declination);
  const east = -cosDec * Math.sin(hourAngle);
  const north = cosLat * sinDec - sinLat * cosDec * Math.cos(hourAngle);
  const up = sinLat * sinDec + cosLat * cosDec * Math.cos(hourAngle);
  return { x: east, y: up, z: -north };
}

/** @param dayOfYear 0 = spring equinox, 90 = midsummer, 180 = autumn, 270 = midwinter */
export function sunDirection(hourOfDay: number, dayOfYear: number): Direction {
  const season = (dayOfYear / DAYS_PER_YEAR) * 2 * Math.PI;
  const declination = Math.asin(Math.sin(AXIAL_TILT) * Math.sin(season));
  return skyDirection((hourOfDay - 12) * 15 * DEGREES, declination);
}

/** How far the moon trails the sun across the sky, in radians. 0 = new moon, PI = full moon. */
export function moonPhaseAngle(elapsedDays: number): number {
  const age = (INITIAL_MOON_AGE + elapsedDays) % LUNAR_MONTH_DAYS;
  return (age / LUNAR_MONTH_DAYS) * 2 * Math.PI;
}

export function moonDirection(
  hourOfDay: number,
  dayOfYear: number,
  elapsedDays: number,
): Direction {
  const phase = moonPhaseAngle(elapsedDays);
  const season = (dayOfYear / DAYS_PER_YEAR) * 2 * Math.PI;
  const declination = Math.asin(Math.sin(AXIAL_TILT) * Math.sin(season + phase));
  return skyDirection((hourOfDay - 12) * 15 * DEGREES - phase, declination);
}

/** Fraction of the moon's face that is lit, 0 to 1. */
export function moonIllumination(elapsedDays: number): number {
  return (1 - Math.cos(moonPhaseAngle(elapsedDays))) / 2;
}
