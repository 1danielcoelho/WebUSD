// The handles that move, rotate and scale the selected prim.
import * as THREE from 'three';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import type { GizmoInfo, TransformTool } from '../core/types';

/** What the user does with the handles. */
export interface GizmoEvents {
  onGrab(): void;
  /**
   * @param by like in an Edit, relative to where it was when grabbed.
   * @param delta the same as a matrix in the space of the stage.
   * @param step the size of a pixel there, in units of the stage.
   */
  onDrag(tool: TransformTool, by: number[], delta: THREE.Matrix4, step: number): void;
  onDrop(cancelled: boolean): void;
  /** Something has to be drawn again. */
  onChange(): void;
}

const MODES = { move: 'translate', rotate: 'rotate', scale: 'scale' } as const;
/** How far the pointer has to go before a click becomes a drag, in pixels. */
const SLACK = 3;

export class Gizmo {
  /** How far a move goes at once while Ctrl is held, in units of the stage. */
  gridStep = 1;

  private controls: TransformControls;
  /** Stands in for the prim. The handles turn and scale this. */
  private handle = new THREE.Object3D();
  /** Where the handle was before the drag. */
  private start = new THREE.Object3D();
  private info: GizmoInfo | null = null;
  private tool: TransformTool | null = null;
  /** What the handles do. The tool can change during a drag. */
  private does: TransformTool = 'move';
  private local = false;
  private from: { x: number; y: number } | null = null;
  private grabbed = false;

  /** @param root holds the stage and turns its up axis. */
  constructor(private camera: THREE.PerspectiveCamera, private canvas: HTMLElement, scene: THREE.Scene,
    private root: THREE.Object3D, private events: GizmoEvents) {
    // In front of the controls' own listeners.
    canvas.addEventListener('pointerdown', (e) => {
      this.from = this.controls.enabled && this.isHovered && e.button === 0 ? { x: e.x, y: e.y } : null;
    }, { capture: true });
    canvas.addEventListener('pointermove', (e) => {
      if (!this.from || this.grabbed || Math.hypot(e.x - this.from.x, e.y - this.from.y) <= SLACK) return;
      this.grabbed = true;
      events.onGrab();
    }, { capture: true });
    this.controls = new TransformControls(camera, canvas);
    // The handle has the axes that the user asked for, and these are always its own.
    this.controls.setSpace('local');
    this.controls.setSize(1.05);
    this.controls.setColors(0xe5534b, 0x6cb84c, 0x4a8df0, 0xffc24d);
    this.controls.addEventListener('change', () => {
      canvas.style.cursor = this.isHovered ? 'grab' : '';
      events.onChange();
    });
    this.controls.addEventListener('objectChange', () => { if (this.grabbed) this.drag(); });
    this.controls.addEventListener('mouseUp', () => this.drop(false));
    canvas.addEventListener('pointercancel', () => this.cancel());
    scene.add(this.handle, this.controls.getHelper());
    this.update();

    const snap = (e: KeyboardEvent) => this.setSnap(e.ctrlKey || e.metaKey);
    addEventListener('keydown', snap);
    addEventListener('keyup', snap);
    addEventListener('blur', () => this.setSnap(false));
  }

  /** Whether the pointer is on a handle. */
  get isHovered() { return !!this.controls.object && this.controls.axis !== null; }
  get isDragging() { return this.grabbed; }
  /** Where the handles are, or null while there are none. */
  get position() { return this.controls.object ? this.handle.position : null; }

  setTool(tool: TransformTool | null) { this.tool = tool; this.update(); }
  /** Uses the axes of the prim itself instead of those of the stage. */
  setLocal(on: boolean) { this.local = on; this.update(); }
  /** Goes to a prim, or away. A drag in progress goes on from where it began. */
  setInfo(info: GizmoInfo | null) {
    if (this.grabbed) return;
    this.info = info;
    this.update();
  }

  private update() {
    const { info, tool, controls, handle, root } = this;
    if (this.grabbed) return;
    if (!info || !tool || info.locked) {
      controls.detach();
      this.events.onChange();
      return;
    }
    this.does = tool;
    controls.setMode(MODES[tool]);
    handle.position.fromArray(info.pivot!).applyMatrix4(root.matrixWorld);
    handle.quaternion.copy(root.quaternion);
    // A scale only makes sense along the axes that it is defined on.
    if (tool === 'scale') handle.quaternion.multiply(rotationOf(info.scale!));
    else if (this.local) handle.quaternion.multiply(rotationOf(info.axes!));
    handle.scale.setScalar(1);
    handle.updateMatrixWorld();
    this.start.copy(handle, false);
    if (controls.object !== handle) controls.attach(handle);
    this.events.onChange();
  }

  private setSnap(on: boolean) {
    this.controls.setTranslationSnap(on ? this.gridStep : null);
    this.controls.setRotationSnap(on ? Math.PI / 12 : null);
    this.controls.setScaleSnap(on ? 0.1 : null);
  }

  private drag() {
    const { handle, start, root } = this;
    const toStage = root.quaternion.clone().invert();
    const pivot = new THREE.Vector3().fromArray(this.info!.pivot!);
    const delta = new THREE.Matrix4();
    let by: number[];
    if (this.does === 'move') {
      const v = handle.position.clone().sub(start.position).applyQuaternion(toStage);
      by = v.toArray();
      delta.setPosition(v);
    } else if (this.does === 'rotate') {
      const q = toStage.clone().multiply(handle.quaternion).multiply(start.quaternion.clone().invert())
        .multiply(root.quaternion).normalize();
      if (q.w < 0) q.set(-q.x, -q.y, -q.z, -q.w);
      const sin = Math.hypot(q.x, q.y, q.z);
      by = sin < 1e-9 ? [0, 0, 1, 0]
        : [q.x / sin, q.y / sin, q.z / sin, THREE.MathUtils.radToDeg(2 * Math.atan2(sin, q.w))];
      delta.makeTranslation(pivot).multiply(new THREE.Matrix4().makeRotationFromQuaternion(q))
        .multiply(new THREE.Matrix4().makeTranslation(pivot.negate()));
    } else {
      by = handle.scale.toArray();
      const frame = new THREE.Matrix4().fromArray(this.info!.scale!);
      delta.copy(frame).scale(handle.scale).multiply(frame.invert());
    }
    const away = this.camera.position.distanceTo(start.position);
    const step = 2 * away * Math.tan(this.camera.fov * Math.PI / 360) / this.canvas.clientHeight;
    this.events.onDrag(this.does, by, delta, step);
  }

  /** Puts back what is being dragged. False if nothing is. */
  cancel(): boolean {
    if (!this.grabbed) return false;
    this.drop(true);
    // Lets go of the pointer, too.
    this.controls.pointerUp(null as never);
    this.update();
    return true;
  }
  private drop(cancelled: boolean) {
    const was = this.grabbed;
    this.grabbed = false;
    this.from = null;
    if (was) this.events.onDrop(cancelled);
    else this.update(); // a click may have nudged the handle
  }
  /** Off while the last drag is still settling. */
  set enabled(on: boolean) { this.controls.enabled = on; }
}

const rotationOf = (matrix: number[]) => {
  const m = new THREE.Matrix4().fromArray(matrix), q = new THREE.Quaternion();
  m.decompose(new THREE.Vector3(), q, new THREE.Vector3());
  return q;
};
