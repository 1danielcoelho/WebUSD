// UsdPreviewSurface as three.js materials.
import * as THREE from 'three';
import { usd } from '../core/client';
import type { MaterialInfo, SceneItem, TextureInput, Vec3 } from '../core/types';

const WRAP: Record<string, THREE.Wrapping> = {
  repeat: THREE.RepeatWrapping,
  mirror: THREE.MirroredRepeatWrapping,
};

async function decode(blob: Blob, file: string): Promise<THREE.Texture> {
  const name = file.replace(/\]$/, '').toLowerCase();
  const loader =
    name.endsWith('.exr') ? new (await import('three/addons/loaders/EXRLoader.js')).EXRLoader()
    : name.endsWith('.hdr') ? new (await import('three/addons/loaders/HDRLoader.js')).HDRLoader()
    : name.endsWith('.tga') ? new (await import('three/addons/loaders/TGALoader.js')).TGALoader()
    : null;
  if (loader) {
    const url = URL.createObjectURL(blob);
    try {
      return await (loader as THREE.Loader<THREE.Texture>).loadAsync(url);
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  const image = await createImageBitmap(blob, {
    imageOrientation: 'flipY', // USD's UV origin is the bottom left corner
    premultiplyAlpha: 'none',
    colorSpaceConversion: 'none',
  });
  const texture = new THREE.Texture(image);
  texture.flipY = false;
  texture.needsUpdate = true;
  return texture;
}

/** Copies one channel into all of them, since three.js reads fixed channels. */
function isolate(texture: THREE.Texture, channel: number, scale: number, bias: number) {
  const image = texture.image as ImageBitmap;
  if (!(image instanceof ImageBitmap)) return texture;
  const canvas = new OffscreenCanvas(image.width, image.height);
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(image, 0, 0);
  const pixels = ctx.getImageData(0, 0, image.width, image.height);
  const d = pixels.data;
  for (let i = 0; i < d.length; i += 4) {
    d[i] = d[i + 1] = d[i + 2] = d[i + channel] * scale + bias * 255;
    d[i + 3] = 255;
  }
  const out = new THREE.DataTexture(d, image.width, image.height);
  out.generateMipmaps = true;
  out.minFilter = THREE.LinearMipmapLinearFilter;
  out.magFilter = THREE.LinearFilter;
  return out;
}

function release(m: THREE.Material) {
  for (const v of Object.values(m)) if (v instanceof THREE.Texture) v.dispose();
  m.dispose();
}

export class Materials {
  /** Texture files that could not be read. */
  readonly missing = new Set<string>();
  /** Materials without a UsdPreviewSurface, drawn in plain grey. */
  readonly unsupported = new Set<string>();

  private infos = new Map<string, Promise<MaterialInfo>>();
  private images = new Map<string, Promise<THREE.Texture | null>>();
  private built = new Map<string, THREE.Material>();
  private pending = new Set<Promise<void>>();
  private gone = false;

  constructor(private time: number, private changed: () => void, private anisotropy: number) {}

  image(file: string): Promise<THREE.Texture | null> {
    let image = this.images.get(file);
    if (!image) {
      // Tiled textures are not supported yet; the first tile stands in.
      image = usd.asset(file.replace('<UDIM>', '1001'))
        .then((blob) => blob && decode(blob, file))
        .catch(() => null)
        .then((texture) => {
          if (!texture && !this.gone) {
            this.missing.add(file);
            this.changed();
          }
          return texture;
        });
      this.images.set(file, image);
    }
    return image;
  }

  /** The material for one slot of an item. Textures arrive later. */
  get(item: SceneItem, path: string, uvNames: string[], hasColors: boolean): THREE.Material {
    const look = path ? '' : `${item.color}|${item.opacity}|${hasColors}`;
    const key = [path, item.doubleSided, uvNames.join(), look].join('|');
    let material = this.built.get(key);
    if (!material) {
      const m = new THREE.MeshPhysicalMaterial({
        color: 0xffffff, roughness: 0.6, metalness: 0,
        side: item.doubleSided ? THREE.DoubleSide : THREE.FrontSide,
      });
      if (path) {
        m.color.setRGB(0.18, 0.18, 0.18);
        const job: Promise<void> = this.apply(m, path, uvNames).finally(() => this.pending.delete(job));
        this.pending.add(job);
      } else {
        if (hasColors) m.vertexColors = true;
        else m.color.setRGB(...(item.color ?? [0.5, 0.5, 0.5] as Vec3));
        if (item.opacity !== undefined) {
          m.opacity = item.opacity;
          m.transparent = true;
        }
      }
      material = m;
      this.built.set(key, m);
    }
    return material;
  }

  /** Waits until everything asked for so far looks right, but not forever. */
  async ready(limit = 5000) {
    await Promise.race([Promise.allSettled([...this.pending]),
      new Promise((done) => setTimeout(done, limit))]);
  }

  /**
   * Forgets some materials, so that `get` reads them again. The old ones stay
   * usable until the returned function is called.
   * @param files whether to forget the texture files, too.
   */
  forget(which: (path: string) => boolean, files: boolean): () => void {
    const old: THREE.Material[] = [];
    for (const [key, material] of this.built) {
      const path = key.slice(0, key.indexOf('|'));
      if (!path || !which(path)) continue;
      this.built.delete(key);
      old.push(material);
    }
    for (const path of this.infos.keys()) if (which(path)) this.infos.delete(path);
    for (const path of this.unsupported) if (which(path)) this.unsupported.delete(path);
    const images = files ? [...this.images.values()] : [];
    if (files) {
      this.images.clear();
      this.missing.clear();
    }
    return () => {
      old.forEach(release);
      for (const image of images) void image.then((t) => t?.dispose());
    };
  }

  private async apply(m: THREE.MeshPhysicalMaterial, path: string, uvNames: string[]) {
    let info = this.infos.get(path);
    if (!info) this.infos.set(path, (info = usd.material(path, this.time)));
    const { shader, inputs } = await info;
    if (this.gone) return;
    if (shader !== 'UsdPreviewSurface') {
      this.unsupported.add(path);
      m.color.setRGB(0.5, 0.5, 0.5);
      this.changed();
      return;
    }

    const num = (name: string, fallback: number) => {
      const v = inputs[name]?.value;
      return typeof v === 'number' ? v : fallback;
    };
    const rgb = (name: string, target: THREE.Color, fallback: Vec3) => {
      const v = inputs[name]?.value;
      target.setRGB(...(Array.isArray(v) ? v : fallback));
    };
    rgb('diffuseColor', m.color, [0.18, 0.18, 0.18]);
    rgb('emissiveColor', m.emissive, [0, 0, 0]);
    m.roughness = num('roughness', 0.5);
    m.metalness = num('metallic', 0);
    m.ior = Math.min(Math.max(num('ior', 1.5), 1), 2.333);
    m.clearcoat = num('clearcoat', 0);
    m.clearcoatRoughness = num('clearcoatRoughness', 0.01);
    if (num('useSpecularWorkflow', 0)) {
      m.metalness = 0;
      rgb('specularColor', m.specularColor, [0, 0, 0]);
    }
    m.opacity = num('opacity', 1);
    m.alphaTest = num('opacityThreshold', 0);
    m.transparent = m.opacity < 1 && !m.alphaTest;

    const texture = async (input: TextureInput, srgb: boolean, gray: boolean) => {
      const image = await this.image(input.file);
      if (!image || this.gone) return null;
      const channel = 'rgba'.indexOf(input.output);
      let t = image.clone();
      if (gray && channel >= 0)
        t = isolate(image, channel, input.scale?.[channel] ?? 1, input.bias?.[channel] ?? 0);
      const space = input.sourceColorSpace;
      const linear = space === 'raw' || (space !== 'sRGB' && !srgb) ||
        image.type !== THREE.UnsignedByteType;
      t.colorSpace = linear ? THREE.NoColorSpace : THREE.SRGBColorSpace;
      t.wrapS = WRAP[input.wrapS ?? ''] ?? THREE.ClampToEdgeWrapping;
      t.wrapT = WRAP[input.wrapT ?? ''] ?? THREE.ClampToEdgeWrapping;
      t.channel = Math.max(0, uvNames.indexOf(input.uv ?? 'st'));
      t.anisotropy = this.anisotropy;
      if (input.transform) {
        const [sx, sy, degrees, tx, ty] = input.transform;
        const c = Math.cos(degrees * Math.PI / 180), s = Math.sin(degrees * Math.PI / 180);
        t.matrixAutoUpdate = false;
        t.matrix.set(c * sx, -s * sy, tx, s * sx, c * sy, ty, 0, 0, 1);
      }
      t.needsUpdate = true;
      return t;
    };
    const tinted = (color: THREE.Color, input: TextureInput) => {
      const [r, g, b] = input.scale ?? [1, 1, 1];
      color.setRGB(r, g, b);
    };

    const jobs: Promise<void>[] = [];
    const use = (name: string, srgb: boolean, gray: boolean,
      set: (t: THREE.Texture, input: TextureInput) => void) => {
      const input = inputs[name]?.texture;
      if (!input) return;
      jobs.push(texture(input, srgb, gray).then((t) => {
        if (t) set(t, input);
        else if (input.fallback && name === 'diffuseColor')
          m.color.setRGB(input.fallback[0], input.fallback[1], input.fallback[2]);
      }));
    };
    use('diffuseColor', true, false, (t, i) => { m.map = t; tinted(m.color, i); });
    use('emissiveColor', true, false, (t, i) => { m.emissiveMap = t; tinted(m.emissive, i); });
    use('roughness', false, true, (t) => { m.roughnessMap = t; m.roughness = 1; });
    use('metallic', false, true, (t) => { m.metalnessMap = t; m.metalness = 1; });
    use('occlusion', false, true, (t) => { m.aoMap = t; });
    use('normal', false, false, (t, i) => {
      m.normalMap = t;
      // The usual scale of 2 and bias of -1 is what three.js does by itself.
      m.normalScale.set((i.scale?.[0] ?? 2) / 2, (i.scale?.[1] ?? 2) / 2);
    });
    const opacity = inputs.opacity?.texture;
    if (opacity) {
      m.transparent = !m.alphaTest;
      m.opacity = 1;
      const shared = opacity.output === 'a' && opacity.file === inputs.diffuseColor?.texture?.file;
      if (!shared) use('opacity', false, true, (t) => { m.alphaMap = t; });
    } else if (inputs.diffuseColor?.texture) {
      // The alpha channel of a colour texture only counts when it is connected.
      m.onBeforeCompile = (s) => {
        s.fragmentShader = s.fragmentShader.replace('#include <map_fragment>',
          '#include <map_fragment>\n diffuseColor.a = opacity;');
      };
    }
    await Promise.all(jobs);
    if (this.gone) return;
    m.needsUpdate = true;
    this.changed();
  }

  dispose() {
    this.gone = true;
    this.built.forEach(release);
    for (const image of this.images.values()) void image.then((t) => t?.dispose());
  }
}
