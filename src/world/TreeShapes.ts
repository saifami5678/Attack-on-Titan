import { BufferGeometry, Float32BufferAttribute, Vector3 } from 'three';
import { SeededRandom } from './WorldSeed';
import { CONIFER_KINDS } from './landscape/ForestPlacement';

/** Pictures in the tree texture, in this order; see tools/build-tree-cards.mjs. */
export const TREE_PICTURES = ['fir_branch', 'leafy_twigs', 'pine_bark', 'oak_bark'] as const;
const FIR = 0;
const LEAVES = 1;
const PINE_BARK = 2;
const OAK_BARK = 3;

interface TreeKind {
  name: string;
  /** Metres, for a tree of size 1. */
  height: number;
  spread: number;
  trunkRadius: number;
  /** Height of the lowest branches as a share of the whole tree. */
  bare: number;
  seed: number;
}

/** In the order used by ForestPlacement: conifers first. */
export const TREE_KINDS_INFO: readonly TreeKind[] = [
  { name: 'Spruce', height: 20, spread: 3.7, trunkRadius: 0.25, bare: 0.07, seed: 11 },
  { name: 'Young spruce', height: 15, spread: 3.5, trunkRadius: 0.19, bare: 0.04, seed: 23 },
  { name: 'Old spruce', height: 25, spread: 3.9, trunkRadius: 0.32, bare: 0.2, seed: 37 },
  { name: 'Elm', height: 16, spread: 6.2, trunkRadius: 0.34, bare: 0.24, seed: 41 },
  { name: 'Young elm', height: 12.5, spread: 4.5, trunkRadius: 0.2, bare: 0.2, seed: 59 },
  { name: 'Old elm', height: 19, spread: 7, trunkRadius: 0.42, bare: 0.28, seed: 67 },
];

/** Collects corners and triangles while a tree is being put together. */
class TreeBuilder {
  private readonly positions: number[] = [];
  private readonly normals: number[] = [];
  private readonly uvs: number[] = [];
  /** Picture number, shade (0 dark inside the crown, 1 outside), how far it sways in the wind. */
  private readonly traits: number[] = [];
  private readonly indices: number[] = [];

  constructor(private readonly height: number) {}

  vertex(at: Vector3, normal: Vector3, u: number, v: number, picture: number, shade: number, flutter: number): number {
    this.positions.push(at.x, at.y, at.z);
    this.normals.push(normal.x, normal.y, normal.z);
    this.uvs.push(u, v);
    const lean = Math.max(0, at.y / this.height);
    this.traits.push(picture, shade, lean * lean * 0.35 + flutter);
    return this.positions.length / 3 - 1;
  }

  triangle(a: number, b: number, c: number): void {
    this.indices.push(a, b, c);
  }

  /** A tapering round piece of wood along a line of points. */
  wood(points: readonly Vector3[], radii: readonly number[], sides: number, picture: number): void {
    const turns = Math.max(1, Math.round((radii[0] * Math.PI * 2) / 1.1));
    let travelled = 0;
    let previous: number[] = [];
    points.forEach((point, ring) => {
      const ahead = points[Math.min(points.length - 1, ring + 1)].clone().sub(points[Math.max(0, ring - 1)]).normalize();
      const side = new Vector3(1, 0, 0);
      if (Math.abs(ahead.x) > 0.9) side.set(0, 0, 1);
      side.cross(ahead).normalize();
      const other = ahead.clone().cross(side);
      if (ring > 0) travelled += point.distanceTo(points[ring - 1]);
      const current: number[] = [];
      for (let i = 0; i <= sides; i += 1) {
        const angle = (i / sides) * Math.PI * 2;
        const outward = side.clone().multiplyScalar(Math.cos(angle)).addScaledVector(other, Math.sin(angle));
        const at = point.clone().addScaledVector(outward, radii[ring]);
        current.push(this.vertex(at, outward, (i / sides) * turns, travelled / 1.5, picture, 0.82, 0));
      }
      if (ring > 0) {
        for (let i = 0; i < sides; i += 1) {
          this.triangle(previous[i], current[i + 1], current[i]);
          this.triangle(previous[i], previous[i + 1], current[i + 1]);
        }
      }
      previous = current;
    });
  }

  build(): BufferGeometry {
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new Float32BufferAttribute(this.positions, 3));
    geometry.setAttribute('normal', new Float32BufferAttribute(this.normals, 3));
    geometry.setAttribute('uv', new Float32BufferAttribute(this.uvs, 2));
    geometry.setAttribute('aTraits', new Float32BufferAttribute(this.traits, 3));
    geometry.setIndex(this.indices);
    geometry.computeBoundingSphere();
    return geometry;
  }
}

const UP = new Vector3(0, 1, 0);

