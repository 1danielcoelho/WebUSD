// The API schemas that are applied to a prim.
#pragma once

#include "core.h"

/// What is applied, what comes with the type of the prim, and all schemas that could
/// be applied, as JSON (Schemas in src/core/types.ts).
std::string apiSchemas(const std::string& layerId, const std::string& prim);
/// Applies a schema or takes it away. Like in edit.h, this returns an Answer.
/// @param name such as "PhysicsRigidBodyAPI", or "CollectionAPI:lights" for one of many. It may
/// also be one that USD does not know.
std::string applySchema(const std::string& layerId, const std::string& prim, const std::string& name, bool on);
