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
- Draws meshes, basic shapes, curves, points, instances, skinned meshes and blend
  shapes, with UsdPreviewSurface materials, UsdLux lights, cameras and animation.

Not supported yet: moving prims to another parent, editing relationships, MaterialX,
subdivision (the control cage is drawn), UDIMs beyond the first tile, NURBS,
volumes, nested point instancers, and custom asset resolvers.

## Editing

The pencil in the layer list marks the layer that edits go to, whichever layer you
are looking at. It can be any layer, also a referenced one. With *Options > Always send
edits to the selected layer*, it follows along. Attribute values, keys, metadata,
variants, references, payloads and whether a prim is active can be changed. If a
stronger layer hides an edit, the page says so.

The handles in the 3D view move, rotate and scale the selected prim (W, E, R, and Q for
none; hold Ctrl for steps). They change the transform ops that the prim has, whatever
those are, and only add one if none fits.

The + next to the search adds prims, also from a file. Renaming (F2) and deleting (Del)
in the composed scene is the exception to the pencil: they change every layer that
mentions the prim, and whatever points to it. While you look at the layer with the
pencil, deleting only takes the prim out of that one.

Undo works for whatever changes a layer, because it is recorded inside of USD (see
`native/src/history.h`).

Nothing is written until you save. In Chrome and Edge, a scene opened from a file or
folder is then saved in place, each layer in the format it has. The page asks first,
and warns if a file was changed by something else in the meantime. Elsewhere,
changed layers are downloaded, several of them as a .zip. USD drops `#` comments from
the text files it writes.

*File > Reload from disk* picks up what other programs changed, and keeps the
selection and the view. The console lists what USD complains about and what was edited.

## Opening scenes

Browsers do not let a page follow a reference out of a single file. If a scene is
spread over several files, open its folder, or open the file and choose the
folder when asked. Chrome and Edge remember that folder. Paths from another
machine, such as `X:/show/Shot/tree.usd`, are found if you opened a folder
called `Shot`.

`?url=` opens a scene from the web, if its server allows it (CORS).

## Building

Needs Node 24, git, Python 3, CMake 3.27 or newer, Ninja and Bash (Git Bash on Windows).

```sh
npm install
npm run sdk    # compiles OpenUSD into .deps/, once
npm run core   # compiles native/src
npm run dev
```

`npm test` checks the core in Node. `npm run test:page` checks the page in
Chrome, after `npm run build` and with `npm run preview` running.

| Folder | Contents |
|---|---|
| `native/` | The C++ core: asset resolver, queries, edits, transforms, undo, and extraction of what to draw |
| `src/core/` | The worker that runs the core, its client, and the shared types |
| `src/files/` | Dialogs, drops, remembered folders, and looking up files by path |
| `src/viewport/` | The three.js renderer |
| `src/hierarchy.ts` | The rows of the hierarchy panel, folding and search |
| `src/edits.ts`, `src/saving.ts` | Changing layers, and putting them into files |
| `src/gizmo.ts`, `src/prims.ts` | Moving prims by hand, and adding, renaming and deleting them |
| `src/log.ts` | What the console lists |
| `src/ui/`, `src/app.ts` | The interface, and the state and actions behind it |
| `tools/make_sample.py` | Writes the sample scene |

OpenUSD is built without threads. Threads would need response headers that GitHub
Pages cannot send.
