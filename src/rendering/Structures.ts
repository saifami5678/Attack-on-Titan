import { Frustum, Group, Matrix4, Quaternion, Vector3, type Camera, type Material } from 'three';
import type { HousePlaces } from '../world/HousePlaces';
import { HOUSE_TYPES } from '../world/landscape/HouseTypes';
import type { LandscapePlan } from '../world/landscape/Landscape';
import { bridgeMatrix, buildBridgeShape } from '../world/structures/BridgeShape';
import { buildHallShape } from '../world/structures/HallShape';
import { createInsideGeometry } from '../world/structures/HouseInteriors';
import { createHouseGeometry } from '../world/structures/HouseShapes';
import { placeProps } from '../world/structures/PropPlacement';
import { PROP_KINDS } from '../world/structures/PropShapes';
import { ShapeBuilder } from '../world/structures/ShapeBuilder';
import { placementMatrix } from '../world/structures/StructureSolids';
import { planSections, type GroundAt } from '../world/structures/WallLayout';
import { buildSectionShape, buildTowerShape } from '../world/structures/WallShapes';
import { InstancedParts, type PartKind, type PlacedPart } from './InstancedParts';
import type { QualityPreset } from './QualityPresets';
import { DoorLeaves } from './DoorLeaves';
import { createStructureMaterial, type StructureUniforms } from './StructureMaterial';
import type { MaterialTextures } from './TerrainMaterial';
import { TownClock } from './TownClock';
import { MOVE_LIMIT, TURN_LIMIT } from './ViewMargin';
import type { WallHorizon } from './WallHorizon';
import type { WorldUniforms } from './WorldShading';

/** Street things this big (radius in metres) or smaller are drawn up to `propDistance`; bigger ones further. */
const PROP_SIZE = 1.2;
const PROP_REACH = 2.5;
/**
 * Houses closer than this (by the same measure as other shapes: from the edge, in metres)
 * are drawn with their ground floor inside and with doors that open. From further away
 * nobody sees through a door; there the house is shut, its doors part of its shape.
 */
const INSIDE_REACH = 5;

