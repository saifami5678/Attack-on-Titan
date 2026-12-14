import {
  DataArrayTexture,
  LinearFilter,
  LinearMipmapLinearFilter,
  RGBAFormat,
  RepeatWrapping,
  SRGBColorSpace,
  UnsignedByteType,
} from 'three';
import { TREE_PICTURES } from '../world/TreeShapes';

export const TREE_PICTURE_SIZE = 512;

async function loadPixels(url: string): Promise<Uint8ClampedArray> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Could not load ${url} (status ${response.status})`);
  const bitmap = await createImageBitmap(await response.blob(), {
    colorSpaceConversion: 'none',
    premultiplyAlpha: 'none',
  });
  const size = TREE_PICTURE_SIZE;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('The browser could not create a canvas for textures');
  context.drawImage(bitmap, 0, 0, size, size);
  bitmap.close();
  return context.getImageData(0, 0, size, size).data;
}

/**
 * Loads the branch, leaf and bark pictures into one layered texture. Alpha holds the
 * outline of leaves, or the depth of cracks in bark.
 */
export async function loadTreeTexture(anisotropy: number): Promise<DataArrayTexture> {
  const base = new URL('assets/textures/trees/', document.baseURI).href;
  const texels = TREE_PICTURE_SIZE * TREE_PICTURE_SIZE;
  const data = new Uint8Array(texels * 4 * TREE_PICTURES.length);
  await Promise.all(
    TREE_PICTURES.map(async (name, layer) => {
      const [colour, shape] = await Promise.all([
        loadPixels(`${base}${name}_colour.jpg`),
        loadPixels(`${base}${name}_shape.png`),
      ]);
      const offset = layer * texels * 4;
      for (let i = 0; i < texels * 4; i += 4) {
        data[offset + i] = colour[i];
        data[offset + i + 1] = colour[i + 1];
        data[offset + i + 2] = colour[i + 2];
        data[offset + i + 3] = shape[i];
      }
    }),
  );
  const texture = new DataArrayTexture(data, TREE_PICTURE_SIZE, TREE_PICTURE_SIZE, TREE_PICTURES.length);
  texture.format = RGBAFormat;
  texture.type = UnsignedByteType;
  texture.colorSpace = SRGBColorSpace;
  texture.wrapS = RepeatWrapping;
  texture.wrapT = RepeatWrapping;
  texture.magFilter = LinearFilter;
  texture.minFilter = LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = anisotropy;
  texture.needsUpdate = true;
  return texture;
}
