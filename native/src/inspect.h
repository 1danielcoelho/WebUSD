// Read-only queries about the stage. Every function returns a JSON string;
// the shapes are declared in src/core/types.ts.
#pragma once

#include "core.h"

std::string stageInfo();
std::string layers();
std::string setLayerMuted(const std::string& id, bool muted);
std::string layerText(const std::string& id, bool full);

// The composed stage, or one layer if an id is given.
std::string findRows(const std::string& layerId, const std::string& query, int limit);

// The composed stage.
std::string primChildren(const std::string& path);
std::string primInfo(const std::string& path, double time);
std::string propertyInfo(const std::string& prim, const std::string& name, double time);
/// The paths of all materials.
std::string materials();
std::string primsTouchedBy(const std::string& layerId);
std::string primFromSpec(const std::string& layerId, const std::string& path);

// One layer on its own, before composition.
std::string specChildren(const std::string& layerId, const std::string& path);
std::string specInfo(const std::string& layerId, const std::string& path,
                     const std::string& primPath);
