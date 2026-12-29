// Metadata of prims, properties and layers.
//
// Dictionaries, such as customData, are taken apart: "customData:author:name" is
// the entry "name" in the dictionary "author" in there. A name that no program has
// declared is a field of its own type, "raw", whose text is copied to the file.
#pragma once

#include "core.h"

#include "pxr/usd/sdf/spec.h"

#include <functional>

/// Calls `f` with the key and the value of a field, or with those of all entries if
/// it is a dictionary.
void eachEntry(const std::string& key, const VtValue& value,
               const std::function<void(const std::string&, const VtValue&)>& f);
/// The type of a value that setMetadata() can change, or "".
std::string metaType(const std::string& key, const VtValue& value);
/// A value as text, the way that setMetadata() wants it.
std::string metaText(const VtValue& value);
/// Whether a spec has a field, or an entry of it.
bool hasMeta(const SdfSpecHandle& spec, const std::string& key);

/// @param prop a property of the prim, or "" for the prim itself.
/// @param type the type of a new entry of a dictionary, such as "string" or "int[]".
/// Everything else has a type already.
std::string setMetadata(const std::string& layerId, const std::string& prim, const std::string& prop,
                        const std::string& key, const std::string& type, const std::string& text, int gesture);
std::string removeMetadata(const std::string& layerId, const std::string& prim, const std::string& prop,
                           const std::string& key);

/// Adds an attribute of a type such as "color3f", or a "relationship".
/// @param text its value, or "".
std::string addProperty(const std::string& layerId, const std::string& prim, const std::string& name,
                        const std::string& type, bool isUniform, const std::string& text);

/// JSON object with the types there are for attributes, and for prims.
std::string typeNames();
