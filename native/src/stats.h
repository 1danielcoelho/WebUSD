// Numbers that tell what a scene is made of, and what makes it heavy.
#pragma once

#include "core.h"

/// Looks at every prim, also at those inside of instances, and reads how many faces
/// each mesh has. Returns JSON (Statistics in src/core/types.ts).
std::string statistics();
