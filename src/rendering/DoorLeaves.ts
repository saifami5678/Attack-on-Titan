import {
  DynamicDrawUsage,
  Group,
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix4,
  Vector3,
  type BufferGeometry,
  type Material,
} from 'three';
import type { HousePlaces, PlacedHouse } from '../world/HousePlaces';
import { INDOOR_FLOOR } from '../world/landscape/HouseTypes';
import { doorLeaves, type DoorLeaf } from '../world/structures/HouseInteriors';
import { SURFACE, ShapeBuilder, TONE, type Look } from '../world/structures/ShapeBuilder';

/** A door opens for somebody this close to the middle of its doorway. */
export const OPEN_REACH = 2.3;
/** Fully open, a little short of a right angle so that the door stays clear of the wall. */
export const WIDE_OPEN = 1.5;
/** Radians per second. */
const OPENING_SPEED = 2.6;
const CLOSING_SPEED = 1.4;
const THICKNESS = 0.06;
/** Most door leaves of one shape drawn at once. */
const CAPACITY = 96;

/** One door leaf, hinged at the origin and reaching along +X (or -X), its outer face towards +Z. */
function buildLeaf({ kind, width, height, hand }: Pick<DoorLeaf, 'kind' | 'width' | 'height' | 'hand'>): BufferGeometry {
  const b = new ShapeBuilder();
  const x0 = hand > 0 ? 0 : -width;
  const x1 = hand > 0 ? width : 0;
  const tone = kind === 'door' ? TONE.painted : TONE.weathered;
  const outer: Look = { surface: SURFACE.planks, tone, shade: 0.72, upright: true };
  const inner: Look = { surface: SURFACE.planks, tone, shade: 0.3, upright: true, light: 1 };
  const z = -THICKNESS;
  b.quad([x0, 0, 0], [x1, 0, 0], [x1, height, 0], [x0, height, 0], outer);
  b.quad([x1, 0, z], [x0, 0, z], [x0, height, z], [x1, height, z], inner);
  const free = hand > 0 ? x1 : x0;
  const edge: Look = { ...outer, shade: 0.5 };
  const side = [new Vector3(free, 0, 0), new Vector3(free, 0, z), new Vector3(free, height, z), new Vector3(free, height, 0)];
  b.face(hand > 0 ? side : side.reverse(), edge);
  b.quad([x0, height, 0], [x1, height, 0], [x1, height, z], [x0, height, z], edge);
  b.quad([x0, 0, z], [x1, 0, z], [x1, 0, 0], [x0, 0, 0], edge);
  // Strap hinges and a handle outside, ledges and a brace inside.
  const iron: Look = { surface: SURFACE.iron, shade: 0.8 };
  for (const at of [0.2, 0.78]) {
    const y = height * at;
    b.beamOnWall(hand * 0.04, y, hand * width * 0.62, y, 0, 0.05, 0.012, iron);
  }
  const handle = hand * (width - 0.14);
  b.beamOnWall(handle, height * 0.47, handle, height * 0.55, 0, 0.035, 0.05, iron);
  b.within(new Matrix4().makeRotationY(Math.PI), () => {
    const ledge: Look = { ...inner, upright: false };
    for (const at of [0.15, 0.85]) {
      const y = height * at;
      b.beamOnWall(-hand * 0.05, y, -hand * (width - 0.05), y, THICKNESS, 0.14, 0.03, ledge);
    }
    b.beamOnWall(-hand * 0.12, height * 0.2, -hand * (width - 0.12), height * 0.8, THICKNESS, 0.12, 0.028, ledge);
  });
  return b.build();
}

interface HouseDoors {
  house: PlacedHouse;
  leaves: DoorLeaf[];
  /** Middle of each doorway, in the world. */
  middles: Vector3[];
  /** How far each leaf is open, in radians. */
  angles: number[];
}

/**
 * The doors of houses near the viewer, drawn apart from the houses so that they can swing
 * open. Houses nearby are drawn without their doors (see Structures); everywhere else the
 * doors are part of the house and always shut.
 */
export class DoorLeaves {
  readonly group = new Group();
  private readonly meshes = new Map<string, { mesh: InstancedMesh; places: InstancedBufferAttribute }>();
  private readonly doors = new Map<number, HouseDoors>();
  /** Houses whose doors are drawn here. */
  private shown: readonly number[] = [];
  /** Houses with a door that is not shut. */
  private readonly ajar = new Set<number>();
  private readonly matrix = new Matrix4();
  private readonly hinge = new Matrix4();
  private readonly swing = new Matrix4();
  private stale = true;

