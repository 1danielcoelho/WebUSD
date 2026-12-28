// Moving, rotating and scaling prims by hand.
//
// USD composes a transform out of any list of ops. Each tool changes the op that
// is meant for it, if there is one: a translate, a rotation around all three
// axes, a scale. Without one it changes a matrix op, and without that it adds an
// op of its own at the usual place. Everything else about the prim stays as it is.
#pragma once

#include "core.h"

#include "pxr/base/gf/matrix4d.h"

/// Where the tools for a prim go, as JSON (GizmoInfo in types.ts).
std::string gizmoInfo(const std::string& prim, double time);

/// Moves, rotates or scales a composed prim, in the edit target.
/// @param by relative to what was there before the first edit of the `gesture`.
/// To move, a vector in the space of the stage. To rotate, an axis in that space
/// and an angle in degrees. To scale, factors along the axes of the scale op.
/// @param step how exact a move has to be, in units of the stage.
std::string transformPrim(const std::string& prim, const std::string& tool,
                          const std::vector<double>& by, double step, double time, int gesture);

/// Makes up for a new parent, so that a prim stays where it was. Belongs into a
/// Transaction.
/// @param change from the space of the old parent to that of the new one.
void keepInPlace(const UsdStageRefPtr& stage, const SdfPath& prim, const GfMatrix4d& change, UsdTimeCode time);