/** Rings of drooping branches, long at the bottom and short at the top. */
function buildConifer(kind: TreeKind, detailed: boolean): BufferGeometry {
  const random = new SeededRandom(kind.seed);
  const builder = new TreeBuilder(kind.height);
  const { height, spread, trunkRadius, bare } = kind;

  const trunk: Vector3[] = [];
  const radii: number[] = [];
  const segments = detailed ? 6 : 2;
  for (let i = 0; i <= segments; i += 1) {
    const t = i / segments;
    trunk.push(new Vector3(Math.sin(t * 3 + kind.seed) * 0.07 * t, t * height * 0.98 - 0.4 * (1 - t), Math.cos(t * 2.3) * 0.06 * t));
    radii.push(trunkRadius * (1 - t * 0.94) * (i === 0 ? 1.35 : 1));
  }
  builder.wood(trunk, radii, detailed ? 8 : 5, PINE_BARK);

  const rings = detailed ? 23 : 12;
  const perRing = detailed ? 6 : 5;
  let turn = random.next() * 6;
  for (let ring = 0; ring < rings; ring += 1) {
    const t = ring / rings;
    const at = bare + (1 - bare) * (t + (random.next() - 0.5) * 0.02);
    const count = t > 0.85 ? perRing - 2 : perRing;
    turn += 2.4;
    for (let i = 0; i < count; i += 1) {
      const angle = turn + (i / count) * Math.PI * 2 + (random.next() - 0.5) * 0.5;
      const fullness = Math.pow(1 - t, 0.82) * (t < 0.08 ? 0.82 : 1);
      const length = Math.max(0.5, spread * fullness * (0.82 + random.next() * 0.3));
      const width = Math.max(0.5, length * (detailed ? 0.72 : 1.02) + 0.25);
      // Young branches near the top reach upwards, old ones hang under their own weight.
      const rise = 0.62 * t - 0.2 + (random.next() - 0.5) * 0.14;
      const outward = new Vector3(Math.sin(angle), 0, Math.cos(angle));
      const across = new Vector3(Math.cos(angle), 0, -Math.sin(angle));
      const root = new Vector3(0, at * height, 0).addScaledVector(outward, trunkRadius * (1 - at) * 0.6);
      const steps = detailed ? 2 : 1;
      const rows: number[][] = [];
      for (let s = 0; s <= steps; s += 1) {
        const along = s / steps;
        const sag = -0.22 * length * along * along * (1 - t) + 0.1 * length * along ** 4;
        const centre = root
          .clone()
          .addScaledVector(outward, length * along)
          .add(new Vector3(0, length * along * rise + sag, 0));
        const shade = (0.45 + 0.55 * along) * (0.75 + 0.25 * at);
        const row: number[] = [];
        for (const side of [-1, 0, 1]) {
          const point = centre
            .clone()
            .addScaledVector(across, side * width * 0.5)
            .add(new Vector3(0, -Math.abs(side) * width * 0.17, 0));
          const normal = outward
            .clone()
            .multiplyScalar(0.35 + 0.5 * along)
            .addScaledVector(across, side * 0.42)
            .addScaledVector(UP, 0.72)
            .normalize();
          row.push(
            builder.vertex(point, normal, 0.5 + side * 0.5, 1 - along, FIR, side === 0 ? shade : shade * 0.92, along * 0.09),
          );
        }
        rows.push(row);
      }
      for (let s = 0; s < steps; s += 1) {
        for (const side of [0, 1]) {
          builder.triangle(rows[s][side], rows[s][side + 1], rows[s + 1][side + 1]);
          builder.triangle(rows[s][side], rows[s + 1][side + 1], rows[s + 1][side]);
        }
      }
    }
  }

  // Two upright crossed sprays form the pointed top.
  for (const angle of [0.3, 0.3 + Math.PI / 2]) {
    const across = new Vector3(Math.cos(angle), 0, -Math.sin(angle));
    const tall = height * 0.085;
    const low = new Vector3(0, height * 0.945, 0);
    const corners = [-1, 1].flatMap((side) =>
      [0, 1].map((up) => {
        const point = low.clone().addScaledVector(across, side * tall * 0.36).addScaledVector(UP, up * tall);
        const normal = across.clone().multiplyScalar(side * 0.5).addScaledVector(UP, 0.8).normalize();
        return builder.vertex(point, normal, 0.5 + side * 0.5, 1 - up, FIR, 1, 0.04);
      }),
    );
    builder.triangle(corners[0], corners[2], corners[3]);
    builder.triangle(corners[0], corners[3], corners[1]);
  }
  return builder.build();
}

