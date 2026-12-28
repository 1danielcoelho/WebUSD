// UsdLux lights as their nearest three.js relatives.
import * as THREE from 'three';
import type { LightInfo } from '../core/types';

/**
 * UsdLux gives the radiance L of a light's surface; three.js wants candela for
 * point lights, lux for directional lights and nits for area lights.
 */
export function makeLight(info: LightInfo): THREE.Object3D | null {
  switch (info.type) {
    case 'DistantLight':
      return new THREE.DirectionalLight(); // aimed by the viewport, to fit shadows
    case 'SphereLight':
    case 'CylinderLight':
      return info.cone !== undefined && info.cone < 90
        ? withTarget(new THREE.SpotLight()) : new THREE.PointLight();
    case 'RectLight':
    case 'DiskLight':
      return new THREE.RectAreaLight();
    default:
      return null; // domes light the scene as a whole; see viewport.ts
  }
}

function withTarget(light: THREE.SpotLight) {
  light.position.set(0, 0, 0);
  light.target.position.set(0, 0, -1);
  light.add(light.target);
  return light;
}

/** How much light one gives altogether, to tell which matter most. */
export function powerOf(light: THREE.Object3D): number {
  if (light instanceof THREE.DirectionalLight) return light.intensity && Infinity;
  if (!(light instanceof THREE.Light)) return 0;
  const { r, g, b } = light.color;
  const size = light instanceof THREE.RectAreaLight ? light.width * light.height
    : light instanceof THREE.SpotLight ? 1 : 4;
  return light.intensity * size * Math.max(r, g, b);
}

export function updateLight(light: THREE.Object3D, info: LightInfo) {
  const r = info.radius ?? 0.5, w = info.width ?? 1, h = info.height ?? 1;
  const L = info.intensity;
  if (!(light instanceof THREE.Light)) return;
  light.color.setRGB(...info.color);
  switch (info.type) {
    case 'DistantLight': {
      const half = (info.angle ?? 0.53) / 2 * Math.PI / 180;
      light.intensity = info.normalize ? L : L * Math.PI * Math.sin(half) ** 2;
      break;
    }
    case 'SphereLight':
      light.intensity = info.normalize ? L / 4 : L * Math.PI * r * r;
      break;
    case 'CylinderLight': {
      const length = info.length ?? 1;
      light.intensity = info.normalize ? L / Math.PI : L * 2 * r * length;
      break;
    }
    case 'RectLight':
    case 'DiskLight': {
      const area = light as THREE.RectAreaLight;
      const disk = info.type === 'DiskLight';
      area.width = disk ? r * Math.sqrt(Math.PI) : w;
      area.height = disk ? r * Math.sqrt(Math.PI) : h;
      area.intensity = info.normalize ? L / (area.width * area.height) : L;
      break;
    }
  }
  if (light instanceof THREE.SpotLight) {
    light.angle = (info.cone ?? 45) * Math.PI / 180;
    light.penumbra = info.softness ?? 0;
  }
}
