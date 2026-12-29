# WebUSD

Open, inspect and edit USD scenes in the browser. Drop a file or a folder
on the page. There is no server: files are read on your computer and stay there.

It runs [OpenUSD](https://github.com/PixarAnimationStudios/OpenUSD) itself,
compiled to WebAssembly, so composition behaves as it does everywhere else. The
picture is drawn by a small three.js renderer and only approximates usdview.

## What it does

- Shows the layer stack, strongest first, and all referenced layers. Click a
  layer to see only what that layer says, as a hierarchy or as text. Mute it with
  the eye.
- Shows each property with the layer its value comes from, and every weaker opinion.
  Rest the mouse on a name to read what USD's schemas say about it.
- Draws meshes, basic shapes, curves, points, instances, skinned meshes and blend
  shapes, with UsdPreviewSurface materials, UsdLux lights, cameras and animation.

Not supported yet: MaterialX, subdivision (the control cage is drawn), UDIMs beyond
the first tile, NURBS, volumes, nested point instancers, and custom asset resolvers.

## Moving around

The left mouse button orbits, the middle one pans, and the wheel zooms. While the right
one is held, the mouse looks around, W A S D fly, Q and E go down and up, and the wheel
sets the speed. F frames the selection and Ctrl+A everything. *Help > Controls* lists the
rest.

Layers, prims and properties have a menu on the right mouse button.

## Editing

The pencil in the layer list marks the layer that edits go to, whichever layer you
are looking at. It can be any layer, also a referenced one. With *Options > Always send
edits to the selected layer*, it follows along. Attribute values, keys, metadata,
variants, references, payloads, relationships, materials and whether a prim is active can be changed. If a
stronger layer hides an edit, the page says so.

*Add…* in the property panel adds properties and metadata, also metadata of a property.
Metadata of your own can have any name and type. It goes into `customData`
(`customLayerData` for a layer), the place that USD has for it, where every other program
can read it. A name like `mygroup:size` puts it into a dictionary in there.

*Text*, at the top left of the view, shows a layer as .usda, whatever format its file has.
The text can be edited. *Apply changes* (Ctrl+Enter) puts it into the layer as one step to
undo, and until then it counts as an unsaved change. A layer of more than about
200 million characters is too long to show.

The handles in the 3D view move, rotate and scale the selected prim (W, E, R, and Q for
none; hold Ctrl for steps). They change the transform ops that the prim has, whatever
those are, and only add one if none fits.

The + next to the search adds prims, also from a file. Renaming (F2) and deleting (Del)
in the composed scene is the exception to the pencil: they change every layer that
mentions the prim, and whatever points to it. So does dragging a prim below another one
in the hierarchy, which also keeps it where it is in the scene. While you look at the layer with the
pencil, deleting only takes the prim out of that one.

Undo works for whatever changes a layer, because it is recorded inside of USD (see
`native/src/history.h`). *History*, at the bottom of the window, lists all steps. A click
on one goes back or forth to it.

Nothing is written until you save. In Chrome and Edge, a scene opened from a file or
folder is then saved in place, each layer in the format it has. The page asks first,
and warns if a file was changed by something else in the meantime. Elsewhere,
changed layers are downloaded, several of them as a .zip. USD drops `#` comments, both
from the files that it reads and from text that you apply.

*File > Reload from disk* picks up what other programs changed, and keeps the
selection and the view.

## Console

The console lists what USD complains about and what was edited. It also runs Python, with
USD's own modules (`Usd`, `UsdGeom`, `Sdf`, …) on the open scene:

```py
for p in stage.Traverse():
    if p.IsA(UsdGeom.Sphere):
        UsdGeom.Sphere(p).GetRadiusAttr().Set(0.5)
```

As in usdview, there is `stage`, `prim`, `prims`, `frame` and the useful part of
`usdviewApi`. `help` lists them. Tab completes names and prim paths. *Run file…* runs a
`.py` file, and so does dropping one on the page.

Changes go to the layer with the pencil. A run is one step to undo, whatever it changed,
also in layers that the script opened itself. Scripts cannot
write to your disk; saving stays with the page. There is Python's standard library, but
nothing else, such as numpy. The page cannot stop a script that never ends.

Python is about 7 MB and is only downloaded once the console is used.

## Large scenes

Files are read in pieces, as USD asks for them, so their size on disk hardly matters.
The scene is there before its payloads are. Those come in while you look around, and show
up as boxes until then. *Stop* leaves out the rest. A click on *pay* next to a prim in the
hierarchy loads or unloads its payloads. With *Options > Load payloads when opening a scene*
switched off, they all wait for that.

A page can have 4 GB of memory for USD. When that gets tight, or there is more geometry
than can be drawn, loading stops and says so. Copies of the same thing are drawn together,
textures get smaller the more there are, and only the 16 strongest lights are used.

## Opening scenes

Browsers do not let a page follow a reference out of a single file. If a scene is
spread over several files, open its folder, or open the file and choose the
folder when asked. Chrome and Edge remember that folder. Paths from another
machine, such as `X:/show/Shot/tree.usd`, are found if you opened a folder
called `Shot`.

*Options > Interpolate between keys* is USD's choice between linear and held
interpolation. It is not stored in the scene.

`?url=` opens a scene from the web, if its server allows it (CORS).

## Building

Needs Node 24, git, Python 3.14, CMake 3.27 or newer, Ninja and Bash (Git Bash on Windows).

```sh
npm install
npm run sdk    # compiles OpenUSD into .deps/ and gets Python, once
npm run core   # compiles native/src
npm run dev
```

`npm test` checks the core in Node. `npm run test:page` checks the page in
Chrome, after `npm run build` and with `npm run preview` running, or in Firefox with
`BROWSER=firefox`.

| Folder | Contents |
|---|---|
| `native/` | The C++ core: asset resolver, queries, edits, transforms, undo, extraction of what to draw, and Python |
| `src/core/` | The worker that runs the core, its client, and the shared types |
| `src/files/` | Dialogs, drops, remembered folders, and looking up files by path |
| `src/viewport/` | The three.js renderer |
| `src/hierarchy.ts` | The rows of the hierarchy panel, folding and search |
| `src/edits.ts`, `src/saving.ts` | Changing layers, and putting them into files |
| `src/gizmo.ts`, `src/prims.ts` | Moving prims by hand, and adding, renaming, reparenting and deleting them |
| `native/python/` | What the console adds to Python |
| `native/split.py` | Splits the core in two, so that Python only comes when it is needed |
| `src/log.ts` | What the console lists |
| `src/usdaError.ts` | Makes sense of what USD says about text that it cannot read |
| `src/ui/`, `src/app.ts` | The interface, and the state and actions behind it |
| `tools/make_sample.py` | Writes the sample scene |

OpenUSD is built without threads. Threads would need response headers that GitHub
Pages cannot send.

Python is CPython as built by [Pyodide](https://pyodide.org), linked into the core.
