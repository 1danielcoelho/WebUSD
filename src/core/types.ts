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
  /** How its times are shifted and stretched in the scene. */
  offset?: number;
  scale?: number;
  /** The part of that which the layer right above it adds. */
  ownOffset?: number;
  ownScale?: number;
  children: LayerNode[];
}

export interface Step {
  id: number;
  label: string;
  /** The layers that it changed. */
  layers: string[];
  undone?: boolean;
  /** Layers whose files have everything up to here. */
  saved: string[];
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
  /** Edits to this prim, and to those below it, go into this variant of it. */
  inVariant?: { prim: string; set: string; name: string };
  /** What can be undone and redone, or "". */
  undo: string;
  redo: string;
  /** Everything that was done, and then what was undone, in the order of doing it. */
  steps: Step[];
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
  /**
   * Metadata of a prim, or of one of its properties. The key "customData:a:b" is an
   * entry of a dictionary. If that is new, it needs a type, such as "string".
   */
  | { kind: 'metadata'; layer: string | null; prim: string; prop?: string; key: string; type?: string; text: string }
  | { kind: 'removeMetadata'; layer: string | null; prim: string; prop?: string; key: string }
  /** Adds an attribute, or a relationship if that is the type. The text is its value, or "". */
  | { kind: 'addProperty'; layer: string | null; prim: string; name: string; type: string; uniform: boolean; text: string }
  | { kind: 'variant'; layer: string | null; prim: string; set: string; name: string }
  /** Adds an empty variant, along with its set if there is none, and selects it. */
  | { kind: 'addVariant'; layer: string | null; prim: string; set: string; name: string }
  /** Adds a key with the value that there is at a time. */
  | { kind: 'key'; layer: string | null; prim: string; name: string; time: number }
  /** Applies an API schema, or takes it away. One of many has a name, as in "CollectionAPI:lights". */
  | { kind: 'schema'; layer: string | null; prim: string; name: string; on: boolean }
  /** Adds a prim below another one, with a number if the name is taken. */
  | { kind: 'addPrim'; layer: string | null; prim: string; name: string; type: string }
  /** Without a layer, renames it everywhere. With one, only in there. */
  | { kind: 'rename'; layer: string | null; prim: string; name: string }
  /** Moves it below another one. The same goes for this and the next. */
  | { kind: 'reparent'; layer: string | null; prim: string; to: string; time: number }
  | { kind: 'delete'; layer: string | null; prim: string }
  /** Adds what was copied last below a prim. */
  | { kind: 'paste'; layer: string | null; prim: string }
  | { kind: 'duplicate'; layer: string | null; prim: string }
  /**
   * These change the list of sublayers of a layer, in which the strongest is 0. The new one
   * has no file until it is saved.
   */
  | { kind: 'newSublayer' | 'addSublayer'; layer: string; index: number; path: string }
  | { kind: 'removeSublayer'; layer: string; index: number }
  | { kind: 'moveSublayer'; layer: string; index: number; to: string; at: number }
  | { kind: 'sublayerTimes'; layer: string; index: number; offset: number; scale: number }
  /** `asset` is a full path, or what USD should look for. `path` is a prim in there. */
  | { kind: 'addReference'; layer: string | null; prim: string; list: ReferenceKind; asset: string; path: string }
  | { kind: 'removeReference'; layer: string | null; prim: string; list: ReferenceKind; op: string; index: number }
  /**
   * Moves, rotates or scales a composed prim, relative to where it was before the
   * gesture. `by` is a vector, an axis with an angle in degrees, or factors.
   * A move is rounded to about `step`. All but the factors are in stage space.
   */
  | { kind: 'transform'; layer: null; prim: string; tool: TransformTool; by: number[]; step: number; time: number }
  /** Sets the whole list of a relationship, or the connections of an attribute. */
  | { kind: 'targets'; layer: string | null; prim: string; name: string; targets: string[] }
  /** Without a material, says that there is none, whatever weaker layers say. */
  | { kind: 'bind'; layer: null; prim: string; material: string; purpose: string }
  /**
   * Moves what one layer says about a composed prim into another one, or copies it. See Sites
   * for where that can be. `items` are ".radius" for a property and "kind" for metadata. With
   * `below`, it is everything about the prim and those below it.
   */
  | { kind: 'send'; prim: string; from: Place; to: Place; items: string[]; below: boolean; keep: boolean }
  /** Puts another layer in the place of a sublayer. */
  | { kind: 'swapSublayer'; layer: string; index: number; path: string }
  /** Repairs all that checking the scene found of one kind. */
  | { kind: 'fix'; name: string }
  /** Makes a whole layer say what the text does. */
  | { kind: 'text'; layer: string; text: string }
  | { kind: 'undo' }
  /** Goes to the state right after a step, or before all of them for 0. */
  | { kind: 'jump'; step: number }
  | { kind: 'redo' };

/** A prim in a layer. */
export interface Place { layer: string; path: string }
/** Where opinions about a composed prim are or could go, strongest first. */
export interface Sites {
  /** Why there are none. */
  why?: string;
  sites: (Place & {
    /** Whether the layer is one of the scene itself. All others are referenced. */
    local: boolean;
    /** It lies inside of a .usdz. */
    locked: boolean;
    /** Whether it says something about prims below this one, or has variants of it. */
    below: boolean;
    items: string[];
  })[];
}

export interface EditResult {
  ok: boolean;
  error?: string;
  /** A stronger layer that sets the same thing, so that the edit has no effect. */
  winner?: string;
  /** The edit replaces this many keys, from this layer. */
  hiddenSamples?: number;
  hiddenIn?: string;
  /** What was set to what, for an edit that does not say so itself. */
  value?: string;
  /** Where the prim is now that it was about: in the scene, and in the layer. */
  prim?: string;
  spec?: string;
  /** All layers that changed, if it was not just the target. */
  layers?: string[];
}

/** The last two lead to a prim of the same scene. */
export type ReferenceKind = 'references' | 'payload' | 'inherits' | 'specializes';
export type TransformTool = 'move' | 'rotate' | 'scale';
/** Where the tools for a prim go. Matrices are from there to the stage. */
export interface GizmoInfo {
  /** Why the prim cannot be moved. Nothing else is set then. */
  locked?: string;
  /** What a rotation goes around. */
  pivot?: Vec3;
  /** The orientation of the prim. */
  axes?: number[];
  /** The space that a scale happens in. */
  scale?: number[];
}

/** What to know about a layer before writing it to its file. */
export interface SaveInfo {
  id: string;
  /** When the file was last changed, as of when it was read. Not set if there was none. */
  modified?: number;
}

/** What came of running a script. */
export interface ScriptResult {
  /** What it printed, in that order. */
  output: [level: 'info' | 'warning' | 'error', text: string][];
  /** Whether it ended with an exception. */
  failed: boolean;
  /** Set if it selected something. */
  selected: string[] | null;
}

/** What came of loading payloads for a while. */
export interface Loaded {
  loaded: string[];
  /** How many are still to be loaded, as far as that is known. */
  left: number;
  /** Bytes that the core uses. */
  memory: number;
}
/** The size of a prim whose payload is not loaded: min and max, in the space of `matrix`. */
export interface UnloadedBox { path: string; matrix: number[]; box: number[] }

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
  /** It has a payload that is not loaded. */
  unloaded?: boolean;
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
  /** Of an entry of a dictionary, this is "customData:a:b". */
  key: string;
  value?: MetaValue;
  /** In place of a value. */
  list?: ListEdit;
  /** The strongest layer that sets it, in the composed scene. */
  layer?: string;
  /** Set if the value can be edited: the type of an attribute, or "raw" for the text in the file. */
  type?: string;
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
export interface RelInfo { name: string; authored: boolean; layer?: string; own?: boolean; targets: string[]; metadata?: Meta[] }
export interface Opinion { arc: string; layer: string; path: string }

/** The references or payloads that one layer gives to a prim. */
export interface References { kind: ReferenceKind; in: string; own: boolean; list: ListEdit }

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
  references: References[];
  /** In a layer, those that it selects or defines. */
  variants?: { set: string; selection: string; options: string[] }[];
  // Only for composed prims.
  active?: boolean;
  loaded?: boolean;
  /** Whether it has payloads, loaded or not. */
  payloads?: boolean;
  instance?: boolean;
  proxy?: boolean;
  kind?: string;
  visible?: boolean;
  purpose?: string;
  apis?: string[];
  /** The bound material and the prim that has the binding, for what can have one. */
  material?: { path?: string; from?: string };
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
  /** The render contexts that its materials have a surface for, such as "mtlx". */
  contexts: string[];
}

