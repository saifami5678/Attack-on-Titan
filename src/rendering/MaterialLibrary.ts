import {
  CompressedArrayTexture,
  LinearFilter,
  LinearMipmapLinearFilter,
  NoColorSpace,
  RGBAFormat,
  RGBA_BPTC_Format,
  RepeatWrapping,
  SRGBColorSpace,
  UnsignedByteType,
  Vector3,
  type CompressedPixelFormat,
  type CompressedTextureMipmap,
} from 'three';
import { download, type Download } from '../storage/Downloads';
import type { UnpackRequest, UnpackResponse } from '../workers/protocol';
import { packedSize } from './Bc7';
import { STRUCTURE_COLOURS } from './StructureMaterial';
import { GROUND_COLOURS, type AverageColour, type MaterialTextures } from './TerrainMaterial';

const SETS = { ground: GROUND_COLOURS, structures: STRUCTURE_COLOURS } as const;
type SetName = keyof typeof SETS;
const KINDS = ['colour', 'detail'] as const;

/** What tools/pack-materials.mjs wrote about its files. */
interface Description {
  fullSize: number;
  baseSize: number;
  sets: Record<SetName, {
    names: string[];
    /** Average linear colour of each material, three numbers each. */
    averages: number[];
    /** Where each picture begins in the two files. */
    places: Record<(typeof KINDS)[number], { sharp: number; base: number }>;
  }>;
  files: Record<'base' | 'sharp', { bytes: number; mark: string }>;
}

export type Materials = Record<SetName, MaterialTextures>;

/** Called while files are downloaded for the first time. */
export type DownloadProgress = (receivedBytes: number, totalBytes: number) => void;

/** Unpacks pictures on another processor thread, for graphics chips that cannot read them packed. */
function unpackElsewhere(request: UnpackRequest): Promise<Uint8Array<ArrayBuffer>> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('../workers/textures.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (event: MessageEvent<UnpackResponse>) => {
      worker.terminate();
      if (event.data.type === 'unpacked') resolve(event.data.pixels);
      else reject(new Error(event.data.message));
    };
    worker.onerror = (event) => {
      worker.terminate();
      reject(new Error(`Unpacking the materials failed: ${event.message || 'unknown reason'}`));
    };
    worker.postMessage(request);
  });
}

/**
 * Loads the photographed materials of the ground and of buildings. They come ready for
 * the graphics chip, in two files: a small one that is always needed, and a larger one
 * that only the sharper graphics settings use.
 */
export class MaterialLibrary {
  private description: Promise<Description> | null = null;

  /** @param chipReadsPacked whether the graphics chip can read BC7 pictures directly */
  constructor(private readonly chipReadsPacked: () => boolean) {}

  private describe(): Promise<Description> {
    this.description ??= fetch(this.address('materials.json')).then(async (response) => {
      if (!response.ok) throw new Error(`Could not load the list of materials (status ${response.status})`);
      return (await response.json()) as Description;
    });
    return this.description;
  }

  private address(file: string): string {
    return new URL(`assets/materials/${file}`, document.baseURI).href;
  }

  /** @param size pixels per side of each material: 512 or 1024 */
  async load(size: number, anisotropy: number, onProgress: DownloadProgress = () => {}): Promise<Materials> {
    const description = await this.describe();
    const packed = this.chipReadsPacked();
    // Unpacking takes long and needs four times the memory, so such computers stay with the small pictures.
    const sharp = packed && size > description.baseSize;
    const names = sharp ? (['base', 'sharp'] as const) : (['base'] as const);
    const total = names.reduce((sum, name) => sum + description.files[name].bytes, 0);
    const received = { base: 0, sharp: 0 };
    const [base, extra] = await Promise.all(
      names.map((name) => {
        const file: Download = { url: this.address(`${name}.bin`), ...description.files[name] };
        return download(file, (bytes) => {
          received[name] = bytes;
          onProgress(received.base + received.sharp, total);
        });
      }),
    );

    const build = async (set: SetName): Promise<MaterialTextures> => {
      const { averages, places, names: layers } = description.sets[set];
      const create = async (kind: (typeof KINDS)[number]): Promise<CompressedArrayTexture> => {
        const levels: CompressedTextureMipmap[] = [];
        if (extra) {
          const bytes = packedSize(description.fullSize) * layers.length;
          levels.push(await this.level(extra.subarray(places[kind].sharp, places[kind].sharp + bytes), description.fullSize, layers.length, packed));
        }
        let at = places[kind].base;
        for (let side = description.baseSize; side >= 1; side /= 2) {
          const bytes = packedSize(side) * layers.length;
          levels.push(await this.level(base.subarray(at, at + bytes), side, layers.length, packed));
          at += bytes;
        }
        return createTexture(levels, layers.length, packed, kind === 'colour', anisotropy);
      };
      return { colour: await create('colour'), detail: await create('detail'), tints: tintsFor(SETS[set], averages) };
    };
    return { ground: await build('ground'), structures: await build('structures') };
  }

  private async level(bytes: Uint8Array<ArrayBuffer>, side: number, layers: number, packed: boolean): Promise<CompressedTextureMipmap> {
    const data = packed ? bytes : await unpackElsewhere({ bytes: bytes.slice(), size: side, layers });
    return { data, width: side, height: side };
  }
}

/** Multipliers that shift each photo to its intended overall colour. */
function tintsFor(colours: readonly AverageColour[], averages: readonly number[]): Vector3[] {
  return colours.map(
    (target, i) =>
      new Vector3(
        target[0] / Math.max(0.005, averages[i * 3]),
        target[1] / Math.max(0.005, averages[i * 3 + 1]),
        target[2] / Math.max(0.005, averages[i * 3 + 2]),
      ),
  );
}

function createTexture(
  levels: CompressedTextureMipmap[],
  layers: number,
  packed: boolean,
  isColour: boolean,
  anisotropy: number,
): CompressedArrayTexture {
  const { width } = levels[0];
  // Three.js also accepts ready-made smaller copies of ordinary, unpacked pictures in this way.
  const format = packed ? RGBA_BPTC_Format : (RGBAFormat as unknown as CompressedPixelFormat);
  const texture = new CompressedArrayTexture(levels, width, width, layers, format, UnsignedByteType);
  texture.colorSpace = isColour ? SRGBColorSpace : NoColorSpace;
  texture.wrapS = RepeatWrapping;
  texture.wrapT = RepeatWrapping;
  texture.magFilter = LinearFilter;
  texture.minFilter = LinearMipmapLinearFilter;
  texture.anisotropy = anisotropy;
  texture.needsUpdate = true;
  // Once the graphics chip has its copy, ours is no longer needed.
  texture.onUpdate = () => {
    texture.mipmaps = [];
    texture.onUpdate = null;
  };
  return texture;
}
