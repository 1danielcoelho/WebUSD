// Loads payloads piece by piece, so that large scenes show up bit by bit.
#pragma once

#include "core.h"

/// Forgets what is still to be loaded, and what is to stay out.
void resetLoading();

/// Plans to load all payloads at or below a prim, except for those that the
/// user unloaded or did not want to wait for. Returns how many there are.
/// @param soon puts them in front of everything else.
size_t wantPayloads(const SdfPath& root, bool soon = false);

/// Loads some of what is planned, for about as long as it is told. Returns the
/// prims that were loaded, how many are left, and the memory in use, as JSON.
std::string loadMore(double ms);

/// Plans to load payloads again whose files were not there the first time.
void retryPayloads(const std::vector<std::string>& prims);

/// Plans to load a prim and everything below it, ahead of everything else.
size_t loadPrim(const std::string& path);
/// Takes the payloads of a prim and of everything below it out of the scene.
size_t unloadPrim(const std::string& path);
/// Drops the plans, so that what is not loaded yet stays that way. Returns how
/// many payloads that are.
size_t stopLoading();

/// Whether a prim, or one below it, has a payload that is loaded, and one that is not, as
/// JSON: {"loaded", "unloaded"}.
std::string payloadsBelow(const std::string& path);

/// Boxes of the prims whose payload is not loaded, if they say how large they
/// are: path, matrix, min and max. At most `limit` of them.
std::string unloadedBoxes(double time, int limit);