export interface Geometry {
  id: number;
  position?: Float32Array;
  normal?: Float32Array;
  color?: Float32Array;
  index?: Uint16Array | Uint32Array;
  /** There was not enough memory for it. */
  failed?: boolean;
  /** Triples: first index, index count, slot in `materials`. */
  groups?: Uint32Array;
  pointSize?: number;
  uvNames?: string[];
  uvs?: Float32Array[];
  shape?: string;
}

/** Where the copies of an item are that a point instancer draws. */
export interface Copies {
  id: number;
  matrices: Float32Array;
  /** Only one of this many is in there, if there are too many. */
  every: number;
}

export interface Frame {
  moved: Int32Array;
  visible: Uint8Array;
  matrices: Float32Array;
  geometries: Geometry[];
  instances: Copies[];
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
  /** What the material really uses. The inputs are always in the words of a UsdPreviewSurface. */
  shader: string;
  /** Whether that is one that can be drawn. */
  drawn: boolean;
  inputs: Record<string, { value?: number | Vec3; texture?: TextureInput; primvar?: string }>;
}

/** The API schemas of a prim. */
export interface Schemas {
  applied: string[];
  /** Those that come with its type. */
  builtIn: string[];
  /** @property many whether it can be applied many times, each with a name.
   *  @property only the types of prims that it is for, if this is none of them. */
  known: { name: string; many?: boolean; only?: string[] }[];
}

