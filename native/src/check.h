// Finds mistakes in the open scene with the rules of USD's own usdchecker.
#pragma once

#include "core.h"

/// Checks the scene for a while and returns JSON: how far it is, and at the end what it found
/// (Findings in src/core/types.ts). What instances share is only checked once.
/// @param restart starts from the beginning, instead of going on.
std::string checkStage(bool restart, double ms);

/// Repairs all that the last check found of one kind, in the edit target. The answer has
/// the number of prims that this was possible for as its value.
/// @param name of the kind, such as "MissingMaterialBindingAPI".
std::string fixAll(const std::string& name);
