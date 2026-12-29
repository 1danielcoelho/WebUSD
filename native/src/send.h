// Moving what one layer says about a prim into another layer.
#pragma once

#include "core.h"

/// Where opinions about a composed prim are, or could go: every layer of the scene itself, and
/// the places in referenced layers and in variants that say something about it. Strongest
/// first. Returns JSON (Sites in src/core/types.ts).
std::string sitesOf(const std::string& prim);

/// Moves opinions from one of these places to another, where they replace what was there.
/// Paths, times and files keep their meaning.
/// @param items ".radius" for a property, and "kind" for metadata. Ignored with `below`.
/// @param below moves everything about the prim, and about the prims below it.
/// @param keep leaves the originals where they are.
std::string sendOpinions(const std::string& prim, const std::string& fromLayer, const std::string& fromPath,
                         const std::string& toLayer, const std::string& toPath,
                         const std::vector<std::string>& items, bool below, bool keep);
