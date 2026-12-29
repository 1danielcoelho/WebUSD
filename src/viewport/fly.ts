// Moves the camera like in a game: the right mouse button looks around, and as
// long as it is held, W A S D fly, Q and E go down and up, and the wheel sets the speed.
import * as THREE from 'three';

const KEYS: Record<string, [x: number, y: number, z: number]> = {
  KeyW: [0, 0, -1], KeyS: [0, 0, 1], KeyA: [-1, 0, 0], KeyD: [1, 0, 0], KeyQ: [0, -1, 0], KeyE: [0, 1, 0],
  ArrowUp: [0, 0, -1], ArrowDown: [0, 0, 1], ArrowLeft: [-1, 0, 0], ArrowRight: [1, 0, 0],
};
/** Radians per pixel. */
const TURN = 0.0028;
/** Seconds that it takes to get to about two thirds of the full speed. */
const EASE = 0.07;

export interface FlyOptions {
  /** The camera has moved or turned, and now looks in this direction. */
  onMove: (ahead: THREE.Vector3) => void;
  /** Units per second that suit what is being looked at. */
  pace: () => number;
  /** Tells the speed, compared to that, while the button is held. Null afterwards. */
  onSpeed: (speed: number | null) => void;
}

export class Fly {
  speed = 1;
  private held = new Set<string>();
  private fast = false;
  private pointer: number | null = null;
  /** When the button was let go. */
  private released = -Infinity;
  private pace = 1;
  private velocity = new THREE.Vector3();
  private last = 0;
  /** The next step, if there is one. */
  private next = 0;

  constructor(private camera: THREE.Camera, private canvas: HTMLElement, private options: FlyOptions) {
    canvas.addEventListener('pointerdown', (e) => { if (e.button === 2) this.start(e); });
    canvas.addEventListener('pointermove', (e) => { if (e.pointerId === this.pointer) this.look(e.movementX, e.movementY); });
    for (const name of ['pointerup', 'pointercancel', 'lostpointercapture'] as const)
      canvas.addEventListener(name, (e) => {
        // The browser takes the capture away once the mouse is locked, which is even better.
        if (e.pointerId === this.pointer && (e.type === 'pointerup' ? e.button === 2 : !this.isLocked)) this.stop();
      });
    document.addEventListener('pointerlockchange', () => {
      if (!this.isLocked) this.stop(); // the user pressed Escape
      else if (this.pointer === null) document.exitPointerLock(); // too late
    });
    // Wherever the mouse is by then, letting go of the button is not a click there.
    addEventListener('contextmenu', (e) => {
      if (this.pointer === null && e.target !== canvas && performance.now() - this.released > 100) return;
      e.preventDefault();
      e.stopImmediatePropagation();
    }, true);
    canvas.addEventListener('wheel', (e) => {
      if (this.pointer === null) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      this.speed = Math.min(Math.max(this.speed * 1.2 ** -Math.sign(e.deltaY), 0.01), 100);
      this.options.onSpeed(this.speed);
    }, { capture: true, passive: false });
    // Before all others, which have uses of their own for these keys.
    addEventListener('keydown', (e) => {
      if (this.pointer === null) return;
      this.fast = e.shiftKey;
      if (!KEYS[e.code]) return;
      e.preventDefault();
      e.stopPropagation();
      this.held.add(e.code);
      if (this.next) return;
      this.last = performance.now();
      this.next = requestAnimationFrame(this.step);
    }, true);
    addEventListener('keyup', (e) => {
      this.fast = e.shiftKey;
      this.held.delete(e.code);
    }, true);
    addEventListener('blur', () => this.stop());
  }

  private get isLocked() { return document.pointerLockElement === this.canvas; }

  private start(e: PointerEvent) {
    this.pointer = e.pointerId;
    this.pace = this.options.pace();
    if (!this.isLocked) this.canvas.setPointerCapture(e.pointerId);
    // Hides the mouse and lets it go on forever. Where that is not allowed, it can still leave the view.
    // Not before others have seen this event: they could not capture the mouse any more.
    setTimeout(() => {
      if (this.pointer !== null && !this.isLocked) void Promise.resolve(this.canvas.requestPointerLock()).catch(() => {});
    });
    this.options.onSpeed(this.speed);
  }
  private stop() {
    if (this.pointer === null) return;
    this.pointer = null;
    this.released = performance.now();
    if (this.isLocked) document.exitPointerLock();
    cancelAnimationFrame(this.next);
    this.next = 0;
    this.held.clear();
    this.velocity.set(0, 0, 0);
    this.options.onSpeed(null);
  }

  private look(dx: number, dy: number) {
    if (!dx && !dy) return;
    const turn = new THREE.Euler().setFromQuaternion(this.camera.quaternion, 'YXZ');
    turn.y -= dx * TURN;
    turn.x = Math.min(Math.max(turn.x - dy * TURN, -1.55), 1.55);
    turn.z = 0;
    this.camera.quaternion.setFromEuler(turn);
    this.moved();
  }

  private step = (now: number) => {
    this.next = 0;
    // After a slow picture, not all of the time that it took.
    const dt = Math.min(Math.max(now - this.last, 0) / 1000, 0.1);
    this.last = now;
    const wanted = new THREE.Vector3();
    for (const key of this.held) wanted.add(new THREE.Vector3(...KEYS[key]));
    wanted.normalize().multiplyScalar(this.pace * this.speed * (this.fast ? 4 : 1));
    this.velocity.lerp(wanted, 1 - Math.exp(-dt / EASE));
    if (!this.held.size && this.velocity.length() < this.pace * this.speed * 0.01) {
      this.velocity.set(0, 0, 0);
      return;
    }
    // Up and down are those of the world, the rest is as seen from the camera.
    const { x, y, z } = this.velocity;
    this.camera.position.add(new THREE.Vector3(x, 0, z).applyQuaternion(this.camera.quaternion).multiplyScalar(dt));
    this.camera.position.y += y * dt;
    this.next = requestAnimationFrame(this.step);
    this.moved();
  };

  private moved() {
    this.options.onMove(new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion));
  }
}
