// Which layers a layer has as sublayers, and layers that are new.
//
// Like in edit.h, everything returns the JSON of an Answer. A sublayer is named by
// the layer that lists it, and by its place in that list, where the strongest is 0.
#pragma once

#include "core.h"

#include "pxr/usd/sdf/layer.h"

/// Adds a file that is already there.
std::string addSublayer(const std::string& parent, int index, const std::string& path);
/// Makes an empty layer, which gets a file once it is saved. The answer has its id
/// as `value`.
std::string newSublayer(const std::string& parent, int index, const std::string& path);
/// Takes a layer out of the list. Its file stays.
std::string removeSublayer(const std::string& parent, int index);
/// Puts another layer in the place of a sublayer, with the same shift of its times.
std::string swapSublayer(const std::string& parent, int index, const std::string& path);
/// Moves a sublayer to a place in the same list or in that of another layer.
std::string moveSublayer(const std::string& from, int index, const std::string& to, int at);
/// Shifts and stretches the times of a sublayer.
std::string setSublayerOffset(const std::string& parent, int index, double offset, double scale);

/// Remembers a layer that has no file yet.
void noteNew(const std::string& id);
/// The layers without a file that are in use.
std::vector<std::string> newLayers();
/// Whether a layer was made here and is not in use any more, so that it needs no file.
bool isAbandoned(const SdfLayerHandle& layer);
void noteHasFile(const std::string& id);
void forgetNewLayers();
