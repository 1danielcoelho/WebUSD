// Small line icons, 16 by 16, drawn in the current text colour.
const PATHS = {
  xform: 'M8 2v6m0 0 5 3M8 8l-5 3',
  mesh: 'M8 1.8 13.5 5v6L8 14.2 2.5 11V5ZM2.5 5 8 8.2 13.5 5M8 8.2v6',
  scope: 'M1.8 4.2h4.4l1.4 1.6h6.6v7H1.8Z',
  light: 'M8 5.2a2.8 2.8 0 1 0 0 5.6 2.8 2.8 0 0 0 0-5.6M8 1v1.6M8 13.4V15M1 8h1.6M13.4 8H15M3 3l1.2 1.2M11.8 11.8 13 13M13 3l-1.2 1.2M4.2 11.8 3 13',
  camera: 'M1.8 4.5h8.4v7H1.8ZM10.2 7l4-2v6l-4-2',
  material: 'M8 2a6 6 0 1 0 0 12A6 6 0 0 0 8 2M4.4 8A3.6 3.6 0 0 1 8 4.4',
  skel: 'M4 12 12 4M2.6 12a1.4 1.4 0 1 0 2.8 0 1.4 1.4 0 0 0-2.8 0M10.6 4a1.4 1.4 0 1 0 2.8 0 1.4 1.4 0 0 0-2.8 0',
  variant: 'M4 2.5v11M4 6c0 3 7 1 7 5M9 9.4l2 2 2-2',
  prim: 'M8 6.2a1.8 1.8 0 1 0 0 3.6 1.8 1.8 0 0 0 0-3.6',
  instancer: 'M2.5 2.5h4v4h-4ZM9.5 2.5h4v4h-4ZM2.5 9.5h4v4h-4ZM9.5 9.5h4v4h-4Z',
  chevron: 'm6 4 4 4-4 4',
  go: 'M2 8h11.500M9 3.500 13.500 8 9 12.500',
  search: 'M7 2.5a4.5 4.5 0 1 0 0 9 4.5 4.5 0 0 0 0-9M10.3 10.3 14 14',
  close: 'm4 4 8 8M12 4l-8 8',
  eye: 'M1.5 8S4 3.6 8 3.6 14.5 8 14.5 8 12 12.4 8 12.4 1.5 8 1.5 8M8 6.2a1.8 1.8 0 1 0 0 3.6 1.8 1.8 0 0 0 0-3.6',
  hidden: 'M1.5 8S4 3.6 8 3.6 14.5 8 14.5 8 12 12.4 8 12.4 1.5 8 1.5 8M2.5 13.5l11-11',
  play: 'M4.5 2.8 13 8l-8.5 5.2Z',
  pause: 'M5 3v10M11 3v10',
  stack: 'M8 2 14.5 5.4 8 8.8 1.5 5.4ZM1.5 8.6 8 12l6.5-3.4',
  pencil: 'm3 13 .8-3L10.6 3.200a1.300 1.300 0 0 1 2.200 2.200L6 12.200Z',
  dot: 'M8 5.500a2.500 2.500 0 1 0 0 5 2.500 2.500 0 0 0 0-5',
  remove: 'M3 4.500h10M6.500 4.500V3h3v1.500M4.500 4.500l.6 8.500h5.800l.6-8.500',
  pointer: 'M4 2.200v10.600l2.900-2.700 1.800 3.900 1.700-.8-1.800-3.800H12.400Z',
  move: 'M8 1.500v13M1.500 8h13M6 3.500l2-2 2 2M6 12.500l2 2 2-2M3.500 6l-2 2 2 2M12.500 6l2 2-2 2',
  rotate: 'M13.200 9.600A5.500 5.500 0 1 1 13 6M13.400 2.600V6.200H9.800',
  scale: 'M2.500 8.500h5v5h-5ZM9.500 6.500l4-4M10 2.500h3.500V6',
  world: 'M8 1.800a6.200 6.200 0 1 0 0 12.400A6.200 6.200 0 0 0 8 1.800M1.800 8h12.400M8 1.800c-4 4-4 8.400 0 12.400M8 1.800c4 4 4 8.400 0 12.400',
  plus: 'M8 3v10M3 8h10',
  warning: 'M8 2 14.8 13.6H1.2ZM8 6.4v3.4M8 11.4v.4',
} as const;
export type IconName = keyof typeof PATHS;

export const Icon = ({ name, class: cls = '' }: { name: IconName; class?: string }) => (
  <svg class={`icon ${cls}`} viewBox="0 0 16 16" aria-hidden="true"><path d={PATHS[name]} /></svg>
);

export function primIcon(type: string): IconName {
  if (/Light/.test(type)) return 'light';
  if (/^(Mesh|Cube|Sphere|Cylinder|Cone|Capsule|Plane|BasisCurves|Points|Nurbs|GeomSubset)/.test(type)) return 'mesh';
  if (/^(Material|Shader|NodeGraph)$/.test(type)) return 'material';
  if (/^(Skel|Skeleton|BlendShape)/.test(type)) return 'skel';
  switch (type) {
    case 'Xform': return 'xform';
    case 'Scope': return 'scope';
    case 'Camera': return 'camera';
    case 'PointInstancer': return 'instancer';
    default: return 'prim';
  }
}
