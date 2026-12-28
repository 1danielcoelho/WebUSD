"""What the console of WebUSD runs its commands with."""
import ast
import gc
import inspect
import json
import keyword
import linecache
import re
import sys
import traceback

from pxr import Sdf, Tf, Usd

HELP = """This is Python with USD's own modules, working on the open scene:

  stage                  the Usd.Stage
  prim, prims            the selected prim, and all selected ones
  frame                  the time that is shown
  usdviewApi             stage, prim, selectedPrims, frame and so on, as in usdview
  select(prim or path)   selects something in the page

Usd, UsdGeom, UsdShade, UsdLux, UsdSkel, UsdUtils, Sdf, Gf, Vt and Tf are imported.
Changes go to the layer with the pencil, which is the stage's edit target. One run is
one step to undo. Enter runs a line, Shift+Enter starts a new one, Tab completes.

  for p in stage.Traverse():
      if p.IsA(UsdGeom.Sphere): UsdGeom.Sphere(p).GetRadiusAttr().Set(0.5)

help(anything) explains anything, such as help(UsdGeom.Sphere)."""


class _Output:
    """Takes the place of stdout and stderr."""
    encoding = 'utf-8'

    def __init__(self, level, parts):
        self.level, self.parts = level, parts

    def write(self, text):
        if self.parts and self.parts[-1][0] == self.level:
            self.parts[-1][1].append(text)
        else:
            self.parts.append((self.level, [text]))
        return len(text)

    def flush(self):
        pass

    def isatty(self):
        return False


class _Help:
    def __repr__(self):
        return HELP

    def __call__(self, *about):
        if not about:
            print(HELP)
            return
        import pydoc
        print(pydoc.plain(pydoc.render_doc(about[0], title='%s')))


class _Selection:
    """Stands for usdviewApi.dataModel.selection."""

    def __init__(self, api):
        self._api = api

    def getPrims(self):
        return self._api.selectedPrims

    def getPrimPaths(self):
        return self._api.selectedPaths

    def getFocusPrim(self):
        return self._api.prim

    def clearPrims(self):
        _select([])

    def setPrim(self, prim):
        _select([prim])

    def setPrimPath(self, path):
        _select([path])

    addPrim, addPrimPath = setPrim, setPrimPath


class _DataModel:
    def __init__(self, api):
        self.selection = _Selection(api)
        self._api = api

    stage = property(lambda self: self._api.stage)
    currentFrame = property(lambda self: self._api.frame)


class _Api:
    """The part of usdview's API that makes sense here."""

    def __init__(self):
        self.stage, self.selectedPrims, self.frame = None, [], Usd.TimeCode.Default()
        self.dataModel = _DataModel(self)

    prim = property(lambda self: self.selectedPrims[0] if self.selectedPrims else None)
    selectedPaths = property(lambda self: [p.GetPath() for p in self.selectedPrims])
    stageIdentifier = property(lambda self: self.stage.GetRootLayer().identifier)

    def PrintStatus(self, text):
        print(text)

    def UpdateGui(self):
        pass


_api = _Api()
_names = {}
_selected = None


def _select(prims):
    global _selected
    paths = [Sdf.Path(p.GetPath() if hasattr(p, 'GetPath') else p) for p in prims]
    for p in paths:
        if not _api.stage.GetPrimAtPath(p):
            raise ValueError(f'There is no prim at {p}.')
    _selected = [str(p) for p in paths]


def select(prim):
    """Selects a prim in the page, or a list of them."""
    _select(prim if isinstance(prim, (list, tuple)) else [prim] if prim else [])


def _start():
    _names.clear()
    _names.update(__name__='__main__', __builtins__=__builtins__, usdviewApi=_api, select=select, help=_Help())
    exec('from pxr import Gf, Kind, Sdf, Tf, Usd, UsdGeom, UsdLux, UsdShade, UsdSkel, UsdUtils, Vt', _names)


def forget():
    _start()
    _api.stage, _api.selectedPrims = None, []
    sys.last_exc = None
    gc.collect()


