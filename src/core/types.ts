// Shapes of the data that the C++ core (native/src) hands to the page.

export interface LayerNode {
  id: string;
  name: string;
  anonymous?: boolean;
  format?: string;
  muted?: boolean;
  missing?: boolean;
  /** Inside of a .usdz, so it cannot be edited. */
  locked?: boolean;
  offset?: number;
  scale?: number;
  children: LayerNode[];
}

export interface Layers {
  /** Session layer, then root layer, each with its sublayers, strongest first. */
  stack: LayerNode[];
  /** Layers brought in by references, payloads and clips. */
  others: Omit<LayerNode, 'children'>[];
  /** For each layer, the layers it names. */
  uses: Record<string, string[]>;
  mutedIds: string[];
  /** The layer that edits of composed prims go to. */
  target: string;
  /** What can be undone and redone, or "". */
  undo: string;
  redo: string;
  /** Layers with changes that are in no file yet. */
  unsaved: string[];
}

/**
 * A change to a layer. Without a layer, it is about the composed prim and goes
 * to the edit target. Values are written like in a .usda file, but strings,
 * tokens and asset paths go without quotes.
 */
export type Edit =
  | { kind: 'value'; layer: string | null; prim: string; name: string; text: string; time: number }
  /** Removes the key at a time, or the whole property without a time. */
  | { kind: 'removeValue'; layer: string | null; prim: string; name: string; time?: number }
  | { kind: 'metadata'; layer: string | null; prim: string; key: string; text: string }
  | { kind: 'removeMetadata'; layer: string | null; prim: string; key: string }
  | { kind: 'variant'; layer: string | null; prim: string; set: string; name: string }
  | { kind: 'removePrim'; layer: string; prim: string }
  | { kind: 'undo' }
  | { kind: 'redo' };

export interface EditResult {
  ok: boolean;
  error?: string;
  /** A stronger layer that sets the same thing, so that the edit has no effect. */
  winner?: string;
  /** The edit replaces this many keys, from this layer. */
  hiddenSamples?: number;
  hiddenIn?: string;
}

/** What to know about a layer before writing it to its file. */
export interface SaveInfo {
  id: string;
  /** When the file was last changed, as of when it was read. */
  modified?: number;
}

export interface StageInfo {
  root: string;
  upAxis: 'Y' | 'Z';
  metersPerUnit: number;
  hasTime: boolean;
  start: number;
  end: number;
  tcps: number;
  fps: number;
  defaultPrim: string;
  errors: string[];
}

/** One row of the hierarchy: a composed prim, or a prim spec of one layer. */
export interface PrimRow {
  path: string;
  name: string;
  type: string;
  spec: string;
  /** What the row says next to the name: the type, or "def", "over" and so on. */
  label: string;
  tags: ('ref' | 'pay' | 'inst')[];
  kids: boolean;
  inactive?: boolean;
  variant?: boolean;
}
/** Prims, each with the rows directly below it. */
export type Rows = [path: string, rows: PrimRow[]][];

/** What a change to the stage affected. */
export interface Changes {
  /** Prims that changed along with everything below them. */
  resynced: string[];
  /** Prims of which only the properties or metadata changed. */
  changed: string[];
}

export type MetaValue = string | { [key: string]: MetaValue };
/** One entry of a list edit. References and payloads have more than a text. */
export interface ListItem {
  text?: string;
  asset?: string;
  /** The layer that the asset path leads to, if it is loaded. */
  layer?: string;
  path?: string;
  offset?: number;
  scale?: number;
}
/** What a layer does to a list, such as "prepend" these items. */
export type ListEdit = { op: string; items: ListItem[] }[];

export interface Meta {
  key: string;
  value?: MetaValue;
  /** In place of a value. */
  list?: ListEdit;
  /** The strongest layer that sets it, in the composed scene. */
  layer?: string;
  /** Set if the value can be edited. */
  type?: 'bool' | 'string' | 'token' | 'double' | 'int';
  /** Set in the layer that edits go to. */
  own?: boolean;
}

export interface AttrInfo {
  name: string;
  type: string;
  value?: string;
  size?: number;
  source?: 'fallback' | 'default' | 'samples' | 'clips' | 'spline' | 'none';
  authored: boolean;
  samples?: number;
  layer?: string;
  connections?: string[];
  metadata?: Meta[];
  /** The values it can have, for tokens. */
  options?: string[];
  /** Set in the layer that edits go to, and whether with keys. */
  own?: boolean;
  keyed?: boolean;
}
export interface RelInfo { name: string; authored: boolean; layer?: string; targets: string[] }
export interface Opinion { arc: string; layer: string; path: string }