/** How many things there are up to each limit, and then how many are above the last one. */
export interface Histogram { limits: number[]; counts: number[] }
/** What a scene is made of. */
export interface Statistics {
  /** All prims, with those inside of instances. */
  prims: number;
  instanceable: number;
  instances: number;
  /** Prims inside of instances. */
  proxies: number;
  prototypes: number;
  inactive: number;
  unloaded: number;
  meshes: number;
  skinnedMeshes: number;
  /** Of all meshes, but without point instancers. */
  faces: number;
  materials: number;
  lights: number;
  pointInstancers: number;
  /** How many copies the point instancers make. */
  points: number;
  /** Whether a point instancer draws others. */
  nested: boolean;
  /** Render contexts of the materials. "" stands for all renderers. */
  contexts: string[];
  types: { type: string; count: number }[];
  meshSizes: Histogram;
  skinnedSizes: Histogram;
  /** Copies by the faces of their prototype. */
  instancedSizes: Histogram;
  depths: Histogram;
  /** The meshes with the most faces, and the point instancers with the most copies. */
  largest: { path: string; count: number }[];
  most: { path: string; count: number }[];
  /** How long it took to count. */
  ms: number;
}

/** What checking the scene has found so far. All but the first two are only there at the end. */
export interface Findings {
  /** How many prims it has looked at, and how many there are. */
  done: number;
  total: number;
  groups?: FindingGroup[];
}
export interface FindingGroup {
  /** The rule of USD that it comes from, such as "usdGeomValidators:StageMetadataChecker". */
  rule: string;
  /** What it found, such as "MissingDefaultPrim". */
  name: string;
  docs: string;
  level: 'error' | 'warning' | 'info';
  count: number;
  /** Not all of them, if there are many. The path is one of a prim or a property. */
  first: { path: string; layer: string; text: string }[];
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
  /** Set if not everything fit into memory. */
  outOfMemory?: boolean;
  /** How many payloads are still to be loaded. See loadMore() in worker.ts. */
  left?: number;
  /** How many were left out, because the user wants it that way. */
  leftOut?: number;
}
