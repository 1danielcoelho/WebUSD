# WebUSD

Open, inspect and edit USD scenes in the browser. Drop a file or a folder
on the page. There is no server: files are read on your computer and stay there.

**[Open the app](https://1danielcoelho.github.io/WebUSD/)**, or read the
[blog post](https://1danielcoelho.github.io/webusd/) about it.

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
- *View > Stage statistics* counts what a scene is made of, and lists what is largest in it.
- *View > Check the stage* finds mistakes by the rules of usdchecker, and files that are
  missing. It looks at the scene as it is now, with the variants that are selected, and can
  fix some of what it finds.

Not supported yet: shaders other than the ones under *Materials* below, subdivision (the control cage is drawn), UDIMs beyond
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

*Add…* below the hierarchy adds prims. Copying and pasting (Ctrl+C, Ctrl+X, Ctrl+V, Ctrl+D)
makes a full copy: everything that the scene says about the prim and the ones below it, from
all of its layers, goes into the layer with the pencil. What was a reference still is one. The
copy also goes to the clipboard as .usda text, for a text editor or another tab.

*Add…* below the layer stack adds a sublayer, new or from a file. A new one gets its file when
you save. Layers can be dragged to make them stronger or weaker, or below another one, and their
menu takes them out of the stack or shifts their times. This never deletes a file.

*Variants* in the property panel adds variants to a prim. The pencil next to one sends all edits
to the prim into it, until you click it again. API schemas are part of the metadata: *Edit…* next
to `apiSchemas` lists those that USD knows, and takes names of your own.

Renaming (F2) and deleting (Del)
in the composed scene is the exception to the pencil: they change every layer that
mentions the prim, and whatever points to it. So does dragging a prim below another one
in the hierarchy, which also keeps it where it is in the scene. While you look at the layer with the
pencil, deleting only takes the prim out of that one.

*Send opinion to layer…* in the menu of a property, a prim or metadata moves what one layer says
into another. Several opinions can go at once, along with everything below the prim, and they can
also go through a reference, into the file that the prim comes from. Times and paths are changed
to mean the same in the other layer. If a layer in between still wins, the page says so.

Undo works for whatever changes a layer, because it is recorded inside of USD (see
`native/src/history.h`). *History*, at the bottom of the window, lists all steps. A click
on one goes back or forth to it.

Nothing is written until you save. In Chrome and Edge, a scene opened from a file or
folder is then saved in place, each layer in the format it has. The page asks first,
and warns if a file was changed by something else in the meantime. Elsewhere,
changed layers are downloaded, several of them as a .zip. USD drops `#` comments, both
from the files that it reads and from text that you apply.

The menu of a layer saves just that one, or a copy of it with *Save as…*. The scene can then use the
copy instead, if it is inside the folder that you opened. *File > Export flattened* writes the whole
scene into a single file.

*File > Reload from disk* picks up what other programs changed, and keeps the
selection and the view.

## Materials

*View > Material purpose* picks between the bindings that a prim may have for previews and for
final renders, and *Render context* between the surfaces that a material may have for different
renderers. MaterialX and Arnold standard surfaces, OpenPBR and glTF surfaces are drawn as the
UsdPreviewSurface that comes closest: colours, textures and the main sliders are taken over,
but not what node graphs compute. Where a material has no surface for the chosen context, the
universal one is drawn, or else any that can be. Others, such as PxrSurface or MDL, are grey.

A click on `material:binding` sets the material, for all purposes or for one of them.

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
than can be drawn, loading stops and says so. Text files are the exception to all this: USD
reads those as a whole, so a .usda of more than about 2.5 GB cannot be opened. `usdcat big.usda -o big.usdc`
helps. Copies of the same thing are drawn together,
textures get smaller the more there are, and only the 16 strongest lights are used.

## Opening scenes

Browsers do not let a page follow a reference out of a single file. If a scene is
spread over several files, open its folder, or open the file and choose the
folder when asked. Chrome and Edge remember that folder. Paths from another
machine, such as `X:/show/Shot/tree.usd`, are found if you opened a folder
called `Shot`. On Windows, browsers cannot read files whose whole path has 260 characters or more.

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
