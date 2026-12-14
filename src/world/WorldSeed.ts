/**
 * Turns the seed text into repeatable "random" numbers.
 *
 * Each system asks for its own named stream, so adding a new system later (say,
 * rivers) never shifts the numbers another system gets and so never changes
 * worlds that already exist.
 */

/** FNV-1a text hash with a final scramble. Returns an unsigned 32-bit integer. */
export function hashText(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  hash = Math.imul(hash ^ (hash >>> 16), 0x85ebca6b);
  hash = Math.imul(hash ^ (hash >>> 13), 0xc2b2ae35);
  return (hash ^ (hash >>> 16)) >>> 0;
}

/** A small, fast, repeatable random number generator (mulberry32). */
export class SeededRandom {
  private state: number;

  constructor(seed: number) {
    this.state = seed >>> 0;
  }

  /** A number from 0 (included) to 1 (excluded). */
  next(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = this.state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  range(min: number, max: number): number {
    return min + (max - min) * this.next();
  }

  /** A whole number from 0 up to, but not including, `limit`. */
  integer(limit: number): number {
    return Math.floor(this.next() * limit);
  }
}

export class WorldSeed {
  constructor(readonly text: string) {}

  stream(name: string): SeededRandom {
    return new SeededRandom(hashText(`${this.text}/${name}`));
  }
}