export interface PrimInfo {
  path: string;
  name: string;
  type: string;
  spec: string;
  /** Why edits to this cannot go to the target layer. */
  locked?: string;
  metadata: Meta[];
  attrs: AttrInfo[];
  rels: RelInfo[];
  /** In a layer, those that it selects or defines. */
  variants?: { set: string; selection: string; options: string[] }[];
  // Only for composed prims.
  active?: boolean;
  loaded?: boolean;
  instance?: boolean;
  proxy?: boolean;
  kind?: string;
  visible?: boolean;
  purpose?: string;
  apis?: string[];
  stack?: Opinion[];
}

export interface PropertyInfo {
  name: string;
  value?: string;
  samples?: number;
  times?: number[];
  metadata: Meta[];
  stack: { layer: string; path: string; value?: string; samples?: number; list?: ListEdit }[];
}

export type Vec3 = [number, number, number];

export interface LightInfo {
  type: string;
  color: Vec3;
  intensity: number;
  normalize: boolean;
  radius?: number;
  width?: number;
  height?: number;
  length?: number;
  angle?: number;
  cone?: number;
  softness?: number;
  poleAxis?: 'scene' | 'Y' | 'Z';
  texture?: string;
}
export interface CameraInfo {
  ortho: boolean;
  fov: number;
  aspect: number;
  near: number;
  far: number;
  height: number;
}
export interface ShapeInfo {
  type: string;
  size?: number;
  radius?: number;
  height?: number;
  width?: number;
  length?: number;
  axis?: 'X' | 'Y' | 'Z';
}

export interface SceneItem {
  id: number;
  path: string;
  kind: 'mesh' | 'curves' | 'points' | 'shape' | 'light' | 'camera';
  purpose: 'default' | 'render' | 'proxy' | 'guide';
  visible: boolean;
  moves: boolean;
  deforms: boolean;
  matrix: number[];
  /** The point instancer that draws this item many times. */
  instancer?: string;
  /** Items with the same key share their buffers. */
  geom?: string;
  /** Prims elsewhere that shape the geometry, such as its skeleton. */
  deps?: string[];
  /** Material of the item itself, then one per face subset. */
  materials?: string[];
  doubleSided?: boolean;
  color?: Vec3;
  opacity?: number;
  shape?: ShapeInfo;
  light?: LightInfo;
  camera?: CameraInfo;
}
export interface Scene {
  items: SceneItem[];
  unsupported: { path: string; type: string }[];
}

export interface Geometry {
  id: number;
  position?: Float32Array;
  normal?: Float32Array;
  color?: Float32Array;
  index?: Uint32Array;
  /** Triples: first index, index count, slot in `materials`. */
  groups?: Uint32Array;
  pointSize?: number;
  uvNames?: string[];
  uvs?: Float32Array[];
  shape?: string;
}

export interface Frame {
  moved: Int32Array;
  visible: Uint8Array;
  matrices: Float32Array;
  geometries: Geometry[];
  instances: { id: number; matrices: Float32Array }[];
  dynamic: { id: number; light?: LightInfo; camera?: CameraInfo }[];
}

export interface TextureInput {
  file: string;
  output: string;
  wrapS?: string;
  wrapT?: string;
  sourceColorSpace?: string;
  scale?: number[];
  bias?: number[];
  fallback?: number[];
  uv?: string;
  /** Scale x, scale y, rotation in degrees, translation x, translation y. */
  transform?: number[];
}
export interface MaterialInfo {
  path: string;
  shader: string;
  inputs: Record<string, { value?: number | Vec3; texture?: TextureInput; primvar?: string }>;
}

export interface Diagnostic { level: 'warning' | 'error' | 'fatal'; text: string }

/** Where the files of a scene come from. Paths in USD start with `mount`. */
export type Source =
  | { kind: 'folder'; mount: string; handle: FileSystemDirectoryHandle }
  | { kind: 'files'; mount: string; files: [path: string, file: File][] }
  | { kind: 'url'; mount: string; base: string };

export interface OpenResult {
  ok: boolean;
  /** USD files that the scene names but that could not be found. */
  missing: string[];
  diagnostics: Diagnostic[];
}
