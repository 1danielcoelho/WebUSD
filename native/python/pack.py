"""Packs Python's library and USD's modules into one .zip for the page.

    python pack.py <python lib folder> <folder with pxr> <output.zip>

Needs the same version of Python that the core is linked with, for its bytecode.
"""
import importlib._bootstrap_external as compiled
import pathlib
import sys
import zipfile

library, usd, out = map(pathlib.Path, sys.argv[1:])
if sys.version_info[:2] != (3, 14):
    sys.exit(f'pack.py has to run with Python 3.14, not {sys.version.split()[0]}')

# What makes no sense without a system around it, or is only for developing Python.
SKIP = {'test', 'tests', 'idlelib', 'tkinter', 'ensurepip', 'turtledemo', 'turtle.py', 'lib2to3',
        'venv', '__pycache__', 'site-packages', 'lib-dynload', 'curses', 'dbm', 'multiprocessing', 'concurrent',
        'sqlite3', 'ctypes', 'wsgiref', 'xmlrpc', 'unittest', 'asyncio', 'zipapp.py', 'pdb.py',
        'doctest.py', 'antigravity.py', 'this.py', 'webbrowser.py', 'usdGenSchema.py', 'usdInitSchema.py',
        'http', 'email', 'ftplib.py', 'imaplib.py', 'smtplib.py', 'poplib.py', 'ssl.py', 'mailbox.py',
        'nturl2path.py', 'pickletools.py', '_pydecimal.py', 'cProfile.py', 'pstats.py', 'profiling', 'tracemalloc.py',
        '_aix_support.py', '_android_support.py', '_ios_support.py', '_apple_support.py', '_osx_support.py'}

here = pathlib.Path(__file__).parent
files = {}
for root in (library, usd):
    for path in sorted(root.rglob('*.py')):
        parts = path.relative_to(root).parts
        if not SKIP.intersection(parts) and not parts[0].startswith('_sysconfigdata'):
            files['/'.join(parts)] = path
files['webusd_console.py'] = here / 'webusd_console.py'

with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED, compresslevel=9) as packed:
    for name, path in sorted(files.items()):
        source = path.read_bytes()
        code = compile(source, name, 'exec', dont_inherit=True, optimize=0 if 'webusd' in name else 2 if 'pxr' not in name else 0)
        # Checked against nothing, as the source is not there.
        data = bytes(compiled._code_to_hash_pyc(code, b'\0' * 8, False))
        packed.writestr(zipfile.ZipInfo(name + 'c', (2026, 1, 1, 0, 0, 0)), data, zipfile.ZIP_DEFLATED, 9)
print(f'{out}: {len(files)} modules, {out.stat().st_size / 1e6:.1f} MB')
