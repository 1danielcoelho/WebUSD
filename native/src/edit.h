// Changes to layers, with undo. Everything stays in memory until the page
// writes the result of exportLayer() to a file.
//
// Functions that take a layer id edit that layer directly. With an empty id
// they edit the composed prim, and the change goes to the edit target.
#pragma once

#include "core.h"

#include "pxr/usd/usd/editTarget.h"

/// Makes a layer receive the edits of composed prims. It can also be one that
/// is referenced; edits then only work on the prims that come from it. Does
/// nothing if the layer cannot be edited.
void setTarget(const std::string& layerId);
/// Falls back to another edit target if the current one cannot be used any more.
void checkTarget();
SdfLayerHandle targetLayer();
/// Makes edits to a prim, and to those below it, go into one of its variants. Lasts for as
/// long as that is selected. Without a set, they go to where they would otherwise.
std::string setVariantTarget(const std::string& prim, const std::string& set, const std::string& name);
/// Finds out how an edit to a composed prim gets into the target layer. Returns
/// why it cannot, or "".
std::string editTargetFor(const UsdPrim& prim, UsdEditTarget* out);
/// Whether a layer cannot be edited, because it lies inside of a .usdz.
bool isLocked(const SdfLayerHandle& layer);

/// The edits return JSON: ok, or an error, and what else the user should know.
/// `text` is written like in a .usda file, except that strings, tokens and
/// asset paths go without quotes. Edits with the same `gesture`, unless that is
/// zero, are undone in one go. A drag consists of many.
std::string setValue(const std::string& layerId, const std::string& prim, const std::string& name,
                     const std::string& text, double time, int gesture);
/// Removes a time sample, or the whole property if there is no time.
std::string removeValue(const std::string& layerId, const std::string& prim,
                        const std::string& name, double time);
/// Selects a variant. An empty name removes the selection.
std::string setVariant(const std::string& layerId, const std::string& prim,
                       const std::string& set, const std::string& name);
/// Adds an empty variant, along with its set if there is none, and selects it.
std::string addVariant(const std::string& layerId, const std::string& prim,
                       const std::string& set, const std::string& name);
/// Adds a key with the value that an attribute has at that time.
std::string addKey(const std::string& layerId, const std::string& prim, const std::string& name, double time);

/// Sets where a relationship or the connections of an attribute lead. This
/// replaces the whole list, whatever weaker layers say.
std::string setTargets(const std::string& layerId, const std::string& prim, const std::string& name,
                       const std::vector<std::string>& targets);
/// Binds a composed prim to a material. With an empty path, it says that there is none,
/// whatever weaker layers say.
/// @param purpose "preview", "full", or "" for all that have no binding of their own.
std::string bindMaterial(const std::string& prim, const std::string& material, const std::string& purpose);

std::string undo();
std::string redo();
/// Goes to the state right after a step, or to the first one for 0.
std::string jumpTo(int step);
/// Drops the history and the edit target.
void forgetEdits();
/// Writes the edit target, what can be undone, and the unsaved layers.
void writeEditState(Json& j);

/// A value the way setValue() wants it, or null if it is too long to edit.
std::string valueText(const std::string& layerId, const std::string& prim,
                      const std::string& name, double time);
/// The type of an attribute, such as "float3[]", or "".
std::string attributeType(const std::string& layerId, const std::string& prim, const std::string& name);
/// The time samples in one layer, as they are written there.
std::string timeSamples(const std::string& layerId, const std::string& prim, const std::string& name);

/// Writes a layer to a file in memory, in the format it came in. Returns the
/// path of that file, or "".
/// @param as another file that it is for, or "". The name tells the format. With a full
/// path, the paths in the layer change so that they still lead to the same files.
std::string exportLayer(const std::string& layerId, const std::string& as);
void markSaved(const std::string& layerId);
/// Writes the whole scene to a file in memory, as one layer without references. Returns
/// the path of that file, or "".
/// @param ext "usda" or "usdc".
std::string exportStage(const std::string& ext);
