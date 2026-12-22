import { BufferGeometry, Float32BufferAttribute, Matrix3, Matrix4, Vector3 } from 'three';

/**
 * What a surface is made of. The first five are photographs in the structure texture, in
 * this order (STRUCTURE_LAYERS); the rest are drawn by the shader alone.
 */
export const SURFACE = {
  blocks: 0,
  rubble: 1,
  plaster: 2,
  tiles: 3,
  planks: 4,
  glass: 5,
  iron: 6,
  lantern: 7,
  cloth: 8,
  /** Glowing coals in a hearth. */
  embers: 9,
  /** Hay and straw; with tone 1, sacking. */
  straw: 10,
} as const;

export const STRUCTURE_LAYERS = [
  'medieval_blocks_03',
  'castle_wall_varriation',
  'white_plaster_rough_01',
  'clay_roof_tiles_03',
  'weathered_brown_planks',
] as const;

/** Metres of wall covered by one photograph. */
const PRINT_SIZE: readonly number[] = [3.1, 2.3, 3.4, 2.1, 2.2, 1, 1, 1, 1, 1, 1];

/** Variations of one material; the structure shader turns them into colours. */
export const TONE = {
  /** The usual colour: timber frames, house plaster, wall stone. */
  plain: 0,
  /** Shutters and doors, painted differently on every house. */
  painted: 1,
  /** Grey, rained-on boards. */
  weathered: 2,
  /** Pale dressed stone around doors and windows; slate on roofs; whitewash indoors. */
  trim: 3,
  /** Stone that people walk on. */
  trodden: 4,
} as const;

export interface Look {
  surface: number;
  tone?: number;
  /** How open a corner is to the sky: 0 hidden, 1 free. A number, or worked out per corner. */
  shade?: number | ((point: Vector3) => number);
  /**
   * Lit windows differ by this number, 0 to 1. On anything but glass, 1 or more means
   * indoors, and the part above 1 how near a corner is to the room's fire or lamp.
   */
  light?: number | ((point: Vector3, normal: Vector3) => number);
  /** Turns the photograph by a quarter, so wood grain runs upwards. */
  upright?: boolean;
  /** Metres per photograph, if different from usual. */
  print?: number;
}

export interface Opening {
  left: number;
  right: number;
  bottom: number;
  top: number;
}

export type Triple = readonly [number, number, number];

const UP = new Vector3(0, 1, 0);

/**
 * Puts buildings together from flat pieces. Every corner stores where it is, which way
 * it faces, its place in the photograph, and how the shader should treat it.
 */
export class ShapeBuilder {
  private readonly positions: number[] = [];
  private readonly normals: number[] = [];
  private readonly uvs: number[] = [];
  private readonly looks: number[] = [];
  private readonly indices: number[] = [];
  private matrix = new Matrix4();
  private turn = new Matrix3();

  get triangles(): number {
    return this.indices.length / 3;
  }

  /** Runs `build` with everything moved and turned by `matrix`, then goes back. */
  within(matrix: Matrix4, build: () => void): void {
    const outer = this.matrix;
    this.use(outer.clone().multiply(matrix));
    build();
    this.use(outer);
  }

  private use(matrix: Matrix4): void {
    this.matrix = matrix;
    this.turn = new Matrix3().setFromMatrix4(matrix);
  }

  private corner(point: Vector3, normal: Vector3, u: number, v: number, look: Look): number {
    const shade = typeof look.shade === 'function' ? look.shade(point) : (look.shade ?? 1);
    const light = typeof look.light === 'function' ? look.light(point, normal) : (look.light ?? 0);
    const p = point.clone().applyMatrix4(this.matrix);
    const n = normal.clone().applyMatrix3(this.turn);
    this.positions.push(p.x, p.y, p.z);
    this.normals.push(n.x, n.y, n.z);
    this.uvs.push(u, v);
    this.looks.push(look.surface, look.tone ?? 0, shade, light);
    return this.positions.length / 3 - 1;
  }

