// Takes parts of layers out of them, so that they mean the same anywhere, and puts
// several of these together.
#pragma once

#include "core.h"

#include "pxr/usd/sdf/layer.h"
#include "pxr/usd/sdf/layerOffset.h"

#include <functional>

/// The prim that holds what was taken out, with a name that no path in a scene starts with.
SdfPath holder();
/// A layer with only that prim.
SdfLayerRefPtr emptyLayer();

/// An asset path of a layer, the way it leads to the same file from anywhere.
std::string anchored(const SdfLayerHandle& layer, const std::string& path);

/// Tells where a path leads in another place. An empty path leaves it out there.
using PathMap = std::function<SdfPath(const SdfPath&)>;

/// What one layer says about a prim, in a layer of its own. Asset paths in there are full.
/// @param to where the prim goes, below holder().
/// @param toStage finds out where paths lead that go out of the prim.
/// @param source the file that a reference without a file is about, or "" to leave it alone.
/// @param items leaves out the rest. See copyItems().
/// @param sameFolder leaves asset paths the way they are.
SdfLayerRefPtr extract(const SdfLayerHandle& from, const SdfPath& path, const SdfPath& to,
                       const PathMap& toStage, const std::string& source,
                       const std::vector<std::string>* items = nullptr, bool sameFolder = false);

/// Copies some of what a layer says about a prim: ".radius" is a property, "kind" is metadata.
void copyItems(const SdfLayerHandle& from, const SdfPath& path, const SdfLayerHandle& layer, const SdfPath& to,
               const std::vector<std::string>& items);

/// Changes where targets, connections, inherits and specializes lead, for a prim and all below it.
void modifyPaths(const SdfLayerHandle& layer, const SdfPath& below, const PathMap& f);

/// A layer, and how its times are shifted.
using Part = std::pair<SdfLayerRefPtr, SdfLayerOffset>;
/// Makes one layer out of several, of which the first is the strongest.
SdfLayerRefPtr merge(const std::vector<Part>& parts);