/** A trunk that divides into limbs, each carrying clouds of leafy twigs. */
function buildBroadleaf(kind: TreeKind, detailed: boolean): BufferGeometry {
  const random = new SeededRandom(kind.seed);
  const builder = new TreeBuilder(kind.height);
  const { height, spread, trunkRadius, bare } = kind;
  const fork = height * (bare + 0.06);
  const crownMiddle = new Vector3(0, height * (bare + 1) * 0.51, 0);
  const crownHalf = height * (1 - bare) * 0.5;

  const trunkTop = new Vector3(random.range(-0.2, 0.2), fork, random.range(-0.2, 0.2));
  builder.wood(
    [new Vector3(0, -0.4, 0), new Vector3(0, 0.5, 0), trunkTop.clone().multiplyScalar(0.55), trunkTop],
    [trunkRadius * 1.55, trunkRadius * 1.08, trunkRadius * 0.92, trunkRadius * 0.84],
    detailed ? 9 : 5,
    OAK_BARK,
  );

  interface Cloud {
    at: Vector3;
    radius: number;
  }
  const clouds: Cloud[] = [];
  const limbs = 6;
  for (let limb = 0; limb < limbs; limb += 1) {
    const isLeader = limb === 0;
    const angle = (limb / (limbs - 1)) * Math.PI * 2 + random.range(-0.35, 0.35);
    const reach = isLeader ? 0.15 : random.range(0.56, 0.74);
    const end = new Vector3(
      Math.sin(angle) * spread * reach,
      isLeader ? height * 0.86 : height * random.range(0.5, 0.72),
      Math.cos(angle) * spread * reach,
    );
    const bend = trunkTop.clone().lerp(end, 0.5).add(new Vector3(0, isLeader ? 0 : -height * 0.035, 0));
    bend.x *= 0.82;
    bend.z *= 0.82;
    const thick = trunkRadius * (isLeader ? 0.72 : 0.5);
    builder.wood([trunkTop, bend, end], [thick, thick * 0.66, thick * 0.26], detailed ? 6 : 3, OAK_BARK);
    clouds.push({ at: end, radius: spread * random.range(0.3, 0.38) });

    const branches = 3;
    for (let i = 0; i < branches; i += 1) {
      const start = bend.clone().lerp(end, 0.2 + i * 0.3);
      const swing = angle + (i - 1) * 1.15 + random.range(-0.35, 0.35);
      const out = spread * random.range(0.26, 0.4);
      const tip = start
        .clone()
        .add(new Vector3(Math.sin(swing) * out, height * random.range(0.02, 0.17), Math.cos(swing) * out));
      if (detailed) builder.wood([start, tip], [thick * 0.4, thick * 0.1], 4, OAK_BARK);
      clouds.push({ at: tip, radius: spread * random.range(0.24, 0.33) });
    }
  }

  const perCloud = detailed ? 11 : 4;
  const cardSize = spread * (detailed ? 0.36 : 0.62);
  for (const { at, radius } of clouds) {
    for (let i = 0; i < perCloud; i += 1) {
      // Spread evenly over the surface of the cloud of leaves.
      const y = 1 - ((i + 0.5) / perCloud) * 1.75;
      const ringRadius = Math.sqrt(Math.max(0, 1 - y * y));
      const around = i * 2.4 + random.next() * 1.4;
      const outward = new Vector3(Math.sin(around) * ringRadius, y, Math.cos(around) * ringRadius);
      const centre = at.clone().addScaledVector(outward, radius * random.range(0.55, 0.95));
      const fromMiddle = centre.clone().sub(crownMiddle);
      fromMiddle.y *= spread / crownHalf;
      const depth = Math.min(1, fromMiddle.length() / spread);
      const normal = outward.clone().multiplyScalar(0.6).addScaledVector(fromMiddle.clone().normalize(), 0.7).addScaledVector(UP, 0.35).normalize();
      const shade = Math.min(1, 0.4 + 0.62 * depth * depth) * (0.8 + 0.2 * Math.min(1, Math.max(0, (normal.y + 0.6) / 1.2)));

      const facing = outward.clone().add(new Vector3(random.range(-0.6, 0.6), random.range(-0.3, 0.6), random.range(-0.6, 0.6))).normalize();
      const right = new Vector3(0, 1, 0).cross(facing);
      if (right.lengthSq() < 0.01) right.set(1, 0, 0);
      right.normalize();
      const up = facing.clone().cross(right);
      const spin = random.next() * Math.PI * 2;
      const size = cardSize * random.range(0.85, 1.2);
      const corners: number[] = [];
      for (const [u, v] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
        const a = u * Math.cos(spin) - v * Math.sin(spin);
        const b = u * Math.sin(spin) + v * Math.cos(spin);
        const point = centre.clone().addScaledVector(right, a * size).addScaledVector(up, b * size);
        // Corners bend back a little, which rounds the light across a card.
        const cornerNormal = normal.clone().addScaledVector(right, a * 0.28).addScaledVector(up, b * 0.28).normalize();
        point.addScaledVector(facing, -size * 0.18);
        corners.push(builder.vertex(point, cornerNormal, (u + 1) / 2, (v + 1) / 2, LEAVES, shade, 0.06 + random.next() * 0.05));
      }
      if (detailed) {
        const middle = builder.vertex(centre, normal, 0.5, 0.5, LEAVES, shade, 0.05);
        for (let c = 0; c < 4; c += 1) builder.triangle(middle, corners[c], corners[(c + 1) % 4]);
      } else {
        builder.triangle(corners[0], corners[1], corners[2]);
        builder.triangle(corners[0], corners[2], corners[3]);
      }
    }
  }
  return builder.build();
}

/** Original tree shapes: the same kind always looks the same, whatever the level of detail. */
export function createTreeGeometry(kind: number, detailed: boolean): BufferGeometry {
  const info = TREE_KINDS_INFO[kind];
  return kind < CONIFER_KINDS ? buildConifer(info, detailed) : buildBroadleaf(info, detailed);
}
