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
std::string setMetadata(const std::string& layerId, const std::string& prim,
                        const std::string& key, const std::string& text, int gesture);
std::string removeMetadata(const std::string& layerId, const std::string& prim,
                           const std::string& key);
/// Selects a variant. An empty name removes the selection.
std::string setVariant(const std::string& layerId, const std::string& prim,
                       const std::string& set, const std::string& name);
/// Removes a prim from a layer.
std::string removePrim(const std::string& layerId, const std::string& prim);

std::string undo();
std::string redo();
/// Drops the history and the edit target.
void forgetEdits();
/// Writes the edit target, what can be undone, and the unsaved layers.
void writeEditState(Json& j);

/// A value the way setValue() wants it, or null if it is too long to edit.
std::string valueText(const std::string& layerId, const std::string& prim,
                      const std::string& name, double time);
/// The time samples in one layer, as they are written there.
std::string timeSamples(const std::string& layerId, const std::string& prim, const std::string& name);

/// Writes a layer to a file in memory, in the format it came in. Returns the
/// path of that file, or "".
std::string exportLayer(const std::string& layerId);
void markSaved(const std::string& layerId);
