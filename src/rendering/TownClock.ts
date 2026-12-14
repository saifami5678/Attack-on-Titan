import { InstancedMesh, Matrix4, type Material } from 'three';
import { CLOCK_HEIGHT, CLOCK_RADIUS, TOWER_FORWARD } from '../world/structures/HallShape';
import { SURFACE, ShapeBuilder } from '../world/structures/ShapeBuilder';
import { HALL } from '../world/landscape/HouseTypes';

function createHand(length: number, width: number, out: number): ShapeBuilder {
  const b = new ShapeBuilder();
  b.box([-width / 2, -length * 0.16, out], [width / 2, length * 0.78, out + 0.03], { surface: SURFACE.iron });
  b.box([-width, length * 0.6, out + 0.005], [width, length * 0.7, out + 0.035], { surface: SURFACE.iron });
  return b;
}

/** The hands of the clock on the town hall's tower. They show the simulated time. */
export class TownClock {
  readonly meshes: readonly [hour: InstancedMesh, minute: InstancedMesh];
  private shownMinute = -1;

  constructor(
    private readonly hall: Matrix4,
    material: Material,
  ) {
    const create = (shape: ShapeBuilder): InstancedMesh => {
      const mesh = new InstancedMesh(shape.build(), material, 4);
      mesh.frustumCulled = false;
      return mesh;
    };
    this.meshes = [create(createHand(CLOCK_RADIUS * 0.66, 0.17, 0.1)), create(createHand(CLOCK_RADIUS * 1.08, 0.11, 0.15))];
  }

  update(hourOfDay: number): void {
    const minute = Math.floor(hourOfDay * 60);
    if (minute === this.shownMinute) return;
    this.shownMinute = minute;
    const turns = [minute / 720, minute / 60];
    this.meshes.forEach((mesh, hand) => {
      for (let side = 0; side < 4; side += 1) {
        const matrix = this.hall
          .clone()
          .multiply(new Matrix4().makeTranslation(0, 0, TOWER_FORWARD))
          .multiply(new Matrix4().makeRotationY((side * Math.PI) / 2))
          .multiply(new Matrix4().makeTranslation(0, CLOCK_HEIGHT, HALL.towerSize / 2))
          .multiply(new Matrix4().makeRotationZ(-turns[hand] * Math.PI * 2));
        mesh.setMatrixAt(side, matrix);
      }
      mesh.instanceMatrix.needsUpdate = true;
    });
  }

  dispose(): void {
    for (const mesh of this.meshes) {
      mesh.geometry.dispose();
      mesh.dispose();
    }
  }
}
