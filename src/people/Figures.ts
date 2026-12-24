import { Vector3 } from 'three';
import type { BodyKind, FigureBody } from './CrowdPoses';
import type { PosesRequest, PosesResponse } from '../workers/protocol';
import type { RestBone } from './HumanSkeleton';
import type { ShapeLevel } from './HumanModel';

/** What a townsperson carries in the hands. */
export type Tool = 'spear' | 'hoe' | null;

/** One of the figures made by tools/build-townspeople.mjs. */
export interface FigureShape {
  name: string;
  height: number;
  elderly: boolean;
  /** A Titan without hair; townspeople always have some. */
  bald: boolean;
  tool: Tool;
  eyes: Vector3;
  bones: RestBone[];
  /** From near to far; every level uses fewer triangles. */
  levels: ShapeLevel[];
  positions: Float32Array;
  /** x, y, z and an unused fourth number per point. */
  normals: Int8Array;
  /**
   * Place in the picture (u, v), what the surface is made of, and how far it turns with the
   * head. A Titan's skin has no place in the picture: instead, how red it is (lips above one
   * half) and how clearly veins show.
   */
  details: Uint16Array;
  joints: Uint8Array;
  shares: Uint8Array;
  triangles: Uint16Array;
}

interface Stored {
  offset: number;
  length: number;
}

export interface FigureFile {
  people: (Omit<FigureShape, 'bald' | 'eyes' | 'bones' | 'positions' | 'normals' | 'details' | 'joints' | 'shares' | 'triangles'> & {
    bald?: boolean;
    eyes: number[];
    bones: { name: string; parent: number; at: number[] }[];
    positions: Stored;
    normals: Stored;
    details: Stored;
    joints: Stored;
    shares: Stored;
    triangles: Stored;
  })[];
}

const FOLDERS: Readonly<Record<BodyKind, string>> = {
  townsperson: 'assets/models/townspeople/',
  titan: 'assets/models/titans/',
};
const FILES: Readonly<Record<BodyKind, string>> = { townsperson: 'townspeople', titan: 'titans' };

export const figureUrl = (file: string, kind: BodyKind = 'townsperson'): string =>
  new URL(`${FOLDERS[kind]}${file}`, document.baseURI).href;

async function fetchOk(url: string): Promise<Response> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Could not load ${url} (${response.status})`);
  return response;
}

/** Loads the shapes of all townspeople, or of all Titans. */
export async function loadFigures(kind: BodyKind = 'townsperson'): Promise<FigureShape[]> {
  const [description, numbers] = await Promise.all([
    fetchOk(figureUrl(`${FILES[kind]}.json`, kind)).then((response) => response.json() as Promise<FigureFile>),
    fetchOk(figureUrl(`${FILES[kind]}.bin`, kind)).then((response) => response.arrayBuffer()),
  ]);
  return readFigures(description, numbers);
}

/** Turns the two files made by tools/build-townspeople.mjs or build-titans.mjs into figures. */
export function readFigures(description: FigureFile, numbers: ArrayBuffer): FigureShape[] {
  const view = <T>(Type: { new (buffer: ArrayBuffer, offset: number, length: number): T }, { offset, length }: Stored): T =>
    new Type(numbers, offset, length);
  return description.people.map((person) => ({
    name: person.name,
    height: person.height,
    elderly: person.elderly,
    bald: person.bald ?? false,
    tool: person.tool,
    levels: person.levels,
    eyes: new Vector3().fromArray(person.eyes),
    bones: person.bones.map(({ name, parent, at }) => ({ name, parent, at: new Vector3().fromArray(at) })),
    positions: view(Float32Array, person.positions),
    normals: view(Int8Array, person.normals),
    details: view(Uint16Array, person.details),
    joints: view(Uint8Array, person.joints),
    shares: view(Uint8Array, person.shares),
    triangles: view(Uint16Array, person.triangles),
  }));
}

/** The figures of the townspeople or the Titans and all their movements, ready to be drawn. */
export interface Townsfolk {
  shapes: FigureShape[];
  /** Every movement of every figure, one figure after the other (see CrowdPoses.ts). */
  poses: Float32Array<ArrayBuffer>;
  /** Metres walked during one round of each figure's walking movement. */
  strides: number[];
  /** The same for running; 0 for Titans, who never run. */
  runStrides: number[];
}

type Baked = Extract<PosesResponse, { type: 'baked' }>;

/** Calculates the movements on another processor thread: it takes a few seconds on a small computer. */
function bakeElsewhere(request: PosesRequest): Promise<Baked> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('../workers/poses.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (event: MessageEvent<PosesResponse>) => {
      worker.terminate();
      if (event.data.type === 'baked') resolve(event.data);
      else reject(new Error(event.data.message));
    };
    worker.onerror = (event) => {
      worker.terminate();
      reject(new Error(`Calculating how people and Titans move failed: ${event.message || 'unknown reason'}`));
    };
    worker.postMessage(request);
  });
}

/** Loads the figures of one kind and calculates all their movements. */
export async function loadTownsfolk(kind: BodyKind = 'townsperson'): Promise<Townsfolk> {
  const shapes = await loadFigures(kind);
  const figures: FigureBody[] = shapes.map(({ bones, eyes, tool, elderly }) => ({
    kind,
    bones: bones.map(({ name, parent, at }) => ({ name, parent, at: at.toArray() })),
    eyes: eyes.toArray(),
    tool,
    elderly,
  }));
  const { rows, strides, runStrides } = await bakeElsewhere({ figures });
  return { shapes, poses: rows, strides, runStrides };
}
