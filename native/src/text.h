// A layer as .usda text, whatever format its file has.
#pragma once

#include "core.h"

/// About how many characters the text of a layer has, to tell before it is written.
double textSize(const std::string& layerId);
std::string layerText(const std::string& layerId);

/// Makes a layer say what the text does, as one edit. Only what differs is changed.
/// Returns the same JSON as the functions in edit.h.
std::string setLayerText(const std::string& layerId, const std::string& text);

/// What USD has to say about a prim or a property: its own documentation, or
/// that of its schema.
/// @param layerId looks at the opinions of one layer only, if it is given.
/// @param name the property, or "" for the prim itself.
std::string documentation(const std::string& layerId, const std::string& prim, const std::string& name);
/// The same for a type of prims, or an API that is applied to them.
std::string schemaDocumentation(const std::string& type);
