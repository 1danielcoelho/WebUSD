// The 3D view. It knows nothing about the rest of the interface: it is told
// what to show, and reports clicks through the callbacks in its options.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { RectAreaLightUniformsLib } from 'three/addons/lights/RectAreaLightUniformsLib.js';
import { usd } from '../core/client';
import { isUnder } from '../core/paths';
import type { CameraInfo, Changes, Frame, GizmoInfo, LightInfo, Scene, SceneItem, StageInfo, TransformTool } from '../core/types';
import { Gizmo } from './gizmo';
import { fill, toBufferGeometry } from './geometry';
import { makeLight, updateLight } from './lights';
import { Materials } from './materials';

type Drawable = THREE.Mesh | THREE.LineSegments | THREE.Points;
interface Entry {
  item: SceneItem;
  object?: THREE.Object3D;
  material?: THREE.Material | THREE.Material[];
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
  /** Something about the materials changed, such as a texture not being found. */
  onMaterials(materials: Materials): void;
}

const ACCENT = 0xffc24d;
const isDrawable = (o?: THREE.Object3D): o is Drawable =>
  o instanceof THREE.Mesh || o instanceof THREE.LineSegments || o instanceof THREE.Points;

/** Tells items apart, also across changes to the stage. */
const keyOf = (i: SceneItem) => `${i.path}|${i.instancer ?? ''}`;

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

export class Viewport {
  materials: Materials | null = null;

  private renderer = new THREE.WebGLRenderer({ antialias: true });
  private scene = new THREE.Scene();
  /** Holds the stage, turned so that its up axis points up. */
  private root = new THREE.Group();
  private camera = new THREE.PerspectiveCamera(40, 1, 0.1, 1000);
  private controls: OrbitControls;
  private gizmo: Gizmo;
  /** A drag of the selected prim: how far it went, and from where each object. */
  private drag: { delta: THREE.Matrix4; from: Map<string, THREE.Matrix4> } | null = null;
  private entries: Entry[] = [];
  private geometries = new Map<string, THREE.BufferGeometry>();
  private bounds = new THREE.Box3();
  private purposes = new Set<string>(['default', 'proxy']);
  private selected: string | null = null;
  private selection = new THREE.Box3Helper(new THREE.Box3(), ACCENT);
  private ghosted: Set<string> | null = null;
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
  /** Counts up with every load, so that late results of older ones are dropped. */
  private epoch = 0;

