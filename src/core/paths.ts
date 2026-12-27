// Prim paths, including those of prim specs inside of variants: /A{set=name}B.

/** The prims above a path, outermost first. Variant braces belong to a name. */
export function ancestors(path: string): string[] {
  const out: string[] = [];
  let braces = 0;
  for (let i = 1; i < path.length; ++i) {
    if (path[i] === '{') { if (!braces++) out.push(path.slice(0, i)); }
    else if (path[i] === '}') { --braces; if (i + 1 < path.length) out.push(path.slice(0, i + 1)); }
    else if (path[i] === '/' && !braces && path[i - 1] !== '}') out.push(path.slice(0, i));
  }
  return [...new Set(out)].filter((p) => p !== path);
}

/** Whether a composed prim is `top` or lies below it. */
export const isUnder = (path: string, top: string) =>
  path === top || path.startsWith(top === '/' ? '/' : top + '/');
