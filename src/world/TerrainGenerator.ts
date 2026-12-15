import { GradientNoise, mix, smoothstep, terrace } from './Noise';
import { REGION_SIZE } from './WorldCoordinates';
import { WorldSeed, type SeededRandom } from './WorldSeed';

/** Height samples along each side of a region. One more than the number of squares between them. */
export const HEIGHTMAP_SIZE = 1025;
/** Metres between neighbouring height samples. */
export const SAMPLE_SPACING = REGION_SIZE / (HEIGHTMAP_SIZE - 1);

const EROSION_BORDER = 260;

export interface TerrainFields {
  /** Metres, row by row from north (-Z) to south, each row west to east. */
  heights: Float32Array;
  /** How much water ran over each point, 0 to 1. Marks gullies and stream beds. */
  flow: Float32Array;
}

export type ProgressCallback = (fraction: number, stage: string) => void;

/** What makes the land of one seed unlike that of another. */
interface LandCharacter {
  /** Distance from the middle at which the valley floor starts to rise... */
  valleyEdge: number;
  /** ...and at which the mountains reach their full height. */
  mountainFoot: number;
  /** The valley is an oval: how much longer than wide it is, and which way it runs. */
  stretch: number;
  turn: number;
  /** Metres by which the highest mountains in the region rise above the land around them. */
  peakHeight: number;
  /** Metres between neighbouring mountain ridges, roughly. */
  ridgeSize: number;
  hilliness: number;
  /** Metres of rock in each layer, and how strongly the hard layers stand out as cliffs, 0 to 1. */
  layerThickness: number;
  layering: number;
  /** Dip of the rock layers, metres per metre towards +x and +z. */
  dipX: number;
  dipZ: number;
}

function chooseCharacter(seed: WorldSeed): LandCharacter {
  const random = seed.stream('terrain/character');
  return {
    valleyEdge: random.range(460, 620),
    mountainFoot: random.range(2100, 2550),
    stretch: random.range(0.85, 1.18),
    turn: random.range(0, Math.PI),
    peakHeight: random.range(1100, 1500),
    ridgeSize: random.range(2400, 3300),
    hilliness: random.range(0.8, 1.3),
    layerThickness: random.range(26, 46),
    layering: random.range(0.3, 0.6),
    dipX: random.range(-0.03, 0.03),
    dipZ: random.range(-0.03, 0.03),
  };
}

/**
 * The shape of the land before water has worked on it. It can be evaluated at any
 * position on the continent, which is how distant mountains outside the detailed
 * region line up with it exactly.
 */
export class TerrainShape {
  private readonly warp: GradientNoise;
  private readonly broad: GradientNoise;
  private readonly hills: GradientNoise;
  private readonly ridges: GradientNoise;
  private readonly detail: GradientNoise;
  private readonly swells: GradientNoise;
  private readonly outcrops: GradientNoise;
  private readonly layers: GradientNoise;
  private readonly character: LandCharacter;
  /** The valley's long direction, worked out once. */
  private readonly valleyCos: number;
  private readonly valleySin: number;
  /** Metres of mountain for each unit of the mountain pattern. */
  private readonly mountainHeight: number;
  /** Reused for every point, so that measuring the land creates no garbage. */
  private readonly here = { bentX: 0, bentZ: 0, belt: 0, mountains: 0, peak: 0 };