  constructor(
    private readonly houses: HousePlaces,
    material: Material,
  ) {
    const shapes = new Map<string, DoorLeaf>();
    for (const type of new Set(houses.list.map((house) => house.type))) {
      for (const leaf of doorLeaves(type)) shapes.set(DoorLeaves.shapeOf(leaf), leaf);
    }
    for (const [key, leaf] of shapes) {
      const geometry = buildLeaf(leaf);
      const places = new InstancedBufferAttribute(new Float32Array(CAPACITY * 2), 2);
      places.setUsage(DynamicDrawUsage);
      geometry.setAttribute('aStandsAt', places);
      const mesh = new InstancedMesh(geometry, material, CAPACITY);
      mesh.instanceMatrix.setUsage(DynamicDrawUsage);
      mesh.count = 0;
      mesh.frustumCulled = false;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      // Shown even when empty, so that its shader is prepared behind the menu.
      this.meshes.set(key, { mesh, places });
      this.group.add(mesh);
    }
  }

  private static shapeOf({ kind, hand, width, height }: DoorLeaf): string {
    return `${kind} ${hand} ${width.toFixed(2)} ${height.toFixed(2)}`;
  }

  /** Houses with a door that is not shut; they must be drawn without their own doors. */
  get open(): ReadonlySet<number> {
    return this.ajar;
  }

  /** How far the doors of a house are open, in radians, for tests. */
  anglesOf(house: number): readonly number[] {
    return this.doors.get(house)?.angles ?? [];
  }

  private doorsOf(house: PlacedHouse): HouseDoors {
    let doors = this.doors.get(house.number);
    if (!doors) {
      const leaves = doorLeaves(house.type);
      doors = {
        house,
        leaves,
        middles: leaves.map(({ middleX, middleZ }) => new Vector3(middleX, INDOOR_FLOOR, middleZ).applyMatrix4(house.matrix)),
        angles: leaves.map(() => 0),
      };
      this.doors.set(house.number, doors);
    }
    return doors;
  }

  /**
   * Opens doors for somebody walking up to them and shuts them after they leave.
   * @returns true if the set of houses with an open door changed
   */
  step(seconds: number, walker: Vector3 | null): boolean {
    const near = new Set<number>(this.ajar);
    if (walker) this.houses.forEachNear(walker.x, walker.z, OPEN_REACH + 1, ({ number }) => near.add(number));
    let changed = false;
    for (const number of near) {
      const doors = this.doorsOf(this.houses.list[number]);
      let open = false;
      doors.leaves.forEach((_, i) => {
        const middle = doors.middles[i];
        const wanted =
          walker !== null &&
          Math.hypot(walker.x - middle.x, walker.z - middle.z) < OPEN_REACH &&
          Math.abs(walker.y - middle.y) < 1.8;
        const before = doors.angles[i];
        const after = wanted
          ? Math.min(WIDE_OPEN, before + OPENING_SPEED * seconds)
          : Math.max(0, before - CLOSING_SPEED * seconds);
        if (after !== before) {
          doors.angles[i] = after;
          if (this.shown.includes(number)) this.stale = true;
        }
        if (after > 0) open = true;
      });
      if (open !== this.ajar.has(number)) {
        changed = true;
        if (open) this.ajar.add(number);
        else this.ajar.delete(number);
      }
    }
    return changed;
  }

  /** Draws the doors of these houses, by number. */
  show(houses: readonly number[]): void {
    this.shown = houses;
    this.stale = true;
  }

  /** Call once per picture. */
  update(): void {
    if (!this.stale) return;
    this.stale = false;
    for (const { mesh } of this.meshes.values()) mesh.count = 0;
    for (const number of this.shown) {
      const doors = this.doorsOf(this.houses.list[number]);
      const { house } = doors;
      doors.leaves.forEach((leaf, i) => {
        const drawing = this.meshes.get(DoorLeaves.shapeOf(leaf));
        if (!drawing || drawing.mesh.count >= CAPACITY) return;
        this.hinge.makeTranslation(leaf.x, leaf.y, leaf.z).multiply(this.swing.makeRotationY(leaf.turn));
        this.swing.makeRotationY(leaf.hand * doors.angles[i]);
        this.matrix.multiplyMatrices(house.matrix, this.hinge).multiply(this.swing);
        const { mesh, places } = drawing;
        mesh.setMatrixAt(mesh.count, this.matrix);
        places.setXY(mesh.count, house.x, house.z);
        mesh.count += 1;
      });
    }
    for (const { mesh, places } of this.meshes.values()) {
      mesh.instanceMatrix.needsUpdate = true;
      places.needsUpdate = true;
    }
  }

  dispose(): void {
    for (const { mesh } of this.meshes.values()) {
      mesh.geometry.dispose();
      mesh.dispose();
    }
  }
}
