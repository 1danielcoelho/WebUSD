// The 3D view. It knows nothing about the rest of the interface: it is told
// what to show, and reports clicks through the callbacks in its options.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { Fly } from './fly';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { RectAreaLightUniformsLib } from 'three/addons/lights/RectAreaLightUniformsLib.js';
import { usd } from '../core/client';
import { isUnder } from '../core/paths';
import type { CameraInfo, Changes, Copies, Frame, GizmoInfo, LightInfo, Scene, SceneItem, StageInfo, TransformTool, UnloadedBox } from '../core/types';
import { Batch, type Slot } from './batch';
import { Gizmo } from './gizmo';
import { fill, toBufferGeometry } from './geometry';
import { makeLight, powerOf, updateLight } from './lights';
import { Materials } from './materials';

type Drawable = THREE.Mesh | THREE.LineSegments | THREE.Points;
interface Entry {
  item: SceneItem;
  /** What draws it. Either this, */
  object?: THREE.Object3D;
  /** or this, together with others. */
  slot?: Slot<Entry>;
  faded?: boolean;
  material?: THREE.Material | THREE.Material[];
  /** Of an item that a point instancer draws. */
  copies?: Copies;
}

export interface ViewportOptions {
  onPick(path: string | null): void;
  /** The user moved the view while looking through a scene camera. */
  onLeaveCamera(): void;
  onProgress(done: number, total: number): void;
  /** The selected prim is being moved. The picture already shows it. See Edit for `by`. */
  onDrag(tool: TransformTool, by: number[], step: number): void;
  /** The user let go. The picture stays as it is until endDrag(). */
  onDrop(cancelled: boolean): void;
  /** Whether some materials still wait for their textures or shaders. */
  onDressing(waiting: boolean): void;
  /** Not everything can be drawn as it is. */
  onLimit(what: string, prim?: string): void;
  /** The speed compared to the start, while the user flies around. Null once that is over. */
  onFly(speed: number | null): void;
  /** Something about the materials changed, such as a texture not being found. */
  onMaterials(materials: Materials): void;
}

const ACCENT = 0xffc24d;
const isDrawable = (o?: THREE.Object3D): o is Drawable =>
  o instanceof THREE.Mesh || o instanceof THREE.LineSegments || o instanceof THREE.Points;

const isDrawn = (e: Entry) => !!(e.object || e.slot);
/** Copies of a scene graph instance have their geometry elsewhere. */
const isCopy = ({ geom, path, instancer, moves, deforms, kind }: SceneItem) =>
  !!geom && geom !== path && !instancer && !moves && !deforms && (kind === 'mesh' || kind === 'shape');
const bytesOf = ({ attributes, index }: THREE.BufferGeometry) =>
  Object.values(attributes).reduce((n, a) => n + a.array.byteLength, index?.array.byteLength ?? 0);
const isMirrored = (item: SceneItem) => new THREE.Matrix4().fromArray(item.matrix).determinant() < 0;

type Material = THREE.Material | THREE.Material[];
const isSolid = ({ kind }: SceneItem) => kind === 'mesh' || kind === 'shape';
function makeMesh(item: { instancer?: unknown }, geometry: THREE.BufferGeometry, material: Material) {
  const mesh = item.instancer ? new THREE.InstancedMesh(geometry, material, 0) : new THREE.Mesh(geometry, material);
  mesh.castShadow = mesh.receiveShadow = true;
  return mesh;
}
/** Everything that needs a shader of its own. */
const lookOf = (object: THREE.Mesh, material: Material) =>
  [object instanceof THREE.InstancedMesh, ...[material].flat().map((m) => m.id)].join();

/** Tells items apart, also across changes to the stage. */
const keyOf = (i: SceneItem) => `${i.path}|${i.instancer ?? ''}`;

/** The corners of a box, in pairs for each of its edges. */
const EDGES = [0, 1, 2].flatMap((axis) => [[0, 0], [0, 1], [1, 0], [1, 1]].flatMap(([a, b]) => [0, 1].map((c) => {
  const p = [a, b];
  p.splice(axis, 0, c);
  return p;
})));

const CAMERA = 0x8ea6c4;
const lines = (...points: number[][]) => new THREE.BufferGeometry()
  .setAttribute('position', new THREE.Float32BufferAttribute(points.flat(), 3));
const corners = (z: number) => [[-1, -1, z], [1, -1, z], [1, 1, z], [-1, 1, z]];
const ring = (p: number[][]) => p.flatMap((a, i) => [a, p[(i + 1) % p.length]]);
/** A triangle that shows which side of a camera is up. */
const UP = ring([[-0.4, 1.1, -1], [0.4, 1.1, -1], [0, 1.6, -1]]);
// What a camera sees: up to one unit away, and one unit to each side.
const PERSPECTIVE = lines(...ring(corners(-1)), ...corners(-1).flatMap((p) => [[0, 0, 0], p]), ...UP);
const PARALLEL = lines(...ring(corners(0)), ...ring(corners(-1)),
  ...corners(0).flatMap(([x, y]) => [[x, y, 0], [x, y, -1]]), ...UP);

/** How many new shapes a change may bring for them to be there right away. */
const AT_ONCE = 200;
/** As many as in usdview. */
const MOST_LIGHTS = 16;
/** Bytes of geometry to ask for at once. */
const PIECE = 32e6;

export class Viewport {
  materials: Materials | null = null;