  constructor(seed: WorldSeed) {
    this.warp = new GradientNoise(seed.stream('terrain/warp'));
    this.broad = new GradientNoise(seed.stream('terrain/broad'));
    this.hills = new GradientNoise(seed.stream('terrain/hills'));
    this.ridges = new GradientNoise(seed.stream('terrain/ridges'));
    this.detail = new GradientNoise(seed.stream('terrain/detail'));
    this.swells = new GradientNoise(seed.stream('terrain/swells'));
    this.outcrops = new GradientNoise(seed.stream('terrain/outcrops'));
    this.layers = new GradientNoise(seed.stream('terrain/layers'));
    this.character = chooseCharacter(seed);
    this.valleyCos = Math.cos(this.character.turn);
    this.valleySin = Math.sin(this.character.turn);
    // However the noise fell, every world has mountains high enough to hold snow on top.
    const half = REGION_SIZE / 2;
    let highest = 0;
    for (let z = -half; z <= half; z += 128) {
      for (let x = -half; x <= half; x += 128) highest = Math.max(highest, this.measure(x, z).peak);
    }
    this.mountainHeight = Math.min(2600, Math.max(1100, this.character.peakHeight / Math.max(0.1, highest)));
  }

  /** Works out the broad layout of the land at a point: the parts every height is built from. */
  private measure(x: number, z: number): TerrainShape['here'] {
    const c = this.character;
    const here = this.here;
    // Bending the coordinates first turns straight noise features into winding ones.
    const bentX = x + this.warp.fractal(x / 1900, z / 1900, 3) * 420;
    const bentZ = z + this.warp.fractal(x / 1900 + 40.5, z / 1900 - 12.2, 3) * 420;

    // A sheltered oval valley at the centre, ringed by higher ground.
    const along = (x * this.valleyCos + z * this.valleySin) / c.stretch;
    const across = (z * this.valleyCos - x * this.valleySin) * c.stretch;
    const distance = Math.sqrt(along * along + across * across);
    const ragged = distance + this.broad.fractal(x / 1500, z / 1500, 2) * 900;
    const belt = smoothstep(c.valleyEdge, c.mountainFoot, ragged);
    const region = smoothstep(-0.35, 0.4, this.broad.fractal(bentX / 5600 + 8.1, bentZ / 5600, 2));
    const mountains = belt * mix(0.3, 1, region);
    const crest = this.ridges.ridged(bentX / c.ridgeSize, bentZ / c.ridgeSize, 7, 0.41);

    here.bentX = bentX;
    here.bentZ = bentZ;
    here.belt = belt;
    here.mountains = mountains;
    here.peak = mountains * crest * mix(1, crest, 0.35);
    return here;
  }

  heightAt(x: number, z: number): number {
    const c = this.character;
    const { bentX, bentZ, belt, mountains, peak } = this.measure(x, z);

    const rolling = this.hills.fractal(bentX / 820, bentZ / 820, 5);
    const hillHeight = mix(22, 95, belt) * c.hilliness;

    // Rounded foothills where the valley floor begins to climb towards the mountains.
    const foothill = smoothstep(0.04, 0.3, belt) * (1 - smoothstep(0.45, 0.85, mountains));
    const foothills = this.swells.fractal(bentX / 380 + 3.3, bentZ / 380 - 7.1, 3) * 38 * foothill * c.hilliness;

    // The valley floor swells gently, and here and there a knoll of rock breaks through it.
    const floor = 1 - smoothstep(0, 0.25, belt);
    const swell = (this.swells.fractal(x / 320, z / 320, 2) * 5.5 + this.swells.sample(x / 110 + 9.7, z / 110) * 1.6) * floor;
    const knob = Math.max(0, this.outcrops.fractal(x / 150, z / 150, 2) - 0.5) * 2;
    const knoll = knob * Math.sqrt(knob) * 16 * floor;

    const mountainHeight = this.layered(peak * this.mountainHeight, x, z);

    const roughness = this.detail.fractal(x / 46, z / 46, 3) * mix(0.7, 1.6, mountains);

    return 140 + rolling * hillHeight + belt * 45 + foothills + swell + knoll + mountainHeight + roughness;
  }

  /**
   * Mountains are built of layers of harder and softer rock. The hard layers stand out as
   * bands of cliffs, the soft ones between them weather back into ledges.
   */
  private layered(height: number, x: number, z: number): number {
    const c = this.character;
    // Lower down, soil and plants hide the layers.
    const amount = c.layering * smoothstep(280, 650, height);
    if (amount <= 0) return height;
    const wobble = this.layers.fractal(x / 700, z / 700, 2) * c.layerThickness * 0.8;
    const level = (height + x * c.dipX + z * c.dipZ + wobble) / c.layerThickness;
    return height + (terrace(level) - level) * c.layerThickness * amount;
  }
}

