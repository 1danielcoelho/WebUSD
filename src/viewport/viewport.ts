// The 3D view. It knows nothing about the rest of the interface: it is told
// what to show, and reports clicks through the callbacks in its options.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { RectAreaLightUniformsLib } from 'three/addons/lights/RectAreaLightUniformsLib.js';
import { usd } from '../core/client';
import type { CameraInfo, Frame, LightInfo, Scene, SceneItem, StageInfo } from '../core/types';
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
  /** Something about the materials changed, such as a texture not being found. */
  onMaterials(materials: Materials): void;
}

const ACCENT = 0xffc24d;
const isDrawable = (o?: THREE.Object3D): o is Drawable =>
  o instanceof THREE.Mesh || o instanceof THREE.LineSegments || o instanceof THREE.Points;

export class Viewport {
  materials: Materials | null = null;

  private renderer = new THREE.WebGLRenderer({ antialias: true });
  private scene = new THREE.Scene();
  /** Holds the stage, turned so that its up axis points up. */
  private root = new THREE.Group();
  private camera = new THREE.PerspectiveCamera(40, 1, 0.1, 1000);
  private controls: OrbitControls;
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
  private through: Entry | null = null;
  private headlight = new THREE.DirectionalLight(0xffffff, 2);
  private studio: THREE.Texture;
  private pmrem: THREE.PMREMGenerator;
  private dome: THREE.WebGLRenderTarget | null = null;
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
    this.listen();
    new ResizeObserver(() => this.resize()).observe(host);
    this.setGrid(1);
    renderer.setAnimationLoop(() => {
      if (!this.dirty) return;
      this.dirty = false;
      this.fitClipping();
      renderer.render(scene, this.camera);
    });
  }

  invalidate() { this.dirty = true; }

  // -------------------------------------------------------------- loading

  clear() {
    ++this.epoch;
    for (const { object } of this.entries) {
      if (object instanceof THREE.DirectionalLight) object.target.removeFromParent();
      object?.removeFromParent();
      if (object instanceof THREE.InstancedMesh) object.dispose();
      if (isDrawable(object) && !(object instanceof THREE.Mesh))
        (object.material as THREE.Material).dispose();
    }
    for (const g of this.geometries.values()) g.dispose();
    this.geometries.clear();
    this.entries = [];
    this.materials?.dispose();
    this.dome?.dispose();
    this.dome = null;
    this.through = null;
    this.scene.background = new THREE.Color(0x24272b);
    this.bounds.makeEmpty();
    this.selection.visible = false;
    this.controls.enabled = true;
    this.invalidate();
  }

  /** Shows a scene. Keeps the view if `keepView` is set, else frames everything. */
  async load(scene: Scene, stage: StageInfo, time: number, keepView: boolean) {
    this.clear();
    const epoch = this.epoch;
    this.root.rotation.x = stage.upAxis === 'Z' ? -Math.PI / 2 : 0;
    this.root.updateMatrixWorld();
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

    for (const entry of this.entries) if (entry.item.kind === 'light') this.addLight(entry);
    this.updateLighting(stage);

    // One item per set of buffers fetches them; the others share.
    const users = new Map<string, Entry[]>();
    for (const e of this.entries) {
      if (e.item.geom === undefined) continue;
      const list = users.get(e.item.geom);
      if (list) list.push(e);
      else users.set(e.item.geom, [e]);
    }
    const todo = [...users.values()];
    const total = todo.length;
    let framed = keepView;
    for (let done = 0; done < total;) {
      const batch = todo.slice(done, done + 48);
      const buffers = await usd.geometry(batch.map((list) => list[0].item.id));
      if (epoch !== this.epoch) return;
      buffers.forEach((g, i) => {
        const geometry = toBufferGeometry(g);
        this.geometries.set(batch[i][0].item.geom!, geometry);
        for (const entry of batch[i]) this.addDrawable(entry, geometry);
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
    if (!keepView) this.frame(null);
  }

  private addDrawable(entry: Entry, geometry: THREE.BufferGeometry) {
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
    this.root.add(object);
    this.show(entry);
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
    this.scene.environment = own ? null : this.studio;
    this.scene.environmentIntensity = own ? 1 : 0.6;
    this.scene.environmentRotation.set(0, 0, 0);
    this.scene.background = new THREE.Color(0x24272b);
    const dome = this.entries.find((e) => e.item.light?.type.startsWith('DomeLight') && e.item.visible);
    if (own && dome) void this.setDome(dome, stage);
    this.invalidate();
  }

  private async setDome(entry: Entry, stage: StageInfo) {
    const info = entry.item.light!;
    const epoch = this.epoch;
    let map = info.texture ? await this.materials!.image(info.texture) : null;
    if (epoch !== this.epoch || !this.sceneLights) return;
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
    this.updateSelection();
    if (this.through) this.lookThrough(this.through);
    this.invalidate();
  }

  // -------------------------------------------------------------- what is shown

  private show(entry: Entry) {
    if (entry.object && entry.item.kind !== 'light')
      entry.object.visible = entry.item.visible && this.purposes.has(entry.item.purpose);
  }

  /** Recomputes everything that depends on the set of visible things. */
  private refresh() {
    this.bounds = this.boxOf(null);
    this.setGrid(this.bounds.isEmpty() ? 1 : this.bounds.getSize(new THREE.Vector3()).length());
    this.aimSuns();
    this.applyGhosts();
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
    this.grid = new THREE.GridHelper(cell * 40, 40, 0x565c64, 0x34393f);
    this.grid.visible = this.showGrid;
    this.scene.add(this.grid);
  }

  /** Fades out all but the given prims and what is below them. */
  setGhosts(keep: Set<string> | null) {
    this.ghosted = keep;
    this.applyGhosts();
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
    this.updateSelection();
    this.invalidate();
  }
  private updateSelection() {
    const box = this.selected && this.selected !== '/' ? this.boxOf(this.selected) : null;
    this.selection.visible = !!box && !box.isEmpty();
    if (box) this.selection.box.copy(box);
  }

  /** World bounds of a prim and all below it, or of everything visible. */
  private boxOf(path: string | null): THREE.Box3 {
    const all = new THREE.Box3(), box = new THREE.Box3();
    this.root.updateMatrixWorld(true);
    for (const { item, object } of this.entries) {
      const under = (p?: string) => p === path || p?.startsWith(path + '/');
      if (path !== null && !under(item.path) && !under(item.instancer)) continue;
      if (isDrawable(object)) {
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
    const away = this.camera.position.distanceTo(sphere.center);
    this.camera.far = (away + sphere.radius) * 4;
    this.camera.near = Math.max(this.camera.far / 20000, (away - sphere.radius) * 0.5);
    this.camera.updateProjectionMatrix();
  }

  private resize() {
    const { clientWidth: w, clientHeight: h } = this.host;
    if (!w || !h) return;
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    if (this.through) this.lookThrough(this.through);
    this.invalidate();
  }

  // -------------------------------------------------------------- input

  private listen() {
    const canvas = this.renderer.domElement;
    let down: PointerEvent | null = null;
    // In front of OrbitControls, so that the first drag already orbits.
    canvas.addEventListener('pointerdown', (e) => { down = e; }, { capture: true });
    canvas.addEventListener('pointermove', (e) => {
      if (down && this.through && Math.hypot(e.x - down.x, e.y - down.y) > 4) this.leaveCamera();
    }, { capture: true });
    canvas.addEventListener('wheel', () => this.leaveCamera(), { capture: true, passive: true });
    canvas.addEventListener('pointerup', (e) => {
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
