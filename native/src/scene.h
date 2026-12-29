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

/// UsdPreviewSurface inputs of a material as JSON (MaterialInfo in types.ts).
std::string materialInfo(const std::string& path, double time);

/// Forgets all items. Needed before the stage goes away.
void clearScene();