  private renderer = new THREE.WebGLRenderer({ antialias: true });
  private scene = new THREE.Scene();
  /** Holds the stage, turned so that its up axis points up. */
  private root = new THREE.Group();
  private camera = new THREE.PerspectiveCamera(40, 1, 0.1, 1000);
  private controls: OrbitControls;
  private gizmo: Gizmo;
  private fly: Fly;
  /** A drag of the selected prim: how far it went, and from where each object. */
  private drag: { delta: THREE.Matrix4; from: Map<string, THREE.Matrix4> } | null = null;
  private entries: Entry[] = [];
  /** By geometry, material and purpose. */
  private batches = new Map<string, Batch<Entry>>();
  private geometries = new Map<string, THREE.BufferGeometry>();
  /** Entries that wait for their geometry, by its name. */
  private awaited = new Map<string, Entry[]>();
  private arriving: Promise<void> | null = null;
  private held = false;
  /** Whether to keep everything in view while more of it arrives. */
  private follow = false;
  /** What there is to look at, and what is around that, such as a sky. */
  private bounds = new THREE.Box3();
  private reach = new THREE.Box3();
  /** Stands for what is not loaded. */
  private boxes: UnloadedBox[] = [];
  private boxLines = new THREE.LineSegments(new THREE.BufferGeometry(),
    new THREE.LineBasicMaterial({ color: 0x5f7489, transparent: true, opacity: 0.6, toneMapped: false }));
  private purposes = new Set<string>(['default', 'proxy']);
  private selected: string | null = null;
  private selection = new THREE.Box3Helper(new THREE.Box3(), ACCENT);
  private ghosted: Set<string> | null = null;
  /** Stands in for materials whose textures or shaders are not there yet. */
  private clay = new THREE.MeshMatcapMaterial({ side: THREE.DoubleSide, color: 0xa0a4aa });
  /** What can be drawn without holding up the page. See `lookOf`. */
  private ready = new Set<string>();
  /** What wears clay until then. */
  private undressed = new Map<string, THREE.Mesh[]>();
  /** Resolves when the light of the dome is there. */
  private lit: Promise<unknown> = Promise.resolve();
  private lighting = '';
  /** Whether to keep the picture as it is for now. */
  private paused = false;
  /** Until when a new scene may take to be complete before it is shown as far as it is. */
  private patience = 0;
  private ghost = new THREE.MeshBasicMaterial({
    color: 0x9aa3ad, transparent: true, opacity: 0.07, depthWrite: false,
  });
  private grid: THREE.GridHelper | null = null;
  private showGrid = true;
  private showFrustums = true;
  private through: Entry | null = null;
  private headlight = new THREE.DirectionalLight(0xffffff, 2);
  private studio: THREE.Texture;
  private pmrem: THREE.PMREMGenerator;
  private dome: THREE.WebGLRenderTarget | null = null;
  /** Describes the dome light in use, to not build the same one twice. */
  private domeKey = '';
  private sceneLights = true;
  private dirty = true;
  /** Whether something arrived since it was last drawn, and when that was. */
  private stale = false;
  /** Whether anything but the view is new. */
  private changed = true;
  /** Size of the geometry that was loaded so far. */
  bytes = 0;
  /** How many were drawn the last time, with all copies and shadows. */
  get triangles() { return this.renderer.info.render.triangles; }
  private drawn = 0;
  /** Counts up with every load, so that late results of older ones are dropped. */
  private epoch = 0;

