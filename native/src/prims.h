// Adding, renaming and deleting prims, and what they reference.
//
// Like in edit.h, an empty layer id stands for the composed prim and the edit
// target. All of these return the JSON of an Answer.
#pragma once

#include "core.h"

/// Adds a prim below `parent`. If the name is taken, it gets a number.
/// @param asset a file for it to reference, or "".
std::string addPrim(const std::string& layerId, const std::string& parent, const std::string& name,
                    const std::string& type, const std::string& asset);

/// Renames or deletes a prim in every layer that it takes for the scene to stay
/// together, whatever the edit target is. References, relationships and
/// connections to it are updated as well.
std::string renamePrim(const std::string& layerId, const std::string& prim, const std::string& name);
/// Moves a prim below another one, in the same way. It stays where it is in space
/// at this time.
std::string reparentPrim(const std::string& layerId, const std::string& prim, const std::string& parent,
                         double time);
std::string deletePrim(const std::string& prim);
/// Removes what one layer says about a prim, and nothing else.
std::string removePrim(const std::string& layerId, const std::string& prim);

/// @param list "references" or "payload".
/// @param asset a full path, which gets written relative to the layer, or
/// whatever else USD should look for. "" stands for the layer itself.
/// @param target the prim in there, or "" for its default prim.
std::string addReference(const std::string& layerId, const std::string& prim, const std::string& list,
                         const std::string& asset, const std::string& target);
/// Removes the item with this index from a part of a list, such as "prepend".
std::string removeReference(const std::string& layerId, const std::string& prim,
                            const std::string& list, const std::string& op, int index);