interface ErosionSettings {
  droplets: number;
  /** Grid squares around a drop from which it takes soil. */
  radius: number;
  /** Grid squares a drop may roll before it dries up. */
  maxSteps: number;
}

/**
 * Simulates raindrops rolling downhill. Each drop picks up soil where it runs fast
 * and drops it where it slows, carving the branching valleys that make real
 * mountains recognisable. `heights` is modified in place. The same drops work on any
 * grid: on a coarse one they carve whole side valleys, on a fine one gullies.
 */
function erode(
  heights: Float32Array,
  flow: Float32Array,
  size: number,
  spacing: number,
  random: SeededRandom,
  settings: ErosionSettings,
  onProgress: (fraction: number) => void,
): void {
  const INERTIA = 0.06;
  const CAPACITY = 5.5;
  const MIN_SLOPE = 0.012;
  const DEPOSIT = 0.28;
  const ERODE = 0.32;
  const EVAPORATE = 0.018;
  const GRAVITY = 4;
  const MAX_STEPS = settings.maxSteps;

  // Soil is removed over a small disc, not one point, so gullies get natural width.
  const RADIUS = settings.radius;
  const brushOffsets: number[] = [];
  const brushWeights: number[] = [];
  let weightSum = 0;
  for (let dz = -RADIUS; dz <= RADIUS; dz += 1) {
    for (let dx = -RADIUS; dx <= RADIUS; dx += 1) {
      const weight = RADIUS - Math.sqrt(dx * dx + dz * dz);
      if (weight <= 0) continue;
      brushOffsets.push(dz * size + dx);
      brushWeights.push(weight);
      weightSum += weight;
    }
  }
  const offsets = Int32Array.from(brushOffsets);
  const weights = Float32Array.from(brushWeights, (weight) => weight / weightSum);

  // Work in units of one grid square so slopes are simple height differences.
  for (let i = 0; i < heights.length; i += 1) heights[i] /= spacing;

  const dropletCount = settings.droplets;
  const low = RADIUS + 1;
  const high = size - RADIUS - 2;
  for (let drop = 0; drop < dropletCount; drop += 1) {
    if ((drop & 8191) === 0) onProgress(drop / dropletCount);
    let x = random.range(low, high);
    let z = random.range(low, high);
    let directionX = 0;
    let directionZ = 0;
    let speed = 1;
    let water = 1;
    let sediment = 0;

    for (let step = 0; step < MAX_STEPS; step += 1) {
      const cellX = Math.floor(x);
      const cellZ = Math.floor(z);
      const u = x - cellX;
      const v = z - cellZ;
      const index = cellZ * size + cellX;

      const h00 = heights[index];
      const h10 = heights[index + 1];
      const h01 = heights[index + size];
      const h11 = heights[index + size + 1];
      const gradientX = (h10 - h00) * (1 - v) + (h11 - h01) * v;
      const gradientZ = (h01 - h00) * (1 - u) + (h11 - h10) * u;
      const oldHeight =
        h00 * (1 - u) * (1 - v) + h10 * u * (1 - v) + h01 * (1 - u) * v + h11 * u * v;

      directionX = directionX * INERTIA - gradientX * (1 - INERTIA);
      directionZ = directionZ * INERTIA - gradientZ * (1 - INERTIA);
      const length = Math.sqrt(directionX * directionX + directionZ * directionZ);
      if (length < 1e-9) break;
      directionX /= length;
      directionZ /= length;
      x += directionX;
      z += directionZ;
      if (x < low || x > high || z < low || z > high) {
        // A drop leaving the map leaves its soil at the edge. Were it carried away, the land
        // near the edge would only ever lose soil and sink without end.
        heights[index] += sediment * (1 - u) * (1 - v);
        heights[index + 1] += sediment * u * (1 - v);
        heights[index + size] += sediment * (1 - u) * v;
        heights[index + size + 1] += sediment * u * v;
        break;
      }

      const nextX = Math.floor(x);
      const nextZ = Math.floor(z);
      const nu = x - nextX;
      const nv = z - nextZ;
      const nextIndex = nextZ * size + nextX;
      const newHeight =
        heights[nextIndex] * (1 - nu) * (1 - nv) +
        heights[nextIndex + 1] * nu * (1 - nv) +
        heights[nextIndex + size] * (1 - nu) * nv +
        heights[nextIndex + size + 1] * nu * nv;
      const change = newHeight - oldHeight;

      flow[index] += water;

      const capacity = Math.max(-change, MIN_SLOPE) * speed * water * CAPACITY;
      if (sediment > capacity || change > 0) {
        const amount =
          change > 0 ? Math.min(change, sediment) : (sediment - capacity) * DEPOSIT;
        sediment -= amount;
        heights[index] += amount * (1 - u) * (1 - v);
        heights[index + 1] += amount * u * (1 - v);
        heights[index + size] += amount * (1 - u) * v;
        heights[index + size + 1] += amount * u * v;
      } else {
        const amount = Math.min((capacity - sediment) * ERODE, -change);
        for (let i = 0; i < offsets.length; i += 1) {
          heights[index + offsets[i]] -= amount * weights[i];
        }
        sediment += amount;
      }

      speed = Math.sqrt(Math.max(0, speed * speed - change * GRAVITY));
      water *= 1 - EVAPORATE;
    }
  }
  for (let i = 0; i < heights.length; i += 1) heights[i] *= spacing;
}

