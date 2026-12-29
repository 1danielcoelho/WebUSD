// Copying and pasting prims.
//
// A copy has everything that the scene says about a prim itself, from all layers
// at once: what the layers of the scene say about it and, if a reference above it
// brought it in, what the layers behind that say. References on the prim and below
// it stay references.
#pragma once

#include "core.h"

/// Keeps a copy of a prim until the next one. The answer has its name as `value`.
/// @param layerId a layer to take it from, or "" for the composed prim.
std::string copyPrim(const std::string& layerId, const std::string& prim);
/// Adds the copy below another prim. If its name is taken, it gets a number.
std::string pastePrim(const std::string& layerId, const std::string& parent);
/// Copies a prim and pastes it next to itself, without touching the copy that is kept.
std::string duplicatePrim(const std::string& layerId, const std::string& prim);

/// The copy as a .usda text, or "" if it has more than this many characters.
std::string copyText(double longest);
/// Makes the prims of a .usda text the copy to paste.
std::string copyFromText(const std::string& text);
void forgetCopy();