  constructor(private host: HTMLElement, private options: ViewportOptions) {
    const { renderer, scene } = this;
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    renderer.toneMapping = THREE.NeutralToneMapping;
    renderer.shadowMap.enabled = true;
    // Shadows do not depend on where they are seen from. See invalidate().
    renderer.shadowMap.autoUpdate = false;
    scene.matrixAutoUpdate = this.root.matrixAutoUpdate = false;
    host.append(renderer.domElement);
    RectAreaLightUniformsLib.init();
    this.pmrem = new THREE.PMREMGenerator(renderer);
    this.studio = this.pmrem.fromScene(new RoomEnvironment(), 0.04).texture;

    scene.background = new THREE.Color(0x24272b);
    this.camera.position.set(4, 3, 6);
    this.camera.add(this.headlight, this.headlight.target);
    this.headlight.position.set(0.6, 0.8, 1);
    this.headlight.target.position.set(0, 0, -1);
    // Drawn last and over everything.
    Object.assign(this.selection.material, { depthTest: false, transparent: true });
    this.selection.renderOrder = 1;
    this.selection.visible = false;
    this.boxLines.frustumCulled = false;
    this.root.add(this.boxLines);
    scene.add(this.root, this.camera, this.selection);

    this.controls = new OrbitControls(this.camera, renderer.domElement);
    this.controls.addEventListener('change', () => { this.dirty = true; });
    // The right button is for flying.
    this.controls.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.PAN, RIGHT: null };
    this.fly = new Fly(this.camera, renderer.domElement, {
      onMove: (ahead) => {
        this.follow = false;
        this.leaveCamera();
        // Stays as far away as it was, to orbit around later.
        const distance = this.controls.getDistance();
        this.controls.target.copy(this.camera.position).addScaledVector(ahead, distance);
        this.dirty = true;
      },
      pace: () => this.controls.getDistance() / 2,
      onSpeed: (speed) => {
        if (speed === null) this.controls.enabled = true;
        options.onFly(speed);
      },
    });
    this.gizmo = new Gizmo(this.camera, renderer.domElement, scene, this.root, {
      onGrab: () => this.startDrag(),
      onDrag: (tool, by, delta, step) => {
        this.drag?.delta.copy(delta);
        this.updateSelection();
        options.onDrag(tool, by, step);
      },
      onDrop: (cancelled) => {
        this.gizmo.enabled = false;
        options.onDrop(cancelled);
      },
      onChange: () => this.invalidate(),
    });
    this.listen();
    new ResizeObserver(() => this.resize()).observe(host);
    this.setGrid(1);
    renderer.setAnimationLoop(() => {
      // Not every bit that arrives is worth the time, which loading needs as well.
      if (this.paused || (performance.now() < this.patience && (this.awaited.size || this.undressed.size))) return;
      if (this.dirty || (this.stale && performance.now() - this.drawn > 300)) this.draw();
    });
  }

  /** Draws again, because something other than the view has changed. */
  invalidate() { this.dirty = this.changed = true; }

  // -------------------------------------------------------------- loading

  clear() {
    ++this.epoch;
    this.entries.forEach((e) => this.remove(e));
    for (const b of this.batches.values()) b.dispose();
    this.batches.clear();
    this.ready.clear();
    if (this.undressed.size) this.options.onDressing(false);
    this.undressed.clear();
    this.paused = false;
    this.lit = Promise.resolve();
    for (const g of this.geometries.values()) g.dispose();
    this.geometries.clear();
    this.bytes = 0;
    this.entries = [];
    this.awaited.clear();
    this.setBoxes([]);
    this.materials?.dispose();
    this.dome?.dispose();
    this.dome = null;
    this.domeKey = '';
    this.through = null;
    this.scene.background = new THREE.Color(0x24272b);
    this.bounds.makeEmpty();
    this.reach.makeEmpty();
    this.selection.visible = false;
    this.controls.enabled = true;
    this.invalidate();
  }

  private turn(stage: StageInfo) {
    this.root.rotation.x = stage.upAxis === 'Z' ? -Math.PI / 2 : 0;
    this.root.updateMatrix();
    this.root.updateMatrixWorld(true);
  }

  private remove({ object, slot }: Entry) {
    slot?.batch.remove(slot.index);
    if (object instanceof THREE.DirectionalLight) object.target.removeFromParent();
    object?.removeFromParent();
    if (object instanceof THREE.InstancedMesh) object.dispose();
    if (isDrawable(object) && !(object instanceof THREE.Mesh))
      (object.material as THREE.Material).dispose();
  }

  /** Shows a new scene. Its geometry arrives piece by piece. */
  load(scene: Scene, stage: StageInfo, time: number) {
    this.clear();
    this.turn(stage);
    const materials = new Materials(time, () => {
      this.invalidate();
      this.options.onMaterials(materials);
    },
      this.renderer.capabilities.getMaxAnisotropy());
    this.materials = materials;
    this.choosePurposes(scene);
    this.follow = true;
    this.patience = performance.now() + 1200;
    this.add(scene, stage);
  }

  /** Like usdview, shows proxies. Without any, falls back to what is rendered. */
  private choosePurposes(scene: Scene) {
    const has = (p: string) => scene.items.some((i) => i.purpose === p);
    this.purposes = new Set(has('render') && !has('proxy')
      ? ['default', 'render'] : ['default', 'proxy']);
  }

  /** Adds items to the scene, whose ids follow those of the ones that are there. */
  add(scene: Scene, stage: StageInfo) {
    const added = scene.items.map((item): Entry => ({ item }));
    const hadLights = this.hasLights;
    for (const e of added) this.entries.push(e);
    for (const e of added) this.addUnshaped(e);
    if (!hadLights || added.some((e) => e.item.kind === 'light')) this.updateLighting(stage);
    this.expect(added);
    void this.placeCopies(added);
  }

  /** Makes entries wait for their geometry, unless that is there already. */
  private expect(entries: Entry[]) {
    for (const e of entries) {
      const name = e.item.geom;
      // What is not shown would only take memory. See setPurpose().
      if (!name || isDrawn(e) || !this.purposes.has(e.item.purpose)) continue;
      const there = this.geometries.get(name);
      if (there) this.appear(e, there);
      else if (this.awaited.has(name)) this.awaited.get(name)!.push(e);
      else this.awaited.set(name, [e]);
    }
    this.receive();
  }

  /** Asks for the geometry that is awaited, bit by bit. */
  private receive() {
    this.arriving ??= this.fetchAwaited().finally(() => { this.arriving = null; });
  }
  private async fetchAwaited() {
    const epoch = this.epoch;
    let done = 0, framed = 0;
    this.options.onProgress(done, this.awaited.size);
    while (this.awaited.size && !this.held) {
      const batch: [string, Entry[]][] = [];
      for (const some of this.awaited) if (batch.push(some) >= 48) break;
      const buffers = await usd.geometry(batch.map(([, list]) => list[0].item.id), PIECE);
      if (epoch !== this.epoch) return;
      buffers.forEach((g, i) => {
        const [name, list] = batch[i];
        const geometry = toBufferGeometry(g);
        if (g.failed) this.options.onLimit('Not drawn, because there is no memory left for it', list[0].item.path);
        this.bytes += bytesOf(geometry);
        this.geometries.set(name, geometry);
        this.awaited.delete(name);
        for (const entry of list) this.appear(entry, geometry);
      });
      done += buffers.length;
      this.options.onProgress(done, done + this.awaited.size);
      if (this.follow && performance.now() > framed) {
        const start = performance.now();
        this.fit();
        // Not all the time, as that takes long with a lot of things.
        const end = performance.now();
        framed = end + Math.max(400, 10 * (end - start));
      }
      this.stale = true;
    }
    if (this.held) return;
    this.refresh();
    if (this.follow) this.fit();
  }
  /** Stops asking for geometry, before the stage changes and the ids with it. */
  async hold() {
    this.held = true;
    await this.arriving;
  }
  /** Goes on with it. */
  release() {
    this.held = false;
    if (this.awaited.size) this.receive();
    void this.placeCopies(this.entries.filter((e) => !e.copies));
  }
  /** Resolves when all geometry is there. */
  async settled() {
    while (this.awaited.size && !this.held) await this.arriving;
  }

  /** Asks for the places of what point instancers draw. */
  private async placeCopies(entries: Entry[]) {
    const epoch = this.epoch;
    const ids = entries.filter((e) => e.item.instancer).map((e) => e.item.id);
    for (let i = 0; i < ids.length; i += 200) {
      const copies = await usd.instances(ids.slice(i, i + 200));
      if (epoch !== this.epoch) return;
      for (const c of copies) this.setCopies(this.entries[c.id], c);
      this.invalidate();
      if (this.held) return;
    }
  }
  private setCopies(entry: Entry, copies: Copies) {
    entry.copies = copies;
    if (copies.every > 1) this.options.onLimit(`Only one of every ${copies.every} copies is drawn`, entry.item.instancer);
    const mesh = entry.object;
    if (!(mesh instanceof THREE.InstancedMesh)) return;
    const { matrices } = copies, n = matrices.length / 16;
    if (mesh.instanceMatrix.count < n)
      mesh.instanceMatrix = new THREE.InstancedBufferAttribute(new Float32Array(n * 16), 16);
    const local = new THREE.Matrix4().fromArray(entry.item.matrix), m = new THREE.Matrix4();
    for (let i = 0; i < n; ++i) mesh.setMatrixAt(i, m.fromArray(matrices, i * 16).multiply(local));
    mesh.count = n;
    mesh.instanceMatrix.needsUpdate = true;
    mesh.boundingBox = mesh.boundingSphere = null;
  }

  /** Draws boxes in place of what is not loaded. */
  setBoxes(boxes: UnloadedBox[]) {
    this.boxes = boxes;
    const at = new Float32Array(boxes.length * EDGES.length * 3), p = new THREE.Vector3(), m = new THREE.Matrix4();
    let n = 0;
    for (const { matrix, box } of boxes) {
      m.fromArray(matrix);
      for (const [x, y, z] of EDGES) {
        p.set(box[x ? 3 : 0], box[y ? 4 : 1], box[z ? 5 : 2]).applyMatrix4(m).toArray(at, n);
        n += 3;
      }
    }
    this.boxLines.geometry.dispose();
    this.boxLines.geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(at, 3));
    this.boxLines.visible = !!boxes.length;
    if (this.follow && boxes.length) this.fit();
    this.invalidate();
  }

  /**
   * Gets ready to show the scene after a change to the stage. Everything that
   * did not change is kept. The picture stays as it is until the returned
   * function is called, and is complete right after.
   * @param reread whether materials have to be read again, or their textures as well.
   */
  async prepare(scene: Scene, stage: StageInfo, changes: Changes,
    reread?: 'materials' | 'files'): Promise<() => void> {
    const epoch = this.epoch;
    const materials = this.materials!;
    const dirty = (p: string) =>
      changes.resynced.some((r) => isUnder(p, r) || isUnder(r, p)) ||
      changes.changed.some((c) => isUnder(c, p));
    const reshaped = (i: SceneItem) => dirty(i.geom!) || !!i.deps?.some(dirty);
    // The rest of an item can be updated in place.
    const look = (i: SceneItem) =>
      JSON.stringify({ ...i, id: 0, matrix: 0, visible: 0, moves: 0, deforms: 0, camera: 0 });
    const old = new Map(this.entries.map((e) => [keyOf(e.item), e]));
    const releaseMaterials = materials.forget(reread ? () => true : dirty, reread === 'files');

    const kept = new Set<Entry>();
    const geometries = new Map<string, THREE.BufferGeometry>();
    const wanted = new Map<string, number>();
    const fresh = new Map<string, number>();
    for (const item of scene.items) {
      if (!item.geom || !this.purposes.has(item.purpose) || geometries.has(item.geom) || wanted.has(item.geom) || fresh.has(item.geom)) continue;
      const had = this.geometries.get(item.geom);
      if (had && !reshaped(item)) geometries.set(item.geom, had);
      else if (!had) fresh.set(item.geom, item.id);
      else wanted.set(item.geom, item.id);
    }
    // What is new comes along, unless that is a lot or more is on its way anyway.
    if (fresh.size <= AT_ONCE && !this.awaited.size) for (const [name, id] of fresh) wanted.set(name, id);
    const entries = scene.items.map((item): Entry => {
      const was = old.get(keyOf(item));
      if (!was || !isDrawn(was) || kept.has(was) || look(was.item) !== look(item)) return { item };
      if (was.slot && (!isCopy(item) || isMirrored(was.item) !== isMirrored(item))) return { item };
      if (item.geom && (!geometries.has(item.geom) || item.materials?.some((m) => m && (reread || dirty(m))))) return { item };
      kept.add(was);
      const moved = item.instancer && (dirty(item.instancer) || dirty(item.path));
      return { item, object: was.object, slot: was.slot, faded: was.faded, material: was.material, copies: moved ? undefined : was.copies };
    });

    const names = [...wanted.keys()], ids = [...wanted.values()];
    for (let i = 0; i < ids.length;) {
      const buffers = await usd.geometry(ids.slice(i, i + 48), PIECE);
      for (const g of buffers) geometries.set(names[i++], toBufferGeometry(g));
    }
    for (const e of entries) {
      const geometry = e.item.geom && geometries.get(e.item.geom);
      if (!isDrawn(e) && geometry) this.shade(e, geometry);
    }
    const [copies] = await Promise.all([
      usd.instances(entries.filter((e) => e.item.instancer && !e.copies).map((e) => e.item.id)), materials.ready()]);
    await this.compile(entries.filter((e) => !isDrawn(e) && isSolid(e.item) && e.material && geometries.has(e.item.geom!))
      .map((e) => makeMesh(e.item, geometries.get(e.item.geom!)!, e.material!)));

    return () => {
      if (epoch !== this.epoch) return;
      const through = this.through?.item.path;
      this.turn(stage);
      for (const e of this.entries) if (!kept.has(e)) this.remove(e);
      for (const e of entries) if (e.slot) e.slot.batch.owners[e.slot.index] = e;
      for (const [key, b] of this.batches) {
        if (!b.isEmpty) continue;
        b.dispose();
        this.batches.delete(key);
      }
      const used = new Set(geometries.values());
      for (const g of this.geometries.values()) if (!used.has(g)) g.dispose();
      releaseMaterials();
      this.entries = entries;
      this.geometries = geometries;
      this.bytes = 0;
      for (const g of geometries.values()) this.bytes += bytesOf(g);
      this.awaited.clear();
      this.expect(entries);
      for (const e of entries) {
        if (!e.object && !e.item.geom) this.addUnshaped(e);
        else if (isDrawn(e)) {
          if (e.object) e.object.userData.entry = e;
          this.place(e);
          this.show(e);
        }
      }
      if (through) {
        this.through = entries.find((e) => e.item.path === through) ?? null;
        if (!this.through) this.options.onLeaveCamera();
      }
      if (reread === 'files') this.domeKey = '';
      this.updateLighting(stage);
      for (const c of copies) this.setCopies(entries[c.id], c);
      this.refresh();
      if (this.through) this.lookThrough(this.through);
    };
  }

  /** Decides on the material of an item, which may still have to load its textures. */
  private shade(entry: Entry, geometry: THREE.BufferGeometry) {
    const { item } = entry;
    const hasColors = !!geometry.getAttribute('color');
    const color = new THREE.Color(...(item.color ?? [0.7, 0.7, 0.7]));
    if (item.kind === 'curves') entry.material = new THREE.LineBasicMaterial({ color });
    else if (item.kind === 'points') {
      entry.material = new THREE.PointsMaterial({
        color: hasColors ? 0xffffff : color, vertexColors: hasColors,
        size: geometry.userData.pointSize ?? 2, sizeAttenuation: !!geometry.userData.pointSize,
      });
    } else {
      const slots = item.materials ?? [''];
      const make = (path: string) =>
        this.materials!.get(item, path, geometry.userData.uvNames, hasColors);
      // Faces outside of every subset use the mesh's own material, slot 0.
      entry.material = slots.length > 1 ? slots.map((p) => make(p || slots[0])) : make(slots[0]);
    }
    return entry.material;
  }

  /** Adds an item whose geometry is there. */
  private appear(entry: Entry, geometry: THREE.BufferGeometry) {
    const { item } = entry;
    const material = entry.material ?? this.shade(entry, geometry);
    if (isCopy(item)) {
      const mirrored = isMirrored(item);
      const key = [geometry.id, [material].flat().map((m) => m.id), item.purpose, mirrored].join();
      let batch = this.batches.get(key);
      if (!batch) {
        this.batches.set(key, batch = new Batch(this.root, geometry, material, this.ghost, mirrored));
        this.dress(batch.object, material);
      }
      entry.slot = batch.add(entry);
    } else {
      const object = entry.object = item.kind === 'curves' ? new THREE.LineSegments(geometry, material)
        : item.kind === 'points' ? new THREE.Points(geometry, material)
        : makeMesh(item, geometry, material);
      if (object instanceof THREE.Mesh) this.dress(object, material);
      object.matrixAutoUpdate = false;
      object.userData.entry = entry;
      this.root.add(object);
      if (entry.copies) this.setCopies(entry, entry.copies);
    }
    if (this.ghosted) this.applyGhost(entry);
    this.place(entry);
    this.show(entry);
  }

  /** Puts a material on an object, as soon as that can be drawn. */
  private dress(object: THREE.Mesh, material: Material) {
    const look = lookOf(object, material);
    if (this.ready.has(look)) {
      object.material = material;
      return;
    }
    object.material = Array.isArray(material) ? material.map(() => this.clay) : this.clay;
    const waiting = this.undressed.get(look);
    if (waiting) waiting.push(object);
    else {
      this.undressed.set(look, [object]);
      if (this.undressed.size === 1) this.options.onDressing(true);
      void this.finish(look, makeMesh({ instancer: object instanceof THREE.InstancedMesh }, object.geometry, material));
    }
  }
  private async finish(look: string, sample: THREE.Mesh) {
    const epoch = this.epoch;
    await Promise.all([this.lit, ...[sample.material].flat().map((m) => this.materials!.settled(m))]);
    if (epoch !== this.epoch) return;
    await this.compile([sample]);
    if (epoch !== this.epoch) return;
    for (const object of this.undressed.get(look) ?? [])
      if (!object.userData.ghost) object.material = sample.material;
    this.undressed.delete(look);
    this.stale = true;
    if (this.undressed.size) return;
    this.options.onDressing(false);
    this.invalidate();
  }
  /** Gets the shaders for some objects, which takes the browser seconds, without holding up the page. */
  private async compile(samples: THREE.Mesh[]) {
    const looks = new Map(samples.map((o) => [lookOf(o, o.material), o]));
    for (const look of looks.keys()) if (this.ready.has(look)) looks.delete(look);
    if (!looks.size) return;
    const epoch = this.epoch;
    const all = new THREE.Object3D();
    all.children = [...looks.values()];
    await this.renderer.compileAsync(all, this.camera, this.scene);
    if (epoch === this.epoch) for (const look of looks.keys()) this.ready.add(look);
  }
  /** Another number of lights needs other shaders. */
  private async relight() {
    const counts: Record<string, number> = {};
    this.scene.traverseVisible((o) => { if (o instanceof THREE.Light) counts[o.type] = (counts[o.type] ?? 0) + 1; });
    const lighting = JSON.stringify([counts, (this.scene.environment?.image as { height?: number } | null)?.height]);
    if (lighting === this.lighting) return;
    this.lighting = lighting;
    if (!this.ready.size) return;
    const worn = this.root.children.filter((o): o is THREE.Mesh => o instanceof THREE.Mesh && this.ready.has(lookOf(o, o.material)));
    this.ready.clear();
    this.paused = true;
    await this.compile(worn);
    if (lighting === this.lighting) this.paused = false;
  }

  /** Puts an item where it belongs, or somewhere else for now. */
  private place(entry: Entry, matrix?: THREE.Matrix4) {
    const { object, slot, item } = entry;
    if (slot) {
      const shown = item.visible;
      slot.batch.place(slot.index, shown ? matrix ?? new THREE.Matrix4().fromArray(item.matrix) : null, !!entry.faded);
    } else if (object && !(object instanceof THREE.DirectionalLight)) {
      if (matrix) object.matrix.copy(matrix);
      else if (item.instancer) object.matrix.identity(); // each copy has a matrix of its own
      else object.matrix.fromArray(item.matrix);
      object.matrixWorldNeedsUpdate = true;
    }
  }

  /** Adds what is not made of geometry: lights and cameras. */
  private addUnshaped(entry: Entry) {
    if (entry.item.kind === 'light') this.addLight(entry);
    if (entry.item.kind !== 'camera') return;
    entry.object = new THREE.LineSegments(PERSPECTIVE,
      new THREE.LineBasicMaterial({ transparent: true, toneMapped: false }));
    entry.object.matrixAutoUpdate = false;
    entry.object.userData.entry = entry;
    this.root.add(entry.object);
  }

  /** Puts a frustum at each camera, of a size that suits the scene. */
  private placeCameras() {
    const depth = 0.08 * (this.bounds.isEmpty() ? 10 : this.bounds.getSize(new THREE.Vector3()).length());
    const x = new THREE.Vector3(), y = new THREE.Vector3(), z = new THREE.Vector3();
    for (const entry of this.entries) {
      const { item: { camera, matrix, path }, object } = entry;
      if (!camera || !(object instanceof THREE.LineSegments)) continue;
      const high = camera.ortho ? camera.height / 2 : depth * Math.tan(camera.fov * Math.PI / 360);
      const m = object.matrix.fromArray(matrix);
      const at = new THREE.Vector3().setFromMatrixPosition(m);
      m.extractBasis(x, y, z);
      m.makeBasis(x.setLength(high * camera.aspect), y.setLength(high), z.setLength(depth)).setPosition(at);
      object.matrixWorldNeedsUpdate = true;
      object.geometry = camera.ortho ? PARALLEL : PERSPECTIVE;
      const material = object.material as THREE.LineBasicMaterial;
      const chosen = !!this.selected && isUnder(path, this.selected);
      material.color.set(chosen ? ACCENT : CAMERA);
      const kept = chosen || this.isKept(path);
      material.opacity = kept ? 1 : 0.2;
      object.userData.ghost = !kept;
      this.show(entry);
    }
  }

  setFrustumsVisible(on: boolean) {
    this.showFrustums = on;
    this.placeCameras();
    this.updateSelection();
    this.invalidate();
  }

  // -------------------------------------------------------------- lights

  private addLight(entry: Entry) {
    const light = makeLight(entry.item.light!);
    if (!light) return;
    entry.object = light;
    updateLight(light, entry.item.light!);
    if (light instanceof THREE.DirectionalLight) {
      light.castShadow = true;
      light.shadow.mapSize.set(2048, 2048);
      this.scene.add(light, light.target);
    } else {
      light.matrixAutoUpdate = false;
      light.matrix.fromArray(entry.item.matrix);
      this.root.add(light);
    }
  }

  /** Points a sun at the scene from outside of it, so its shadows cover it. */
  private aimSuns() {
    const sphere = this.bounds.getBoundingSphere(new THREE.Sphere());
    const radius = Math.max(sphere.radius, 1e-3);
    for (const { object: light, item } of this.entries) {
      if (!(light instanceof THREE.DirectionalLight)) continue;
      const world = new THREE.Matrix4().fromArray(item.matrix).premultiply(this.root.matrixWorld);
      const direction = new THREE.Vector3(0, 0, -1).transformDirection(world);
      light.target.position.copy(sphere.center);
      light.position.copy(sphere.center).addScaledVector(direction, -2 * radius);
      const cam = light.shadow.camera;
      cam.left = cam.bottom = -radius;
      cam.right = cam.top = radius;
      cam.near = radius * 0.5;
      cam.far = radius * 3.5;
      cam.updateProjectionMatrix();
      light.shadow.normalBias = radius * 0.003;
    }
  }

  setSceneLights(on: boolean, stage: StageInfo) {
    this.sceneLights = on;
    this.updateLighting(stage);
  }

  get hasLights() { return this.entries.some((e) => e.item.kind === 'light'); }

  private updateLighting(stage: StageInfo) {
    const own = this.sceneLights && this.hasLights;
    this.headlight.visible = !own;
    const lights = this.entries.filter((e) => e.item.kind === 'light' && e.object);
    const on = lights.filter((e) => own && e.item.visible);
    // Every pixel pays for each of them.
    const strongest = new Set(on.length <= MOST_LIGHTS ? on
      : on.sort((a, b) => powerOf(b.object!) - powerOf(a.object!)).slice(0, MOST_LIGHTS));
    if (on.length > MOST_LIGHTS) this.options.onLimit(`Only the ${MOST_LIGHTS} strongest lights are used, out of ${on.length}`);
    for (const e of lights) e.object!.visible = strongest.has(e);
    const dome = own && this.entries.find((e) =>
      e.item.light?.type.startsWith('DomeLight') && e.item.visible);
    const key = dome ? JSON.stringify([dome.item.light, stage.upAxis,
      dome.item.matrix.map((x) => x.toFixed(4))]) : '';
    // A dome replaces the last one when it is ready, so that it does not flash.
    if (key && key === this.domeKey) {
      void this.lit.then(() => this.relight());
      return this.invalidate();
    }
    this.domeKey = key;
    if (dome) this.lit = this.setDome(dome, stage).then(() => this.relight());
    else {
      this.scene.environment = own ? null : this.studio;
      this.scene.environmentIntensity = own ? 1 : 0.6;
      this.scene.environmentRotation.set(0, 0, 0);
      this.scene.background = new THREE.Color(0x24272b);
    }
    if (!dome) void this.relight();
    this.invalidate();
  }

  private async setDome(entry: Entry, stage: StageInfo) {
    const info = entry.item.light!;
    const epoch = this.epoch, key = this.domeKey;
    let map = info.texture ? await this.materials!.image(info.texture) : null;
    if (epoch !== this.epoch || key !== this.domeKey) return;
    const textured = !!map;
    if (!map) {
      map = new THREE.DataTexture(new Float32Array(32).fill(1), 4, 2,
        THREE.RGBAFormat, THREE.FloatType);
      map.needsUpdate = true;
    } else if (map.type === THREE.UnsignedByteType) {
      map.colorSpace = THREE.SRGBColorSpace;
    }
    map.mapping = THREE.EquirectangularReflectionMapping;
    this.dome?.dispose();
    this.dome = this.pmrem.fromEquirectangular(tint(map, info.color));
    this.scene.environment = this.dome.texture;
    this.scene.environmentIntensity = info.intensity;

    // USD puts the middle of the image at +Z, three.js at +X.
    const turn = new THREE.Matrix4().makeRotationY(-Math.PI / 2);
    if (info.type === 'DomeLight_1' && (info.poleAxis === 'Z' ||
        (info.poleAxis === 'scene' && stage.upAxis === 'Z')))
      turn.premultiply(new THREE.Matrix4().makeRotationX(Math.PI / 2));
    turn.premultiply(new THREE.Matrix4().extractRotation(
      new THREE.Matrix4().fromArray(entry.item.matrix)));
    turn.premultiply(this.root.matrixWorld);
    this.scene.environmentRotation.setFromRotationMatrix(turn);
    this.scene.background = new THREE.Color(0x24272b);
    if (textured) {
      this.scene.background = map;
      this.scene.backgroundRotation.copy(this.scene.environmentRotation);
      this.scene.backgroundIntensity = info.intensity;
    }
    this.invalidate();
  }

  // -------------------------------------------------------------- time

  apply(frame: Frame) {
    frame.moved.forEach((id, i) => {
      const entry = this.entries[id];
      entry.item.matrix = [...frame.matrices.subarray(i * 16, i * 16 + 16)];
      entry.item.visible = !!frame.visible[i];
      if (!entry.item.instancer) this.place(entry);
      this.show(entry);
    });
    for (const g of frame.geometries) {
      const old = this.geometries.get(this.entries[g.id].item.geom!);
      if (!old) continue;
      if (g.shape) old.copy(toBufferGeometry(g));
      else fill(old, g);
    }
    for (const c of frame.instances) this.setCopies(this.entries[c.id], c);
    for (const { id, light, camera } of frame.dynamic) {
      const entry = this.entries[id];
      if (light) {
        entry.item.light = light;
        if (entry.object) updateLight(entry.object, light);
      }
      if (camera) entry.item.camera = camera;
    }
    this.aimSuns();
    this.placeCameras();
    this.updateSelection();
    if (this.through) this.lookThrough(this.through);
    this.invalidate();
  }

  // -------------------------------------------------------------- what is shown

  private show(entry: Entry) {
    const { object, slot, item } = entry;
    if (slot) slot.batch.visible = this.purposes.has(item.purpose);
    if (object && item.kind !== 'light')
      object.visible = item.visible && this.purposes.has(item.purpose) &&
        // Looking through a camera, its frustum would only frame the view.
        (item.kind !== 'camera' || (this.showFrustums && this.through?.item.path !== item.path));
  }

  /** Recomputes everything that depends on the set of visible things. */
  private refresh() {
    this.bounds = this.boxOf(null);
    this.setGrid(this.bounds.isEmpty() ? 1 : this.bounds.getSize(new THREE.Vector3()).length());
    this.aimSuns();
    this.applyGhosts();
    this.placeCameras();
    this.updateSelection();
    this.invalidate();
  }

  get hasBoxes() { return !!this.boxes.length; }
  getPurposes() { return new Set(this.purposes); }
  setPurpose(purpose: string, on: boolean) {
    if (on) this.purposes.add(purpose);
    else this.purposes.delete(purpose);
    this.entries.forEach((e) => this.show(e));
    if (on && !this.held) this.expect(this.entries);
    this.refresh();
  }

  setGridVisible(on: boolean) {
    this.showGrid = on;
    if (this.grid) this.grid.visible = on;
    this.invalidate();
  }
  private setGrid(size: number) {
    const cell = 10 ** Math.round(Math.log10(Math.max(size, 1e-6)) - 1);
    if (this.grid) {
      this.grid.removeFromParent();
      this.grid.dispose();
    }
    this.gizmo.gridStep = cell / 10;
    this.grid = new THREE.GridHelper(cell * 40, 40, 0x565c64, 0x34393f);
    this.grid.visible = this.showGrid;
    this.scene.add(this.grid);
  }

  /** Fades out all but the given prims and what is below them. */
  setGhosts(keep: Set<string> | null) {
    this.ghosted = keep;
    this.applyGhosts();
    this.placeCameras();
    this.invalidate();
  }
  private isKept(path: string) {
    if (!this.ghosted) return true;
    for (let p = path; p; p = p.slice(0, p.lastIndexOf('/'))) if (this.ghosted.has(p)) return true;
    return false;
  }
  private applyGhosts() { for (const e of this.entries) this.applyGhost(e); }
  private applyGhost(e: Entry) {
    if (!e.slot && !(e.object instanceof THREE.Mesh)) return;
    const kept = this.isKept(e.item.path) || (!!e.item.instancer && this.isKept(e.item.instancer));
    if (e.slot) {
      if (kept !== !e.faded) {
        e.faded = !kept;
        this.place(e);
        this.show(e);
      }
      return;
    }
    if (!(e.object instanceof THREE.Mesh)) return;
    const material = e.material!;
    e.object.castShadow = kept;
    e.object.userData.ghost = !kept;
    if (kept) this.dress(e.object, material);
    else e.object.material = Array.isArray(material) ? material.map(() => this.ghost) : this.ghost;
  }

  select(path: string | null) {
    this.selected = path;
    this.placeCameras();
    this.updateSelection();
    this.invalidate();
  }
  private updateSelection() {
    this.showDrag();
    const box = this.selected && this.selected !== '/' ? this.boxOf(this.selected) : null;
    // A frustum shows by its colour that it is selected.
    const isFrustum = this.entries.some(({ item, object }) =>
      item.kind === 'camera' && item.path === this.selected && object?.visible);
    this.selection.visible = !!box && !box.isEmpty() && !isFrustum;
    if (box) this.selection.box.copy(box);
  }

  // -------------------------------------------------------------- moving things

  /** Puts the handles on the selected prim, or takes them away. */
  setGizmo(info: GizmoInfo | null) {
    // It cannot be moved by its handles while they are where the view is from.
    const inside = this.through && this.selected && isUnder(this.through.item.path, this.selected);
    this.gizmo.setInfo(inside ? null : info);
  }
  setTool(tool: TransformTool | null) { this.gizmo.setTool(tool); }
  setLocalAxes(on: boolean) { this.gizmo.setLocal(on); }
  /** Puts back what is being dragged. False if nothing is. */
  cancelDrag() { return this.gizmo.cancel(); }
  get isDragging() { return this.gizmo.isDragging; }

  /** What goes along with the selected prim. */
  private *dragged() {
    const top = this.selected;
    if (!top) return;
    for (const e of this.entries)
      // A sun has no place, only a direction. That follows with the edit.
      if (isDrawn(e) && !(e.object instanceof THREE.DirectionalLight) && isUnder(e.item.instancer ?? e.item.path, top)) yield e;
  }
  private startDrag() {
    const at = ({ item, object }: Entry) => object?.matrix.clone() ?? new THREE.Matrix4().fromArray(item.matrix);
    this.drag = { delta: new THREE.Matrix4(), from: new Map([...this.dragged()].map((e) => [keyOf(e.item), at(e)])) };
  }
  /** Moves the objects ahead of the edits, which take longer. */
  private showDrag() {
    if (!this.drag) return;
    const m = new THREE.Matrix4();
    for (const e of this.dragged()) {
      const from = this.drag.from.get(keyOf(e.item));
      if (from) this.place(e, m.multiplyMatrices(this.drag.delta, from));
    }
  }
  /** Shows everything where the stage has it, now that the edits are through. */
  endDrag() {
    for (const e of this.dragged()) this.place(e);
    this.drag = null;
    this.gizmo.enabled = true;
    this.placeCameras();
    this.updateSelection();
    this.invalidate();
  }

  /** World bounds of what is visible at and below a prim, or of the whole scene. */
  private boxOf(path: string | null): THREE.Box3 {
    const boxes: THREE.Box3[] = [], marks = new THREE.Box3();
    const m = new THREE.Matrix4(), box = new THREE.Box3();
    this.root.updateMatrixWorld();
    for (const { path: at, matrix, box: b } of this.boxes) {
      if (path !== null && !isUnder(at, path)) continue;
      boxes.push(new THREE.Box3(new THREE.Vector3().fromArray(b), new THREE.Vector3().fromArray(b, 3))
        .applyMatrix4(m.fromArray(matrix)).applyMatrix4(this.root.matrixWorld));
    }
    const delta = this.drag?.delta;
    for (const { item, object, slot } of this.entries) {
      if (path !== null && !isUnder(item.path, path) && !(item.instancer && isUnder(item.instancer, path))) continue;
      if (slot) {
        const { geometry, visible } = slot.batch.object;
        if (!visible || !item.visible) continue;
        if (!geometry.boundingBox) geometry.computeBoundingBox();
        m.fromArray(item.matrix);
        if (delta && this.selected && isUnder(item.path, this.selected)) m.premultiply(delta);
        boxes.push(geometry.boundingBox!.clone().applyMatrix4(m).applyMatrix4(this.root.matrixWorld));
      } else if (item.geom) {
        if (!isDrawable(object) || !object.visible) continue;
        const from = object instanceof THREE.InstancedMesh ? object : object.geometry;
        if (object instanceof THREE.InstancedMesh && !object.count) continue;
        if (!from.boundingBox) from.computeBoundingBox();
        if (!from.boundingBox!.isEmpty()) boxes.push(from.boundingBox!.clone().applyMatrix4(object.matrixWorld));
      } else if (path !== null) {
        // Lights and cameras have no size; mark where they are.
        if (item.kind === 'camera' && !object?.visible) continue;
        const at = new THREE.Vector3().setFromMatrixPosition(m.fromArray(item.matrix)).applyMatrix4(this.root.matrixWorld);
        const s = this.bounds.isEmpty() ? 1 : this.bounds.getSize(new THREE.Vector3()).length();
        marks.union(box.setFromCenterAndSize(at, new THREE.Vector3().setScalar(s * 0.02)));
      }
    }
    if (path === null) return this.withoutShells(boxes);
    const all = new THREE.Box3();
    for (const b of boxes) all.union(b);
    return all.isEmpty() ? marks : all;
  }

  /**
   * All boxes together, except for a few that are around everything else and much
   * larger, such as the sphere with the sky. Nothing would be left to see otherwise.
   */
  private withoutShells(boxes: THREE.Box3[]): THREE.Box3 {
    const sizeOf = (b: THREE.Box3) => b.min.distanceTo(b.max);
    const sizes = new Map(boxes.map((b) => [b, sizeOf(b)]));
    const largest = [...boxes].sort((a, b) => sizes.get(b)! - sizes.get(a)!).slice(0, 4);
    this.reach.makeEmpty();
    for (const b of boxes) this.reach.union(b);
    const some = new Set(largest);
    const rest = new THREE.Box3();
    for (const b of boxes) if (!some.has(b)) rest.union(b);
    // From the smallest one on, as those that are left out come last.
    for (const b of largest.reverse())
      if (rest.isEmpty() || !b.containsBox(rest) || sizes.get(b)! < 5 * sizeOf(rest)) rest.union(b);
    return rest;
  }

  // -------------------------------------------------------------- view

  /** Fits a prim, or everything, into the view. */
  frame(path: string | null) {
    this.follow = path === null && !!this.awaited.size;
    this.fit(path);
  }
  private fit(path: string | null = null) {
    const box = this.boxOf(path);
    if (box.isEmpty()) return;
    this.leaveCamera();
    const center = box.getCenter(new THREE.Vector3());
    const direction = this.camera.position.clone().sub(this.controls.target).normalize();
    const right = new THREE.Vector3().crossVectors(this.camera.up, direction).normalize();
    const up = new THREE.Vector3().crossVectors(direction, right);
    // Step back until every corner of the box is inside of the view.
    const v = Math.tan(this.camera.fov * Math.PI / 360), h = v * this.camera.aspect;
    let distance = 1e-4;
    for (let i = 0; i < 8; ++i) {
      const corner = new THREE.Vector3(i & 1 ? box.max.x : box.min.x,
        i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z).sub(center);
      distance = Math.max(distance, corner.dot(direction) +
        Math.max(Math.abs(corner.dot(right)) / h, Math.abs(corner.dot(up)) / v));
    }
    this.controls.target.copy(center);
    this.camera.position.copy(center).addScaledVector(direction, distance * 1.1);
    this.controls.update();
    this.fly.speed = 1;
    if (path === null) this.bounds.copy(box);
    this.invalidate();
  }

  get cameras() { return this.entries.filter((e) => e.item.kind === 'camera').map((e) => e.item.path); }

  setCamera(path: string | null) {
    this.follow = false;
    if (path === null) return this.leaveCamera();
    this.through = this.entries.find((e) => e.item.path === path) ?? null;
    if (this.through) this.lookThrough(this.through);
    this.placeCameras();
    this.updateSelection();
    this.invalidate();
  }

  private lookThrough({ item }: Entry) {
    const info = item.camera as CameraInfo;
    const world = new THREE.Matrix4().fromArray(item.matrix).premultiply(this.root.matrixWorld);
    world.decompose(this.camera.position, this.camera.quaternion, new THREE.Vector3());
    // Show at least the camera's full frame, whatever the window's shape.
    const half = Math.tan(info.fov * Math.PI / 360);
    const fit = Math.max(1, info.aspect / this.camera.aspect);
    this.camera.fov = Math.atan(half * fit) * 360 / Math.PI;
    this.camera.updateProjectionMatrix();
  }

  private leaveCamera() {
    if (!this.through) return;
    this.through = null;
    this.placeCameras();
    this.updateSelection();
    // Orbit around the middle of the scene's depth, straight ahead.
    const ahead = this.camera.getWorldDirection(new THREE.Vector3());
    const center = this.bounds.getCenter(new THREE.Vector3());
    const depth = Math.max(center.sub(this.camera.position).dot(ahead), 0.1);
    this.controls.target.copy(this.camera.position).addScaledVector(ahead, depth);
    this.options.onLeaveCamera();
  }

  private fitClipping() {
    const sphere = this.bounds.isEmpty() ? new THREE.Sphere(undefined, 5)
      : this.bounds.getBoundingSphere(new THREE.Sphere());
    if (this.gizmo.position) sphere.expandByPoint(this.gizmo.position);
    const away = this.camera.position.distanceTo(sphere.center);
    const far = (away + sphere.radius) * 4;
    // From close up, near things matter more than telling far ones apart.
    const close = Math.min(far / 20000, Math.max(far / 200000, this.controls.getDistance() * 0.05));
    this.camera.near = Math.max(close, (away - sphere.radius) * 0.5);
    const all = this.reach.isEmpty() ? sphere : this.reach.getBoundingSphere(new THREE.Sphere());
    this.camera.far = Math.max(far, (this.camera.position.distanceTo(all.center) + all.radius) * 1.1);
    this.camera.updateProjectionMatrix();
  }

  private resize() {
    const { clientWidth: w, clientHeight: h } = this.host;
    if (!w || !h) return;
    // This clears the canvas, so draw again before the browser shows it.
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    if (this.through) this.lookThrough(this.through);
    this.draw();
  }

  private draw() {
    if (this.stale || this.changed) {
      // Something may have moved, so everything gets its place in the world again.
      this.root.matrixWorldNeedsUpdate = this.renderer.shadowMap.needsUpdate = true;
    }
    this.changed = false;
    this.dirty = this.stale = false;
    this.fitClipping();
    this.renderer.render(this.scene, this.camera);
    this.drawn = performance.now();
  }

  // -------------------------------------------------------------- input

  private listen() {
    const canvas = this.renderer.domElement;
    let down: PointerEvent | null = null;
    // In front of OrbitControls, so that the first drag already orbits.
    canvas.addEventListener('pointerdown', (e) => {
      down = e;
      this.follow = false;
      // Not looking around while the pointer is on a handle. Flying has the right button for
      // itself: the mouse is locked by then, and cannot be captured as well.
      this.controls.enabled = e.button !== 2 && !(e.button === 0 && this.gizmo.isHovered);
    }, { capture: true });
    canvas.addEventListener('pointermove', (e) => {
      if (down && this.through && this.controls.enabled && Math.hypot(e.x - down.x, e.y - down.y) > 4) this.leaveCamera();
    }, { capture: true });
    canvas.addEventListener('wheel', () => { this.follow = false; this.leaveCamera(); }, { capture: true, passive: true });
    canvas.addEventListener('pointercancel', () => { down = null; this.controls.enabled = true; });
    canvas.addEventListener('pointerup', (e) => {
      this.controls.enabled = true;
      if (down?.button === 0 && Math.hypot(e.x - down.x, e.y - down.y) <= 4) this.pick(e);
      down = null;
    });
  }

  /** The closest thing under a ray that is not loaded. */
  private pickBox(ray: THREE.Ray): string | null {
    const m = new THREE.Matrix4(), box = new THREE.Box3(), at = new THREE.Vector3();
    let best: string | null = null, distance = Infinity;
    for (const { path, matrix, box: b } of this.boxes) {
      m.fromArray(matrix).premultiply(this.root.matrixWorld);
      box.min.fromArray(b);
      box.max.fromArray(b, 3);
      const local = ray.clone().applyMatrix4(m.clone().invert());
      // From within, all of them would be hit.
      if (box.containsPoint(local.origin) || !local.intersectBox(box, at)) continue;
      const d = at.applyMatrix4(m).distanceTo(ray.origin);
      if (d < distance) [best, distance] = [path, d];
    }
    return best;
  }

  private pick(e: PointerEvent) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ray = new THREE.Raycaster();
    ray.setFromCamera(new THREE.Vector2(
      (e.clientX - rect.left) / rect.width * 2 - 1,
      1 - (e.clientY - rect.top) / rect.height * 2), this.camera);
    const size = this.bounds.getSize(new THREE.Vector3()).length();
    ray.params.Line.threshold = ray.params.Points.threshold = size * 0.003;
    const targets = [...this.entries.map((x) => x.object), ...[...this.batches.values()].map((b) => b.object)]
      .filter((o) => isDrawable(o) && o.visible && !o.userData.ghost) as Drawable[];
    const hit = ray.intersectObjects(targets, false)[0];
    const batch = hit?.object.userData.batch as Batch<Entry> | undefined;
    const item = (batch ? batch.owners[hit.instanceId!] : hit?.object.userData.entry as Entry | undefined)?.item;
    this.options.onPick(item ? item.instancer ?? item.path : this.pickBox(ray.ray));
  }
}

/** Multiplies a dome's image by its colour, which three.js has no setting for. */
function tint(map: THREE.Texture, color: LightInfo['color']): THREE.Texture {
  if (color.every((c) => c === 1)) return map;
  const image = map.image as { data?: Float32Array };
  if (!(image.data instanceof Float32Array)) return map;
  const out = map.clone();
  const data = image.data.slice();
  for (let i = 0; i < data.length; i += 4) for (let c = 0; c < 3; ++c) data[i + c] *= color[c];
  out.image = { ...image, data } as never;
  out.needsUpdate = true;
  return out;
}