/** Loose stone settles at about this angle below cliffs. */
const SCREE_ANGLE = 34;

/**
 * Rock that breaks off cliffs slides down until it comes to rest, building the fans of
 * scree that lie at the foot of every rock face. Ground less steep than scree never
 * moves. `heights` is modified in place.
 */
function slideScree(heights: Float32Array, size: number, spacing: number, passes: number): void {
  const talus = Math.tan((SCREE_ANGLE * Math.PI) / 180) * spacing;
  const neighbours = [-size - 1, -size, -size + 1, -1, 1, size - 1, size, size + 1];
  const reach = neighbours.map((offset) => (Math.abs(offset) === size || Math.abs(offset) === 1 ? talus : talus * Math.SQRT2));
  const excess = new Float32Array(8);
  for (let pass = 0; pass < passes; pass += 1) {
    // Stone moves at once, one spot after another, so that a hollow is never overfilled by
    // all its neighbours together. Every other pass runs the other way, so that neither
    // direction is favoured.
    const backwards = pass % 2 === 1;
    for (let k = size + 1; k < size * (size - 1) - 1; k += 1) {
      const i = backwards ? size * size - 1 - k : k;
      const column = i % size;
      if (column === 0 || column === size - 1) continue;
      const height = heights[i];
      let total = 0;
      let largest = 0;
      for (let n = 0; n < 8; n += 1) {
        const over = height - heights[i + neighbours[n]] - reach[n];
        excess[n] = over > 0 ? over : 0;
        total += excess[n];
        if (over > largest) largest = over;
      }
      if (total <= 0) continue;
      // Part of the steepest excess slides, shared among the neighbours below in proportion.
      const moved = largest * 0.4;
      heights[i] -= moved;
      for (let n = 0; n < 8; n += 1) {
        if (excess[n] > 0) heights[i + neighbours[n]] += (moved * excess[n]) / total;
      }
    }
  }
}

/** Grid squares of the fine height map in one square of the coarse one. */
const COARSE = 4;
/** Metres of washed-down soil that the coarse rain may leave in one place. */
const MOST_FILL = 18;

