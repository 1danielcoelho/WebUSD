// The core comes in two files: Python has one of its own, which is only loaded
// when it is needed. native/split.py takes them apart.

export interface Parts {
  /** An option for createWebUSD. */
  instantiateWasm(imports: WebAssembly.Imports, done: (instance: WebAssembly.Instance) => void): object;
  /** Adds the part with Python. */
  add(module: WebAssembly.Module): void;
  added(): boolean;
}

/**
 * @param start instantiates the first part.
 * @param rest gets the second part right away. The first part calls something
 *   from the second one if split.py missed it, and it has to be there then.
 */
export function inParts(
  start: (imports: WebAssembly.Imports) => Promise<WebAssembly.Instance>,
  rest: (what: string) => WebAssembly.Module,
): Parts {
  let first: WebAssembly.Instance;
  let added = false;
  const add = (module: WebAssembly.Module) => {
    if (added) return;
    // This replaces the placeholders in the table of functions.
    new WebAssembly.Instance(module, { primary: first.exports });
    added = true;
  };
  const placeholders = new Proxy({}, {
    get: (_, index: string) => (...args: unknown[]) => {
      if (!added) add(rest(index));
      const table = first.exports.__indirect_function_table as WebAssembly.Table;
      return (table.get(Number(index)) as (...a: unknown[]) => unknown)(...args);
    },
  });
  return {
    instantiateWasm(imports, done) {
      start({ ...imports, 'placeholder.deferred': placeholders as WebAssembly.ModuleImports })
        .then((instance) => done(first = instance));
      return {};
    },
    add,
    added: () => added,
  };
}
