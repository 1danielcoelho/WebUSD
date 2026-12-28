// Draws everything that has the same geometry and material in one go. Copies of
// scene graph instances would otherwise be thousands of draw calls.
import * as THREE from 'three';

/** A place in a batch, which belongs to one item. */
export interface Slot<T> { batch: Batch<T>; index: number }

const NOWHERE = new THREE.Matrix4().makeScale(0, 0, 0);
const MIRROR = new THREE.Matrix4().makeScale(-1, 1, 1);

export class Batch<T> {
  /** Whose slots these are. */
  readonly owners: (T | null)[] = [];
  private free: number[] = [];
  private mesh: THREE.InstancedMesh;
  /** The faded ones, if there are any. */
  private ghosts: THREE.InstancedMesh | null = null;

  constructor(private root: THREE.Object3D, private geometry: THREE.BufferGeometry,
    material: THREE.Material | THREE.Material[], private ghost: THREE.Material,
    /** Whether its copies are inside out, which three.js only looks up once for all of them. */
    private mirrored: boolean) {
    this.mesh = this.make(material);
    this.mesh.castShadow = this.mesh.receiveShadow = true;
  }
  /** Draws the normal ones. */
  get object() { return this.mesh; }
  get isEmpty() { return this.free.length === this.owners.length; }

  private make(material: THREE.Material | THREE.Material[]) {
    const mesh = new THREE.InstancedMesh(this.geometry, material, 8);
    mesh.count = 0;
    mesh.matrixAutoUpdate = false;
    if (this.mirrored) mesh.matrix.copy(MIRROR);
    mesh.userData.batch = this;
    this.root.add(mesh);
    return mesh;
  }

  add(owner: T): Slot<T> {
    const index = this.free.pop() ?? this.owners.length;
    this.owners[index] = owner;
    return { batch: this, index };
  }
  remove(index: number) {
    this.owners[index] = null;
    this.free.push(index);
    this.put(this.mesh, index, NOWHERE);
    if (this.ghosts) this.put(this.ghosts, index, NOWHERE);
  }
  /** @param matrix null if it is not visible. */
  place(index: number, matrix: THREE.Matrix4 | null, faded: boolean) {
    if (matrix && this.mirrored) matrix = new THREE.Matrix4().multiplyMatrices(MIRROR, matrix);
    this.put(this.mesh, index, matrix && !faded ? matrix : NOWHERE);
    if (faded) this.ghosts ??= this.make(Array.isArray(this.mesh.material) ? this.mesh.material.map(() => this.ghost) : this.ghost);
    if (this.ghosts) this.put(this.ghosts, index, matrix && faded ? matrix : NOWHERE);
  }
  private put(mesh: THREE.InstancedMesh, index: number, matrix: THREE.Matrix4) {
    const had = mesh.instanceMatrix;
    if (index >= had.count) {
      const array = new Float32Array(Math.max(had.count * 2, index + 1) * 16);
      array.set(had.array);
      mesh.instanceMatrix = new THREE.InstancedBufferAttribute(array, 16);
    }
    while (mesh.count < index) mesh.setMatrixAt(mesh.count++, NOWHERE);
    mesh.count = Math.max(mesh.count, index + 1);
    mesh.setMatrixAt(index, matrix);
    mesh.instanceMatrix.needsUpdate = true;
    mesh.boundingSphere = mesh.boundingBox = null;
  }
  set visible(on: boolean) {
    this.mesh.visible = on;
    if (this.ghosts) this.ghosts.visible = on;
  }

  dispose() {
    for (const mesh of [this.mesh, this.ghosts]) {
      mesh?.removeFromParent();
      mesh?.dispose();
    }
  }
}