/**
 * Lets rain work on the land at a coarse scale first, which carves whole side valleys
 * and leaves the spurs between them, and adds what it removed to the fine height map.
 */
function carveValleys(heights: Float32Array, seed: WorldSeed, droplets: number, onProgress: (fraction: number) => void): void {
  const size = HEIGHTMAP_SIZE;
  const coarseSize = (size - 1) / COARSE + 1;
  const coarse = new Float32Array(coarseSize * coarseSize);
  for (let row = 0; row < coarseSize; row += 1) {
    for (let column = 0; column < coarseSize; column += 1) {
      coarse[row * coarseSize + column] = heights[row * COARSE * size + column * COARSE];
    }
  }
  const before = Float32Array.from(coarse);
  erode(coarse, new Float32Array(coarse.length), coarseSize, SAMPLE_SPACING * COARSE, seed.stream('terrain/valleys'), {
    droplets,
    radius: 2,
    maxSteps: 120,
  }, onProgress);
  // Drops that roll off the map take their soil with them, so the outermost squares wear
  // away without end. The carving therefore fades out towards the edge, like the fine erosion.
  for (let row = 0; row < coarseSize; row += 1) {
    for (let column = 0; column < coarseSize; column += 1) {
      const i = row * coarseSize + column;
      const edge = Math.min(row, column, coarseSize - 1 - row, coarseSize - 1 - column) * SAMPLE_SPACING * COARSE;
      const carved = coarse[i] - before[i];
      // Soil washed down would bury the valley floor under one flat plain, so less of it stays.
      const kept = carved > 0 ? Math.min(MOST_FILL, carved * 0.4) : carved;
      coarse[i] = kept * smoothstep(EROSION_BORDER * 0.5, EROSION_BORDER * 1.5, edge);
    }
  }
  const carved = blur(coarse, coarseSize, 1);
  for (let row = 0; row < size; row += 1) {
    const r = Math.min(coarseSize - 2, Math.floor(row / COARSE));
    const v = row / COARSE - r;
    for (let column = 0; column < size; column += 1) {
      const c = Math.min(coarseSize - 2, Math.floor(column / COARSE));
      const u = column / COARSE - c;
      const i = r * coarseSize + c;
      heights[row * size + column] +=
        (carved[i] * (1 - u) + carved[i + 1] * u) * (1 - v) +
        (carved[i + coarseSize] * (1 - u) + carved[i + coarseSize + 1] * u) * v;
    }
  }
}

/**
 * Averages each value with its neighbours, `passes` times. The 1-2-1 weights in each
 * direction remove single-sample stripes and checkerboards completely.
 */
function blur(values: Float32Array, size: number, passes: number): Float32Array {
  const current = Float32Array.from(values);
  const rows = new Float32Array(values.length);
  for (let pass = 0; pass < passes; pass += 1) {
    for (let z = 0; z < size; z += 1) {
      for (let x = 0; x < size; x += 1) {
        const i = z * size + x;
        const west = current[x > 0 ? i - 1 : i];
        const east = current[x < size - 1 ? i + 1 : i];
        rows[i] = current[i] * 0.5 + (west + east) * 0.25;
      }
    }
    for (let z = 0; z < size; z += 1) {
      const up = z > 0 ? -size : 0;
      const down = z < size - 1 ? size : 0;
      for (let x = 0; x < size; x += 1) {
        const i = z * size + x;
        current[i] = rows[i] * 0.5 + (rows[i + up] + rows[i + down]) * 0.25;
      }
    }
  }
  return current;
}

export interface GenerationOptions {
  dropletCount: number;
}

export const DEFAULT_GENERATION: GenerationOptions = { dropletCount: 170_000 };

