import {
  BufferAttribute,
  BufferGeometry,
  Group,
  Mesh,
  Sphere,
  Vector3,
  type Material,
} from 'three';
import type { WallHorizon } from '../rendering/WallHorizon';
import type { WorldData } from '../workers/protocol';
import { CHUNK_VERTICES, LOD_STRIDES, buildChunkIndices } from './TerrainGeometry';
import { CELL_SIZE, CELLS_PER_REGION, REGION_SIZE } from './WorldCoordinates';

/** Distance, in metres, at which each detail level hands over to the next coarser one. */
const LEVEL_DISTANCES = [170, 380, 800, 1700, Infinity] as const;
/** A chunk must be this much past the limit before switching, to prevent rapid flip-flopping. */
const HYSTERESIS = 1.08;

interface Chunk {
  mesh: Mesh<BufferGeometry, Material>;
  low: number;
  high: number;
  level: number;
}

export class TerrainMesh {
  readonly group = new Group();
  private readonly chunks: Chunk[] = [];
  private readonly levelIndices: BufferAttribute[];
  private readonly distantMeshes: Mesh<BufferGeometry, Material>[] = [];

  constructor(data: WorldData, material: Material, distantMaterial: Material) {
    this.levelIndices = LOD_STRIDES.map(
      (stride) => new BufferAttribute(buildChunkIndices(stride), 1),
    );
    const coarsest = LOD_STRIDES.length - 1;

    for (let cellZ = 0; cellZ < CELLS_PER_REGION; cellZ += 1) {
      for (let cellX = 0; cellX < CELLS_PER_REGION; cellX += 1) {
        const index = cellZ * CELLS_PER_REGION + cellX;
        const start = index * CHUNK_VERTICES * 3;
        const low = data.chunkBounds[index * 2];
        const high = data.chunkBounds[index * 2 + 1];
        const geometry = new BufferGeometry();
        geometry.setAttribute(
          'position',
          new BufferAttribute(data.chunkPositions.subarray(start, start + CHUNK_VERTICES * 3), 3),
        );
        geometry.setIndex(this.levelIndices[coarsest]);
        geometry.boundingSphere = new Sphere(
          new Vector3(0, (low + high) / 2, 0),
          Math.hypot(CELL_SIZE / 2, CELL_SIZE / 2, (high - low) / 2),
        );
        const mesh = new Mesh<BufferGeometry, Material>(geometry, material);
        mesh.position.set(
          (cellX + 0.5) * CELL_SIZE - REGION_SIZE / 2,
          0,
          (cellZ + 0.5) * CELL_SIZE - REGION_SIZE / 2,
        );
        mesh.updateMatrixWorld();
        mesh.matrixAutoUpdate = false;
        mesh.receiveShadow = true;
        this.group.add(mesh);
        this.chunks.push({ mesh, low, high, level: coarsest });
      }
    }

    const positions = new BufferAttribute(data.distantPositions, 3);
    const normals = new BufferAttribute(data.distantNormals, 3);
    for (const indices of data.distantIndices) {
      const geometry = new BufferGeometry();
      geometry.setAttribute('position', positions);
      geometry.setAttribute('normal', normals);
      geometry.setIndex(new BufferAttribute(indices, 1));
      geometry.boundingSphere = this.sphereAround(data.distantPositions, indices);
      const mesh = new Mesh<BufferGeometry, Material>(geometry, distantMaterial);
      mesh.matrixAutoUpdate = false;
      this.group.add(mesh);
      this.distantMeshes.push(mesh);
    }
  }

  /** The shared positions cover all four sides, so each side needs its own measured bounds. */
  private sphereAround(positions: Float32Array, indices: Uint32Array): Sphere {
    const low = new Vector3(Infinity, Infinity, Infinity);
    const high = new Vector3(-Infinity, -Infinity, -Infinity);
    const point = new Vector3();
    for (const index of indices) {
      point.fromArray(positions, index * 3);
      low.min(point);
      high.max(point);
    }
    const centre = low.clone().add(high).multiplyScalar(0.5);
    return new Sphere(centre, centre.distanceTo(high));
  }

  /** Leaves out land that the great wall hides. Call when the viewer has moved. */
  hideBehind(horizon: WallHorizon): void {
    const reach = CELL_SIZE * Math.SQRT1_2;
    for (const { mesh, high } of this.chunks) {
      mesh.visible = !horizon.hides(mesh.position.x, mesh.position.z, reach, high);
    }
  }

  setMaterials(material: Material, distantMaterial: Material): void {
    for (const chunk of this.chunks) chunk.mesh.material = material;
    for (const mesh of this.distantMeshes) mesh.material = distantMaterial;
  }

  /**
   * Gives nearby chunks more triangles and distant ones fewer.
   * @param detail above 1 keeps full detail further away
   * @param zoom below 1 when zoomed in, which makes distant chunks look closer
   */
  update(viewer: Vector3, detail: number, zoom: number): void {
    const half = CELL_SIZE / 2;
    for (const chunk of this.chunks) {
      const { x, z } = chunk.mesh.position;
      const dx = Math.max(0, Math.abs(viewer.x - x) - half);
      const dz = Math.max(0, Math.abs(viewer.z - z) - half);
      const dy = Math.max(0, viewer.y - chunk.high, chunk.low - viewer.y);
      const distance = (Math.sqrt(dx * dx + dy * dy + dz * dz) / detail) * zoom;

      let level = LEVEL_DISTANCES.findIndex((limit) => distance < limit);
      if (level === chunk.level + 1 && distance < LEVEL_DISTANCES[chunk.level] * HYSTERESIS) {
        level = chunk.level;
      }
      if (level === chunk.level) continue;
      chunk.level = level;
      chunk.mesh.geometry.setIndex(this.levelIndices[level]);
    }
  }

  /** How many chunks are at each detail level, finest first. */
  get levelCounts(): number[] {
    const counts = new Array<number>(LOD_STRIDES.length).fill(0);
    for (const chunk of this.chunks) counts[chunk.level] += 1;
    return counts;
  }

  dispose(): void {
    for (const chunk of this.chunks) chunk.mesh.geometry.dispose();
    for (const mesh of this.distantMeshes) mesh.geometry.dispose();
  }
}