  /**
   * A flat piece with any number of corners, listed anticlockwise as seen from its front.
   * The photograph is laid level along it, at its true size.
   */
  face(points: readonly Vector3[], look: Look, normals?: readonly Vector3[]): void {
    const normal = new Vector3();
    for (let i = 0; i < points.length; i += 1) {
      // Newell's method also copes with corners that lie on one line.
      const a = points[i];
      const b = points[(i + 1) % points.length];
      normal.x += (a.y - b.y) * (a.z + b.z);
      normal.y += (a.z - b.z) * (a.x + b.x);
      normal.z += (a.x - b.x) * (a.y + b.y);
    }
    if (normal.lengthSq() < 1e-12) return;
    normal.normalize();
    const along = UP.clone().cross(normal);
    if (along.lengthSq() < 1e-4) along.set(1, 0, 0);
    along.normalize();
    const upward = normal.clone().cross(along);
    const print = look.print ?? PRINT_SIZE[look.surface];
    const ids = points.map((point, i) => {
      const a = point.dot(along) / print;
      const b = -point.dot(upward) / print;
      return this.corner(point, normals?.[i] ?? normal, look.upright ? b : a, look.upright ? a : b, look);
    });
    for (let i = 1; i < ids.length - 1; i += 1) this.indices.push(ids[0], ids[i], ids[i + 1]);
  }

  quad(a: Triple, b: Triple, c: Triple, d: Triple, look: Look): void {
    this.face([a, b, c, d].map((p) => new Vector3(...p)), look);
  }