/** Builds the detailed height map for the central region. The same seed always gives the same land. */
export function generateTerrain(
  seedText: string,
  options: GenerationOptions = DEFAULT_GENERATION,
  onProgress: ProgressCallback = () => {},
): TerrainFields {
  const seed = new WorldSeed(seedText);
  const shape = new TerrainShape(seed);
  const size = HEIGHTMAP_SIZE;
  const half = REGION_SIZE / 2;
  const heights = new Float32Array(size * size);

  for (let row = 0; row < size; row += 1) {
    if ((row & 31) === 0) onProgress((row / size) * 0.45, 'Raising mountains');
    const z = row * SAMPLE_SPACING - half;
    for (let column = 0; column < size; column += 1) {
      heights[row * size + column] = shape.heightAt(column * SAMPLE_SPACING - half, z);
    }
  }

  const original = Float32Array.from(heights);
  carveValleys(heights, seed, Math.round(options.dropletCount * 0.35), (fraction) =>
    onProgress(0.45 + fraction * 0.1, 'Carving valleys with rainfall'),
  );
  const flow = new Float32Array(size * size);
  erode(heights, flow, size, SAMPLE_SPACING, seed.stream('terrain/erosion'), {
    droplets: options.dropletCount,
    radius: 3,
    maxSteps: 60,
  }, (fraction) => onProgress(0.55 + fraction * 0.33, 'Carving gullies with rainfall'));

  onProgress(0.88, 'Settling the soil');
  const settled = blur(heights, size, 2);
  slideScree(settled, size, SAMPLE_SPACING, 10);
  for (let row = 0; row < size; row += 1) {
    for (let column = 0; column < size; column += 1) {
      const i = row * size + column;
      const edge = Math.min(row, column, size - 1 - row, size - 1 - column) * SAMPLE_SPACING;
      // Erosion fades out at the border so the region meets the distant land seamlessly.
      heights[i] = mix(original[i], settled[i], smoothstep(0, EROSION_BORDER, edge));
    }
  }

  const softFlow = blur(flow, size, 2);
  for (let i = 0; i < softFlow.length; i += 1) {
    const amount = softFlow[i];
    softFlow[i] = amount / (amount + 6);
  }
  onProgress(1, 'Settling the soil');
  return { heights, flow: softFlow };
}

/**
 * Exact ground height anywhere in the region, using the same two triangles per
 * square that are drawn on screen and used by physics.
 * @returns null outside the region
 */
export function sampleHeight(heights: Float32Array, x: number, z: number): number | null {
  const size = HEIGHTMAP_SIZE;
  const gridX = (x + REGION_SIZE / 2) / SAMPLE_SPACING;
  const gridZ = (z + REGION_SIZE / 2) / SAMPLE_SPACING;
  if (!(gridX >= 0 && gridZ >= 0 && gridX <= size - 1 && gridZ <= size - 1)) return null;
  const column = Math.min(size - 2, Math.floor(gridX));
  const row = Math.min(size - 2, Math.floor(gridZ));
  const u = gridX - column;
  const v = gridZ - row;
  const i = row * size + column;
  const h10 = heights[i + 1];
  const h01 = heights[i + size];
  if (u + v <= 1) {
    const h00 = heights[i];
    return h00 + (h10 - h00) * u + (h01 - h00) * v;
  }
  const h11 = heights[i + size + 1];
  return h11 + (h01 - h11) * (1 - u) + (h10 - h11) * (1 - v);
}

/**
 * Ground steepness in degrees.
 * @param reach how many metres around the point to consider
 */
export function sampleSlopeDegrees(
  heights: Float32Array,
  x: number,
  z: number,
  reach = SAMPLE_SPACING,
): number | null {
  const west = sampleHeight(heights, x - reach, z);
  const east = sampleHeight(heights, x + reach, z);
  const north = sampleHeight(heights, x, z - reach);
  const south = sampleHeight(heights, x, z + reach);
  if (west === null || east === null || north === null || south === null) return null;
  const dx = (east - west) / (2 * reach);
  const dz = (south - north) / (2 * reach);
  return (Math.atan(Math.sqrt(dx * dx + dz * dz)) * 180) / Math.PI;
}
