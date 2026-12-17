import {
  Frustum,
  Group,
  Matrix4,
  Mesh,
  Quaternion,
  Vector3,
  type Camera,
  type Material,
} from 'three';
import { HOUSE_TYPES } from '../world/landscape/HouseTypes';
import type { LandscapePlan } from '../world/landscape/Landscape';
import { bridgeMatrix, buildBridgeShape } from '../world/structures/BridgeShape';
import { buildHallShape } from '../world/structures/HallShape';
import { createHouseGeometry } from '../world/structures/HouseShapes';
import { placeProps } from '../world/structures/PropPlacement';
import { PROP_KINDS } from '../world/structures/PropShapes';
import { ShapeBuilder } from '../world/structures/ShapeBuilder';
import { placementMatrix } from '../world/structures/StructureSolids';
import { planSections, type GroundAt } from '../world/structures/WallLayout';
import { buildSectionShape, buildTowerShape } from '../world/structures/WallShapes';
import { InstancedParts, type PartKind, type PlacedPart } from './InstancedParts';
import type { QualityPreset } from './QualityPresets';
import { createStructureMaterial, type StructureUniforms } from './StructureMaterial';
import type { MaterialTextures } from './TerrainMaterial';
import { TownClock } from './TownClock';
import type { WallHorizon } from './WallHorizon';
import type { WorldUniforms } from './WorldShading';

/** Choose the shapes again when the camera has moved or turned more than this. */
const MOVE_LIMIT = 0.8;
const TURN_LIMIT = 0.9998;

/** A one-of-a-kind building, with a simpler shape for further away. */
interface Landmark {
  near: Mesh;
  far: Mesh;
  centre: Vector3;
  radius: number;
}

/** Draws everything that people built. */
export class Structures {
  readonly group = new Group();
  private readonly own: StructureUniforms = { uLitWindows: { value: 0 } };
  private readonly material: Material;
  private readonly houses: InstancedParts;
  private readonly props: InstancedParts;
  private readonly landmarks: Landmark[] = [];
  private readonly clock: TownClock;
  private readonly frustum = new Frustum();
  private readonly viewProjection = new Matrix4();
  private readonly lastPosition = new Vector3(Infinity, 0, 0);
  private readonly lastRotation = new Quaternion();
  private lastZoom = 0;

  constructor(
    uniforms: WorldUniforms,
    textures: MaterialTextures,
    plan: LandscapePlan,
    groundAt: GroundAt,
    private readonly preset: QualityPreset,
  ) {
    this.material = createStructureMaterial(uniforms, textures, this.own, preset.richGround);
    this.houses = this.createHouses(plan);
    this.props = this.createProps(plan, groundAt);
    this.group.add(this.houses.group, this.props.group);

    const { wall, hall } = plan.townPlan;
    for (const section of planSections(wall, plan.town, groundAt)) {
      this.addLandmark(section.matrix, (detailed) => buildSectionShape(section, detailed));
    }
    wall.corners.forEach(({ x, z }, corner) => {
      const matrix = new Matrix4().makeTranslation(x, 0, z);
      this.addLandmark(matrix, (detailed) => buildTowerShape(wall, corner, groundAt, detailed));
    });
    this.addLandmark(bridgeMatrix(plan.bridge), (detailed) => buildBridgeShape(plan.bridge, detailed));
    const hallMatrix = placementMatrix(hall);
    this.addLandmark(hallMatrix, buildHallShape);
    this.clock = new TownClock(hallMatrix, this.material);
    this.group.add(...this.clock.meshes);
  }

  private createHouses(plan: LandscapePlan): InstancedParts {
    const { detailedHouseDistance, plainHouseDistance } = this.preset;
    const kinds: PartKind[] = HOUSE_TYPES.map((_, type) => ({
      levels: [
        { geometry: createHouseGeometry(type, 0), until: detailedHouseDistance, castsShadow: true },
        { geometry: createHouseGeometry(type, 1), until: plainHouseDistance, castsShadow: true },
        { geometry: createHouseGeometry(type, 2), until: Infinity, castsShadow: false },
      ],
    }));
    const houses: PlacedPart[] = [...plan.townPlan.houses, ...plan.countryHouses].map((house) => ({
      kind: house.type,
      matrix: placementMatrix(house),
    }));
    return new InstancedParts(kinds, houses, this.material);
  }

  private createProps(plan: LandscapePlan, groundAt: GroundAt): InstancedParts {
    const { propDistance } = this.preset;
    const kinds: PartKind[] = PROP_KINDS.map(({ build }) => {
      const shape = (detailed: boolean): ShapeBuilder => {
        const builder = new ShapeBuilder();
        build(builder, detailed);
        return builder;
      };
      return {
        levels: [
          { geometry: shape(true).build(), until: propDistance * 0.22, castsShadow: true },
          { geometry: shape(false).build(), until: propDistance, castsShadow: false },
        ],
      };
    });
    const props: PlacedPart[] = placeProps(plan, groundAt).map((prop) => ({
      kind: prop.kind,
      matrix: placementMatrix(prop),
    }));
    return new InstancedParts(kinds, props, this.material);
  }

  private addLandmark(matrix: Matrix4, build: (detailed: boolean) => ShapeBuilder): void {
    const create = (detailed: boolean): Mesh => {
      const mesh = new Mesh(build(detailed).build(), this.material);
      mesh.applyMatrix4(matrix);
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      mesh.castShadow = detailed;
      mesh.receiveShadow = true;
      mesh.renderOrder = -2;
      this.group.add(mesh);
      return mesh;
    };
    const near = create(true);
    const far = create(false);
    const sphere = near.geometry.boundingSphere;
    if (!sphere) throw new Error('A building has no size');
    this.landmarks.push({ near, far, centre: sphere.center.clone().applyMatrix4(matrix), radius: sphere.radius });
  }

  get counts(): { houses: number; props: number } {
    return { houses: this.houses.visible, props: this.props.visible };
  }

  /** @param litWindows share of windows with a light behind them */
  update(
    camera: Camera,
    viewer: Vector3,
    zoom: number,
    litWindows: number,
    hourOfDay: number,
    horizon: WallHorizon,
  ): void {
    this.own.uLitWindows.value = litWindows;
    this.clock.update(hourOfDay);
    const turned = Math.abs(this.lastRotation.dot(camera.quaternion));
    if (
      this.lastPosition.distanceToSquared(viewer) < MOVE_LIMIT * MOVE_LIMIT &&
      turned > TURN_LIMIT &&
      Math.abs(this.lastZoom - zoom) < 0.001
    ) {
      return;
    }
    this.lastPosition.copy(viewer);
    this.lastRotation.copy(camera.quaternion);
    this.lastZoom = zoom;
    this.viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.viewProjection);
    this.houses.update(this.frustum, viewer, zoom, this.preset.shadowRange, horizon);
    this.props.update(this.frustum, viewer, zoom, this.preset.shadowRange * 0.3, horizon);
    for (const { near, far, centre, radius } of this.landmarks) {
      const distance = (centre.distanceTo(viewer) - radius) * zoom;
      const isNear = distance < this.preset.landmarkDistance;
      near.visible = isNear;
      far.visible = !isNear;
    }
  }

  dispose(): void {
    this.houses.dispose();
    this.props.dispose();
    this.clock.dispose();
    for (const { near, far } of this.landmarks) {
      near.geometry.dispose();
      far.geometry.dispose();
    }
    this.material.dispose();
  }
}
