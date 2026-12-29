// Turns the composed stage into plain buffers for the three.js viewport.
#pragma once

#include "core.h"

#include <emscripten/val.h>

/// Walks the stage and returns every drawable, light and camera as JSON
/// (SceneItem[] in src/core/types.ts). Item ids stay valid until the next call.
std::string buildScene(double time);

/// Adds the items at and below prims that were just loaded, in the same form.
/// The ones from before keep their ids.
std::string extendScene(const std::vector<std::string>& prims);

/// Vertex buffers of one mesh, curve or point item.
emscripten::val geometry(int item);

/// Where the copies of items are that a point instancer draws.
emscripten::val instances(const std::vector<int>& items);

/// Moves the scene to `time`: new matrices and visibility for the items that
/// vary, and the ids of the items whose geometry has to be fetched again.
emscripten::val evaluate(double time);

/// Forgets where things are at the current time, for when USD answers differently than before.
void forgetTransforms();

/// Which bindings and which surfaces of the materials to draw. Not part of a scene, but up
/// to who looks at it.
/// @param purpose "preview", "full", or "" for the bindings without a purpose.
/// @param context a render context such as "mtlx" or "ri", or "" for the surface that is meant
/// for all renderers. Materials without the one asked for show another one.
void setMaterialView(const std::string& purpose, const std::string& context);
TfToken materialPurpose();

/// The inputs of a material as those of a UsdPreviewSurface, as JSON (MaterialInfo in types.ts).
std::string materialInfo(const std::string& path, double time);

/// Forgets all items. Needed before the stage goes away.
void clearScene();