  /**
   * A block between two opposite corners. `skip` names faces nobody can see:
   * l(eft) r(ight) b(ottom) t(op) n(back, -Z) f(ront, +Z).
   */
  box(from: Triple, to: Triple, look: Look, skip = ''): void {
    const [x0, y0, z0] = from;
    const [x1, y1, z1] = to;
    if (!skip.includes('f')) this.quad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], look);
    if (!skip.includes('n')) this.quad([x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], look);
    if (!skip.includes('r')) this.quad([x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], look);
    if (!skip.includes('l')) this.quad([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], look);
    if (!skip.includes('t')) this.quad([x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0], look);
    if (!skip.includes('b')) this.quad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], look);
  }

  /** A straight piece of wood lying on a wall that faces +Z, `thick` metres proud of it. */
  beamOnWall(x0: number, y0: number, x1: number, y1: number, z: number, width: number, thick: number, look: Look): void {
    const length = Math.hypot(x1 - x0, y1 - y0);
    if (length < 1e-6) return;
    const dx = (x1 - x0) / length;
    const dy = (y1 - y0) / length;
    const sx = (-dy * width) / 2;
    const sy = (dx * width) / 2;
    const at = (x: number, y: number, side: number, out: number): Vector3 =>
      new Vector3(x + sx * side, y + sy * side, z + out);
    const wood = { ...look, upright: look.surface === SURFACE.planks && Math.abs(dy) > Math.abs(dx) };
    const front = [at(x0, y0, -1, thick), at(x1, y1, -1, thick), at(x1, y1, 1, thick), at(x0, y0, 1, thick)];
    this.face(front, wood);
    if (thick <= 0.045) return;
    for (const side of [-1, 1]) {
      const edge = [at(x0, y0, side, 0), at(x1, y1, side, 0), at(x1, y1, side, thick), at(x0, y0, side, thick)];
      this.face(side < 0 ? edge : edge.reverse(), wood);
    }
  }

  /**
   * A wall in the XY plane facing +Z, with rectangular holes in it.
   * @param rows extra heights at which corners are placed, for soft shading
   */
  wallWithOpenings(area: Opening, z: number, openings: readonly Opening[], look: Look, rows: readonly number[] = []): void {
    const cuts = (low: number, high: number, values: readonly number[]): number[] =>
      [...new Set([low, high, ...values.filter((v) => v > low + 0.01 && v < high - 0.01)])].sort((a, b) => a - b);
    const xs = cuts(area.left, area.right, openings.flatMap(({ left, right }) => [left, right]));
    const ys = cuts(area.bottom, area.top, [...openings.flatMap(({ bottom, top }) => [bottom, top]), ...rows]);
    for (let j = 0; j < ys.length - 1; j += 1) {
      const middleY = (ys[j] + ys[j + 1]) / 2;
      let start = -1;
      for (let i = 0; i < xs.length; i += 1) {
        const middleX = i < xs.length - 1 ? (xs[i] + xs[i + 1]) / 2 : Infinity;
        const solid =
          i < xs.length - 1 &&
          !openings.some((o) => middleX > o.left && middleX < o.right && middleY > o.bottom && middleY < o.top);
        if (solid && start < 0) start = i;
        if (!solid && start >= 0) {
          this.quad([xs[start], ys[j], z], [xs[i], ys[j], z], [xs[i], ys[j + 1], z], [xs[start], ys[j + 1], z], look);
          start = -1;
        }
      }
    }
  }

  /** Window glass filling an opening. The shader draws its bars, so many small panes cost nothing. */
  pane({ left, right, bottom, top }: Opening, z: number, look: Look, across: number, up: number): void {
    const normal = new Vector3(0, 0, 1);
    const panes = { ...look, tone: across + up * 8 };
    const first = this.positions.length / 3;
    this.corner(new Vector3(left, bottom, z), normal, 0, 0, panes);
    this.corner(new Vector3(right, bottom, z), normal, 1, 0, panes);
    this.corner(new Vector3(right, top, z), normal, 1, 1, panes);
    this.corner(new Vector3(left, top, z), normal, 0, 1, panes);
    this.indices.push(first, first + 1, first + 2, first, first + 2, first + 3);
  }

  /** The four inner sides of a hole through a wall that faces +Z. */
  reveal({ left, right, bottom, top }: Opening, z: number, depth: number, look: Look): void {
    const back = z - depth;
    this.quad([left, bottom, z], [left, bottom, back], [left, top, back], [left, top, z], look);
    this.quad([right, bottom, back], [right, bottom, z], [right, top, z], [right, top, back], look);
    this.quad([left, top, back], [right, top, back], [right, top, z], [left, top, z], look);
    this.quad([left, bottom, z], [right, bottom, z], [right, bottom, back], [left, bottom, back], look);
  }

  /** An upright round shape: a list of radii at rising heights, smooth to the light. */
  turned(x: number, z: number, profile: readonly { y: number; radius: number }[], sides: number, look: Look, closed = true): void {
    const ring = (index: number, side: number): Vector3 => {
      const angle = (side / sides) * Math.PI * 2;
      const { y, radius } = profile[index];
      return new Vector3(x + Math.sin(angle) * radius, y, z + Math.cos(angle) * radius);
    };
    const print = look.print ?? PRINT_SIZE[look.surface];
    const widest = Math.max(...profile.map(({ radius }) => radius));
    const round = Math.max(1, Math.round((widest * Math.PI * 2) / print));
    let travelled = 0;
    for (let i = 0; i < profile.length - 1; i += 1) {
      const rise = profile[i + 1].y - profile[i].y;
      const shrink = profile[i].radius - profile[i + 1].radius;
      const slope = Math.hypot(rise, shrink);
      if (slope < 1e-6) continue;
      const before = this.positions.length / 3;
      for (let side = 0; side <= sides; side += 1) {
        const angle = (side / sides) * Math.PI * 2;
        const normal = new Vector3((Math.sin(angle) * rise) / slope, shrink / slope, (Math.cos(angle) * rise) / slope);
        const u = (side / sides) * round;
        for (const up of [0, 1]) {
          const v = -(travelled + up * slope) / print;
          this.corner(ring(i + up, side), normal, look.upright ? v : u, look.upright ? u : v, look);
        }
      }
      for (let side = 0; side < sides; side += 1) {
        const a = before + side * 2;
        this.indices.push(a, a + 2, a + 3, a, a + 3, a + 1);
      }
      travelled += slope;
    }
    const top = profile[profile.length - 1];
    if (closed && top.radius > 1e-3) {
      this.face(Array.from({ length: sides }, (_, side) => ring(profile.length - 1, side)), look);
    }
  }

  build(): BufferGeometry {
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new Float32BufferAttribute(this.positions, 3));
    geometry.setAttribute('normal', new Float32BufferAttribute(this.normals, 3));
    geometry.setAttribute('uv', new Float32BufferAttribute(this.uvs, 2));
    geometry.setAttribute('aLook', new Float32BufferAttribute(this.looks, 4));
    geometry.setIndex(this.indices);
    geometry.computeBoundingSphere();
    geometry.computeBoundingBox();
    return geometry;
  }
}