def run(code, file, stage, prims, time, elsewhere):
    """Runs code, and returns a JSON object with

    output: list of [level, text], in the order in which it was printed
    failed: whether it ended with an exception
    selected: list of paths, if it selected something
    """
    global _selected
    _selected = None
    _api.stage, _api.selectedPrims, _api.frame = stage, list(prims), time
    _names.update(stage=stage, prim=_api.prim, prims=list(prims), frame=time)
    sys.argv = [file]
    if file:
        _names['__file__'] = file
    else:
        _names.pop('__file__', None)
    parts, failed = [], False
    if elsewhere:
        parts.append(('warning', [f'{elsewhere} comes in through a reference, so this stage cannot send its edits '
                                  f'there. They go to {stage.GetEditTarget().GetLayer().GetDisplayName()}.\n']))
    before = sys.stdout, sys.stderr
    sys.stdout, sys.stderr = _Output('info', parts), _Output('error', parts)
    name = file or '<console>'
    linecache.cache[name] = len(code), None, code.splitlines(True), name
    try:
        tree = ast.parse(code, name)
        # The value of the last line is shown, like in a terminal.
        last = tree.body.pop() if not file and tree.body and isinstance(tree.body[-1], ast.Expr) else None
        exec(compile(tree, name, 'exec'), _names)
        if last:
            value = eval(compile(ast.Expression(last.value), name, 'eval'), _names)
            if value is not None:
                _names['_'] = value
                print(repr(value))
    except SystemExit as e:
        if e.code:
            print(e.code, file=sys.stderr)
            failed = True
    except BaseException as e:
        failed = True
        # Without the lines of this file.
        trace = e.__traceback__ and e.__traceback__.tb_next
        if isinstance(e, SyntaxError):
            trace = None
        traceback.print_exception(type(e), e, trace)
        if isinstance(e, ModuleNotFoundError):
            print("Only USD's modules and those that Python itself comes with are here.", file=sys.stderr)
        if 'saving not allowed' in str(e):
            print('Scripts cannot write to your disk. Save with Ctrl+S or File > Save instead.', file=sys.stderr)
    finally:
        sys.stdout, sys.stderr = before
    return json.dumps({'output': [[level, ''.join(text).rstrip('\n')] for level, text in parts],
                       'failed': failed, 'selected': _selected})


def _signature(value):
    try:
        text = str(inspect.signature(value))
    except (TypeError, ValueError):
        return '()'
    return text if len(text) < 60 else '(…)'


def complete(text, stage):
    """What the end of the text could become: a list of [text to insert, what it is], and how
    much of the text that replaces."""
    path = re.search(r'''["'](/[^"'\s]*)$''', text)
    if path:
        parent, _, start = path[1].rpartition('/')
        above = stage.GetPrimAtPath(parent or '/')
        found = [[c.GetName(), c.GetTypeName()] for c in above.GetAllChildren()] if above else []
        if '.' in start:
            of, _, start = start.partition('.')
            owner = stage.GetPrimAtPath(f'{parent}/{of}')
            found = [[p.GetName(), ''] for p in owner.GetProperties()] if owner else []
    else:
        words = re.search(r'([\w.]*?)(\w*)$', text)
        owner, start = words[1].rstrip('.'), words[2]
        if words[1]:
            # Only looks at names and attributes, so that nothing is run by accident.
            parts = owner.split('.')
            value = _names.get(parts[0], __builtins__.get(parts[0]))
            for p in parts[1:]:
                value = getattr(value, p, None)
            if value is None:
                return '[[], 0]'
            found = []
            for n in dir(value):
                member = inspect.getattr_static(value, n, None)
                found.append([n, '()' if callable(getattr(type(member), '__call__', None)) and
                              not isinstance(member, property) else ''])
        else:
            names = {**__builtins__, **_names}
            found = [[n, '()' if callable(v) and not isinstance(v, type) else ''] for n, v in names.items()]
            found += [[k, ''] for k in keyword.kwlist]
    found = sorted((f for f in found if f[0].lower().startswith(start.lower()) and
                    (start.startswith('_') or not f[0].startswith('_'))), key=lambda f: f[0].lower())
    return json.dumps([found[:200], len(start)])


_start()