  constructor(private host: HTMLElement, private options: ViewportOptions) {
    const { renderer, scene } = this;
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    renderer.toneMapping = THREE.NeutralToneMapping;
    renderer.shadowMap.enabled = true;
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
    scene.add(this.root, this.camera, this.selection);

    this.controls = new OrbitControls(this.camera, renderer.domElement);
    this.controls.addEventListener('change', () => this.invalidate());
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
      if (this.dirty) this.draw();
    });
  }

  invalidate() { this.dirty = true; }

  // -------------------------------------------------------------- loading

  clear() {
    ++this.epoch;
    this.entries.forEach((e) => this.remove(e));
    for (const g of this.geometries.values()) g.dispose();
    this.geometries.clear();
    this.entries = [];
    this.materials?.dispose();
    this.dome?.dispose();
    this.dome = null;
    this.domeKey = '';
    this.through = null;
    this.scene.background = new THREE.Color(0x24272b);
    this.bounds.makeEmpty();
    this.selection.visible = false;
    this.controls.enabled = true;
    this.invalidate();
  }

  private turn(stage: StageInfo) {
    this.root.rotation.x = stage.upAxis === 'Z' ? -Math.PI / 2 : 0;
    this.root.updateMatrixWorld();
  }

  private remove({ object }: Entry) {
    if (object instanceof THREE.DirectionalLight) object.target.removeFromParent();
    object?.removeFromParent();
    if (object instanceof THREE.InstancedMesh) object.dispose();
    if (isDrawable(object) && !(object instanceof THREE.Mesh))
      (object.material as THREE.Material).dispose();
  }

  /** Shows a new scene, piece by piece as it arrives, and frames it. */
  async load(scene: Scene, stage: StageInfo, time: number) {
    this.clear();
    const epoch = this.epoch;
    this.turn(stage);
    const materials = new Materials(time, () => {
      this.invalidate();
      this.options.onMaterials(materials);
    },
      this.renderer.capabilities.getMaxAnisotropy());
    this.materials = materials;
    // Like usdview, show proxies. Without any, fall back to what is rendered.
    const has = (p: string) => scene.items.some((i) => i.purpose === p);
    this.purposes = new Set(has('render') && !has('proxy')
      ? ['default', 'render'] : ['default', 'proxy']);
    this.entries = scene.items.map((item) => ({ item }));

    for (const entry of this.entries) this.addUnshaped(entry);
    this.updateLighting(stage);

    // One item per set of buffers fetches them; the others share.
    const todo = [...Map.groupBy(this.entries.filter((e) => e.item.geom), (e) => e.item.geom!).values()];
    const total = todo.length;
    let framed = false;
    for (let done = 0; done < total;) {
      const batch = todo.slice(done, done + 48);
      const buffers = await usd.geometry(batch.map((list) => list[0].item.id));
      if (epoch !== this.epoch) return;
      buffers.forEach((g, i) => {
        const geometry = toBufferGeometry(g);
        this.geometries.set(batch[i][0].item.geom!, geometry);
        for (const entry of batch[i]) {
          this.root.add(this.makeDrawable(entry, geometry));
          this.show(entry);
        }
      });
      done += batch.length;
      this.options.onProgress(done, total);
      if (!framed) this.frame(null);
      framed ||= done >= total;
    }
    const frame = await usd.evaluate(time);
    if (epoch !== this.epoch) return;
    this.apply(frame);
    this.refresh();
    this.frame(null);
  }

  /**
   * Gets ready to show the scene after a change to the stage. Everything that
   * did not change is kept. The picture stays as it is until the returned
   * function is called, and is complete right after.
   * @param reread whether textures have to be read again as well.
   */
  async prepare(scene: Scene, stage: StageInfo, time: number, changes: Changes,
    reread = false): Promise<() => void> {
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
    const releaseMaterials = materials.forget(dirty, reread);

    const kept = new Set<Entry>();
    const geometries = new Map<string, THREE.BufferGeometry>();
    const wanted = new Map<string, number>();
    for (const item of scene.items) {
      if (!item.geom || geometries.has(item.geom) || wanted.has(item.geom)) continue;
      const had = this.geometries.get(item.geom);
      if (had && !reshaped(item)) geometries.set(item.geom, had);
      else wanted.set(item.geom, item.id);
    }
    const entries = scene.items.map((item): Entry => {
      const was = old.get(keyOf(item));
      if (!was?.object || kept.has(was) || look(was.item) !== look(item)) return { item };
      if (item.geom && (wanted.has(item.geom) || item.materials?.some((m) => m && dirty(m)))) return { item };
      kept.add(was);
      return { item, object: was.object, material: was.material };
    });

    const names = [...wanted.keys()], ids = [...wanted.values()];
    for (let i = 0; i < ids.length; i += 48) {
      const buffers = await usd.geometry(ids.slice(i, i + 48));
      buffers.forEach((g, n) => geometries.set(names[i + n], toBufferGeometry(g)));
    }
    for (const e of entries) if (!e.object && e.item.geom) this.makeDrawable(e, geometries.get(e.item.geom)!);
    const [frame] = await Promise.all([usd.evaluate(time), materials.ready()]);

    return () => {
      if (epoch !== this.epoch) return;
      const through = this.through?.item.path;
      this.turn(stage);
      for (const e of this.entries) if (!kept.has(e)) this.remove(e);
      const used = new Set(geometries.values());
      for (const g of this.geometries.values()) if (!used.has(g)) g.dispose();
      releaseMaterials();
      this.entries = entries;
      this.geometries = geometries;
      for (const e of entries) {
        if (!e.object && !e.item.geom) this.addUnshaped(e);
        else if (e.object) {
          e.object.userData.entry = e;
          if (!e.item.instancer && !(e.object instanceof THREE.DirectionalLight))
            e.object.matrix.fromArray(e.item.matrix);
          if (!e.object.parent) this.root.add(e.object);
          this.show(e);
        }
      }
      if (through) {
        this.through = entries.find((e) => e.item.path === through) ?? null;
        if (!this.through) this.options.onLeaveCamera();
      }
      if (reread) this.domeKey = '';
      this.updateLighting(stage);
      this.apply(frame);
      this.refresh();
    };
  }

  private makeDrawable(entry: Entry, geometry: THREE.BufferGeometry) {
    const { item } = entry;
    const hasColors = !!geometry.getAttribute('color');
    const color = new THREE.Color(...(item.color ?? [0.7, 0.7, 0.7]));
    let object: Drawable;
    if (item.kind === 'curves') {
      object = new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({ color }));
    } else if (item.kind === 'points') {
      object = new THREE.Points(geometry, new THREE.PointsMaterial({
        color: hasColors ? 0xffffff : color, vertexColors: hasColors,
        size: geometry.userData.pointSize ?? 2, sizeAttenuation: !!geometry.userData.pointSize,
      }));
    } else {
      const slots = item.materials ?? [''];
      const make = (path: string) =>
        this.materials!.get(item, path, geometry.userData.uvNames, hasColors);
      // Faces outside of every subset use the mesh's own material, slot 0.
      const material = slots.length > 1 ? slots.map((p) => make(p || slots[0])) : make(slots[0]);
      object = item.instancer
        ? new THREE.InstancedMesh(geometry, material, 0)
        : new THREE.Mesh(geometry, material);
      object.castShadow = object.receiveShadow = true;
    }
    object.matrixAutoUpdate = false;
    if (!item.instancer) object.matrix.fromArray(item.matrix);
    object.userData.entry = entry;
    entry.object = object;
    entry.material = object.material;
    return object;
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
    for (const e of this.entries)
      if (e.item.kind === 'light' && e.object) e.object.visible = own && e.item.visible;
    const dome = own && this.entries.find((e) =>
      e.item.light?.type.startsWith('DomeLight') && e.item.visible);
    const key = dome ? JSON.stringify([dome.item.light, stage.upAxis,
      dome.item.matrix.map((x) => x.toFixed(4))]) : '';
    // A dome replaces the last one when it is ready, so that it does not flash.
    if (key && key === this.domeKey) return this.invalidate();
    this.domeKey = key;
    if (dome) void this.setDome(dome, stage);
    else {
      this.scene.environment = own ? null : this.studio;
      this.scene.environmentIntensity = own ? 1 : 0.6;
      this.scene.environmentRotation.set(0, 0, 0);
      this.scene.background = new THREE.Color(0x24272b);
    }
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
      const o = entry.object;
      if (o && !entry.item.instancer && !(o instanceof THREE.DirectionalLight)) {
        o.matrix.fromArray(entry.item.matrix);
        o.matrixWorldNeedsUpdate = true;
      }
      this.show(entry);
    });
    for (const g of frame.geometries) {
      const old = this.geometries.get(this.entries[g.id].item.geom!);
      if (!old) continue;
      if (g.shape) old.copy(toBufferGeometry(g));
      else fill(old, g);
    }
    const local = new THREE.Matrix4(), m = new THREE.Matrix4();
    for (const { id, matrices } of frame.instances) {
      const mesh = this.entries[id].object;
      if (!(mesh instanceof THREE.InstancedMesh)) continue;
      const n = matrices.length / 16;
      if (mesh.instanceMatrix.count < n)
        mesh.instanceMatrix = new THREE.InstancedBufferAttribute(new Float32Array(n * 16), 16);
      local.fromArray(this.entries[id].item.matrix);
      for (let i = 0; i < n; ++i)
        mesh.setMatrixAt(i, m.fromArray(matrices, i * 16).multiply(local));
      mesh.count = n;
      mesh.instanceMatrix.needsUpdate = true;
      mesh.boundingBox = mesh.boundingSphere = null;
    }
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
    const { object, item } = entry;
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

  getPurposes() { return new Set(this.purposes); }
  setPurpose(purpose: string, on: boolean) {
    if (on) this.purposes.add(purpose);
    else this.purposes.delete(purpose);
    this.entries.forEach((e) => this.show(e));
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
  private applyGhosts() {
    for (const e of this.entries) {
      if (!(e.object instanceof THREE.Mesh)) continue;
      const kept = this.isKept(e.item.path) || (!!e.item.instancer && this.isKept(e.item.instancer));
      const material = e.material!;
      e.object.material = kept ? material
        : Array.isArray(material) ? material.map(() => this.ghost) : this.ghost;
      e.object.castShadow = kept;
      e.object.userData.ghost = !kept;
    }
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

  /** The objects that go along with the selected prim. */
  private *dragged() {
    const top = this.selected;
    if (!top) return;
    for (const { item, object } of this.entries)
      // A sun has no place, only a direction. That follows with the edit.
      if (object && !(object instanceof THREE.DirectionalLight) && isUnder(item.instancer ?? item.path, top))
        yield [keyOf(item), object] as const;
  }
  private startDrag() {
    this.drag = { delta: new THREE.Matrix4(), from: new Map([...this.dragged()].map(([k, o]) => [k, o.matrix.clone()])) };
  }
  /** Moves the objects ahead of the edits, which take longer. */
  private showDrag() {
    if (!this.drag) return;
    for (const [key, object] of this.dragged()) {
      const from = this.drag.from.get(key);
      if (!from) continue;
      object.matrix.multiplyMatrices(this.drag.delta, from);
      object.matrixWorldNeedsUpdate = true;
    }
  }
  /** Shows everything where the stage has it, now that the edits are through. */
  endDrag() {
    this.drag = null;
    this.gizmo.enabled = true;
    for (const { item, object } of this.entries) {
      if (!object || object instanceof THREE.DirectionalLight) continue;
      if (item.instancer) object.matrix.identity();
      else object.matrix.fromArray(item.matrix);
      object.matrixWorldNeedsUpdate = true;
    }
    this.placeCameras();
    this.updateSelection();
    this.invalidate();
  }

  /** World bounds of a prim and all below it, or of everything visible. */
  private boxOf(path: string | null): THREE.Box3 {
    const all = new THREE.Box3(), box = new THREE.Box3();
    this.root.updateMatrixWorld(true);
    for (const { item, object } of this.entries) {
      const under = (p?: string) => p === path || p?.startsWith(path + '/');
      if (path !== null && !under(item.path) && !under(item.instancer)) continue;
      const isCamera = item.kind === 'camera';
      if (isCamera && path === null) continue;
      if (isDrawable(object) && (object.visible || !isCamera)) {
        if (!object.visible) continue;
        if (object instanceof THREE.InstancedMesh) {
          if (!object.count) continue;
          object.computeBoundingBox();
          box.copy(object.boundingBox!);
        } else {
          if (!object.geometry.boundingBox) object.geometry.computeBoundingBox();
          box.copy(object.geometry.boundingBox!);
        }
        if (!box.isEmpty()) all.union(box.applyMatrix4(object.matrixWorld));
      } else if (path !== null) {
        // Lights and cameras have no size; mark where they are.
        const at = new THREE.Vector3().setFromMatrixPosition(
          new THREE.Matrix4().fromArray(item.matrix)).applyMatrix4(this.root.matrixWorld);
        const s = this.bounds.isEmpty() ? 1 : this.bounds.getSize(new THREE.Vector3()).length();
        all.union(box.setFromCenterAndSize(at, new THREE.Vector3().setScalar(s * 0.02)));
      }
    }
    return all;
  }

  // -------------------------------------------------------------- view

  /** Fits a prim, or everything, into the view. */
  frame(path: string | null) {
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
    if (path === null) this.bounds.copy(box);
    this.invalidate();
  }

  get cameras() { return this.entries.filter((e) => e.item.kind === 'camera').map((e) => e.item.path); }

  setCamera(path: string | null) {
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
    this.camera.far = (away + sphere.radius) * 4;
    this.camera.near = Math.max(this.camera.far / 20000, (away - sphere.radius) * 0.5);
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
    this.dirty = false;
    this.fitClipping();
    this.renderer.render(this.scene, this.camera);
  }

  // -------------------------------------------------------------- input

  private listen() {
    const canvas = this.renderer.domElement;
    let down: PointerEvent | null = null;
    // In front of OrbitControls, so that the first drag already orbits.
    canvas.addEventListener('pointerdown', (e) => {
      down = e;
      // Not looking around while the pointer is on a handle.
      if (e.button === 0) this.controls.enabled = !this.gizmo.isHovered;
    }, { capture: true });
    canvas.addEventListener('pointermove', (e) => {
      if (down && this.through && this.controls.enabled && Math.hypot(e.x - down.x, e.y - down.y) > 4) this.leaveCamera();
    }, { capture: true });
    canvas.addEventListener('wheel', () => this.leaveCamera(), { capture: true, passive: true });
    canvas.addEventListener('pointercancel', () => { down = null; this.controls.enabled = true; });
    canvas.addEventListener('pointerup', (e) => {
      this.controls.enabled = true;
      if (down?.button === 0 && Math.hypot(e.x - down.x, e.y - down.y) <= 4) this.pick(e);
      down = null;
    });
  }

  private pick(e: PointerEvent) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ray = new THREE.Raycaster();
    ray.setFromCamera(new THREE.Vector2(
      (e.clientX - rect.left) / rect.width * 2 - 1,
      1 - (e.clientY - rect.top) / rect.height * 2), this.camera);
    const size = this.bounds.getSize(new THREE.Vector3()).length();
    ray.params.Line.threshold = ray.params.Points.threshold = size * 0.003;
    const targets = this.entries.map((x) => x.object)
      .filter((o) => isDrawable(o) && o.visible && !o.userData.ghost) as Drawable[];
    const hit = ray.intersectObjects(targets, false)[0];
    const item = (hit?.object.userData.entry as Entry | undefined)?.item;
    this.options.onPick(item ? item.instancer ?? item.path : null);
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
