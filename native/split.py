"""Splits Python off the core, so that the page only gets it when the console is used.

    python split.py <folder with webusd.wasm and plain.wasm> <bin folder of LLVM> <output folder> <python library>... -- <core library>...

Writes webusd.wasm and webusd.python.wasm. The functions of the first that need the second
one call imports instead, which load it (src/core/worker.ts).
"""
import os
import pathlib
import re
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor

folder, tools, out = map(pathlib.Path, sys.argv[1:4])
rest = sys.argv[4:]
python, core = rest[:rest.index('--')], rest[rest.index('--') + 1:]


def names_in_wasm(path):
    """The names of all functions, from the name section."""
    data = path.read_bytes()

    def number(at):
        value = shift = 0
        while True:
            byte = data[at]
            at += 1
            value |= (byte & 127) << shift
            shift += 7
            if byte < 128:
                return value, at

    at = 8
    while at < len(data):
        kind = data[at]
        size, at = number(at + 1)
        end = at + size
        if kind == 0:
            length, inside = number(at)
            if data[inside:inside + length] == b'name':
                inside += length
                while inside < end:
                    part = data[inside]
                    size, inside = number(inside + 1)
                    if part == 1:
                        count, inside = number(inside)
                        for _ in range(count):
                            _, inside = number(inside)
                            length, inside = number(inside)
                            yield data[inside:inside + length].decode()
                            inside += length
                        return
                    inside += size
        at = end


def functions_of(libraries):
    out = set()
    for library in libraries:
        lines = subprocess.run([tools / 'llvm-nm', '--defined-only', '--demangle', library],
                               capture_output=True, text=True, encoding='utf-8').stdout.splitlines()
        for line in lines:
            parts = line.split(' ', 2)
            if len(parts) == 3 and parts[1] in 'TtWw':
                out.add(parts[2])
    return out


def binaryen(tool, *options):
    subprocess.run([tools / tool, *options, '--all-features', '--disable-custom-descriptors'], check=True)


# Local functions may share a name. This numbers them.
whole = folder / 'numbered.wasm'
binaryen('wasm-opt', folder / 'webusd.wasm', '-g', '-o', whole)
every = list(names_in_wasm(whole))


def base(name):
    return re.sub(r'_\d+$', '', name)


plain = set(map(base, names_in_wasm(folder / 'plain.wasm')))
in_core = functions_of(core)
in_python = functions_of(python)
keep = [n for n in every if base(n) in plain and not (n in in_python and n not in in_core)]


def escape(name):
    return ''.join(c if c.isascii() and (c.isalnum() or c in "!#$%&'*+-./:<=>?@^_`|~") else f'\\{ord(c):02x}'
                   for c in name)


listed, trial, profile = folder / 'keep.txt', folder / 'instrumented.wasm', folder / 'startup.profile'
listed.write_text('\n'.join(map(escape, keep)))
# Static initializers also need parts of Python's modules, which only a run can tell.
binaryen('wasm-split', whole, '--instrument', '-o', trial)
subprocess.run(['node', pathlib.Path(__file__).parent / 'startup.mjs', folder / 'webusd.js', trial, profile], check=True)
binaryen('wasm-split', whole, '--split', f'--profile={profile}', f'--keep-funcs=@{listed}', '--export-prefix=%',
         '--import-namespace=primary', '-o1', folder / 'first.wasm', '-o2', folder / 'second.wasm')


def optimize(names):
    # QUICK=1 is for trying things out. It takes a fraction of the time.
    binaryen('wasm-opt', folder / names[0], '-O0' if os.environ.get('QUICK') else '-O2', '--strip-debug', '-o', out / names[1])


parts = [('first.wasm', 'webusd.wasm'), ('second.wasm', 'webusd.python.wasm')]
list(ThreadPoolExecutor().map(optimize, parts))
for _, name in parts:
    print(f'{name}: {(out / name).stat().st_size / 1e6:.1f} MB')