/** Draws everything that people built. */
export class Structures {
  readonly group = new Group();
  private readonly own: StructureUniforms = { uLitWindows: { value: 0 } };
  private readonly material: Material;
  /** The same, for things changing from one shape to another. */
  private readonly fadingMaterial: Material;
  private readonly houses: InstancedParts;
  private readonly doors: DoorLeaves;
  private readonly doorMaterial: Material;
  /** A door started to open or finished shutting since the houses were last chosen. */
  private doorsChanged = false;
  private readonly props: InstancedParts;
  /** The great wall and its towers, the bridge and the hall: one of a kind each. */
  private readonly landmarks: InstancedParts;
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
    places: HousePlaces,
  ) {
    this.material = createStructureMaterial(uniforms, textures, this.own, preset.richGround);
    this.fadingMaterial = createStructureMaterial(uniforms, textures, this.own, preset.richGround, true);
    this.doorMaterial = createStructureMaterial(uniforms, textures, this.own, preset.richGround, false, true);
    this.houses = this.createHouses(plan);
    this.doors = new DoorLeaves(places, this.doorMaterial);
    this.props = this.createProps(plan, groundAt);
    this.landmarks = this.createLandmarks(plan, groundAt);
    this.group.add(this.houses.group, this.doors.group, this.props.group, this.landmarks.group);
    this.clock = new TownClock(placementMatrix(plan.townPlan.hall), this.material);
    this.group.add(...this.clock.meshes);
  }

  /**
   * Each landmark is its own kind with one copy. Its simpler shape still casts a shadow as
   * long as that can fall into the picture, so that the wall's shadow never appears late.
   */
  private createLandmarks(plan: LandscapePlan, groundAt: GroundAt): InstancedParts {
    const { landmarkDistance, shadowRange } = this.preset;
    const kinds: PartKind[] = [];
    const placed: PlacedPart[] = [];
    const add = (matrix: Matrix4, build: (detailed: boolean) => ShapeBuilder): void => {
      const far = build(false).build();
      placed.push({ kind: kinds.length, matrix });
      kinds.push({
        levels: [
          { geometry: build(true).build(), until: landmarkDistance, castsShadow: true },
          { geometry: far, until: Math.max(landmarkDistance, shadowRange * 1.6), castsShadow: true },
          { geometry: far, until: Infinity, castsShadow: false },
        ],
      });
    };
    const { wall, hall } = plan.townPlan;
    for (const section of planSections(wall, plan.town, groundAt)) {
      add(section.matrix, (detailed) => buildSectionShape(section, detailed));
    }
    wall.corners.forEach(({ x, z }, corner) => {
      add(new Matrix4().makeTranslation(x, 0, z), (detailed) => buildTowerShape(wall, corner, groundAt, detailed));
    });
    add(bridgeMatrix(plan.bridge), (detailed) => buildBridgeShape(plan.bridge, detailed));
    add(placementMatrix(hall), buildHallShape);
    return new InstancedParts(kinds, placed, this.material, this.fadingMaterial);
  }

  private createHouses(plan: LandscapePlan): InstancedParts {
    const { detailedHouseDistance, plainHouseDistance } = this.preset;
    const kinds: PartKind[] = HOUSE_TYPES.map((_, type) => ({
      levels: [
        // Only the doors differ outwardly, and the doors drawn apart take their place at once.
        { geometry: createInsideGeometry(type), until: INSIDE_REACH, castsShadow: true, sudden: true },
        { geometry: createHouseGeometry(type, 0), until: detailedHouseDistance, castsShadow: true },
        { geometry: createHouseGeometry(type, 1), until: plainHouseDistance, castsShadow: true },
        { geometry: createHouseGeometry(type, 2), until: Infinity, castsShadow: false },
      ],
    }));
    const houses: PlacedPart[] = [...plan.townPlan.houses, ...plan.countryHouses].map((house) => ({
      kind: house.type,
      matrix: placementMatrix(house),
    }));
    return new InstancedParts(kinds, houses, this.material, this.fadingMaterial);
  }

  private createProps(plan: LandscapePlan, groundAt: GroundAt): InstancedParts {
    const { propDistance } = this.preset;
    const kinds: PartKind[] = PROP_KINDS.map(({ build }) => {
      const shape = (detailed: boolean): ShapeBuilder => {
        const builder = new ShapeBuilder();
        build(builder, detailed);
        return builder;
      };
      const near = shape(true).build();
      if (!near.boundingSphere) near.computeBoundingSphere();
      // A market stall or a well is seen from further away than a barrel.
      const size = near.boundingSphere?.radius ?? PROP_SIZE;
      const reach = propDistance * Math.min(PROP_REACH, Math.max(1, size / PROP_SIZE));
      return {
        levels: [
          { geometry: near, until: reach * 0.22, castsShadow: true },
          { geometry: shape(false).build(), until: reach, castsShadow: false },
        ],
      };
    });
    const props: PlacedPart[] = placeProps(plan, groundAt).map((prop) => ({
      kind: prop.kind,
      matrix: placementMatrix(prop),
    }));
    return new InstancedParts(kinds, props, this.material, this.fadingMaterial);
  }

  get counts(): { houses: number; props: number } {
    return { houses: this.houses.visible, props: this.props.visible };
  }

  /** Houses drawn with their rooms and with doors that open, by number. */
  get housesWithRooms(): readonly number[] {
    return this.houses.drawnFinest;
  }

  /** How far each door of a house is open, in radians. */
  doorAngles(house: number): readonly number[] {
    return this.doors.anglesOf(house);
  }

  /**
   * Opens doors for somebody who comes near, and shuts them behind them. Call once per frame
   * before `update`.
   * @param walker feet of the one for whom doors open, or null
   */
  openDoors(seconds: number, walker: Vector3 | null): void {
    if (this.doors.step(seconds, walker)) this.doorsChanged = true;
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
      Math.abs(this.lastZoom - zoom) < 0.001 &&
      !this.doorsChanged
    ) {
      this.doors.update();
      return;
    }
    this.doorsChanged = false;
    this.lastPosition.copy(viewer);
    this.lastRotation.copy(camera.quaternion);
    this.lastZoom = zoom;
    this.viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.viewProjection);
    // A house with an open door keeps its rooms, wherever the viewer goes, until the door is shut.
    this.houses.update(this.frustum, viewer, zoom, this.preset.shadowRange, horizon, this.doors.open);
    this.doors.show(this.houses.drawnFinest);
    this.doors.update();
    this.props.update(this.frustum, viewer, zoom, this.preset.shadowRange * 0.3, horizon);
    this.landmarks.update(this.frustum, viewer, zoom, this.preset.shadowRange, horizon);
  }

  dispose(): void {
    this.houses.dispose();
    this.doors.dispose();
    this.doorMaterial.dispose();
    this.props.dispose();
    this.landmarks.dispose();
    this.clock.dispose();
    this.material.dispose();
    this.fadingMaterial.dispose();
  }
}
