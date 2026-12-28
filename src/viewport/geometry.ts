// three.js geometry for the core's buffers and for USD's built-in shapes.
import * as THREE from 'three';
import type { Geometry, ShapeInfo } from '../core/types';

const UV_SLOTS = ['uv', 'uv1', 'uv2', 'uv3'];

export function toBufferGeometry(g: Geometry): THREE.BufferGeometry {
  if (g.shape) return shapeGeometry(JSON.parse(g.shape).shape);
  const out = new THREE.BufferGeometry();
  fill(out, g);
  return out;
}

/** Puts new buffers into a geometry, reusing the ones on the GPU if they fit. */
export function fill(out: THREE.BufferGeometry, g: Geometry) {
  const set = (name: string, data: Float32Array | undefined, size: number) => {
    if (!data) return void out.deleteAttribute(name);
    const old = out.getAttribute(name) as THREE.BufferAttribute | undefined;
    if (old?.array.length === data.length) {
      old.array.set(data);
      old.needsUpdate = true;
    } else {
      out.setAttribute(name, new THREE.BufferAttribute(data, size));
    }
  };
  set('position', g.position ?? new Float32Array(), 3);
  set('normal', g.normal, 3);
  set('color', g.color, 3);
  UV_SLOTS.forEach((slot, i) => set(slot, g.uvs?.[i], 2));
  if (g.index && out.index?.array.length === g.index.length && out.index.array.constructor === g.index.constructor) {
    out.index.array.set(g.index);
    out.index.needsUpdate = true;
  } else {
    out.setIndex(g.index ? new THREE.BufferAttribute(g.index, 1) : null);
  }
  out.clearGroups();
  const groups = g.groups ?? [];
  for (let i = 0; i < groups.length; i += 3) out.addGroup(groups[i], groups[i + 1], groups[i + 2]);
  out.userData.uvNames = g.uvNames ?? [];
  out.userData.pointSize = g.pointSize;
  out.boundingBox = null;
  out.boundingSphere = null;
}

export function shapeGeometry(s: ShapeInfo): THREE.BufferGeometry {
  let g: THREE.BufferGeometry;
  let axis = s.axis;
  if (s.size !== undefined) {
    g = new THREE.BoxGeometry(s.size, s.size, s.size);
  } else if (s.width !== undefined) {
    g = new THREE.PlaneGeometry(s.width, s.length); // faces +Z
    if (axis === 'X') g.rotateY(Math.PI / 2);
    if (axis === 'Y') g.rotateX(-Math.PI / 2);
    axis = undefined;
  } else if (s.height === undefined) {
    g = new THREE.SphereGeometry(s.radius, 48, 24);
  } else if (s.type === 'Cone') {
    g = new THREE.ConeGeometry(s.radius, s.height, 48);
  } else if (s.type === 'Capsule') {
    g = new THREE.CapsuleGeometry(s.radius, s.height, 12, 48);
  } else {
    g = new THREE.CylinderGeometry(s.radius, s.radius, s.height, 48);
  }
  // three.js builds along Y. USD's default axis is Z.
  if (axis === 'Z') g.rotateX(Math.PI / 2);
  if (axis === 'X') g.rotateZ(-Math.PI / 2);
  g.clearGroups();
  g.userData.uvNames = ['st'];
  return g;
}
