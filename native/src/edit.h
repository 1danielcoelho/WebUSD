// Changes to layers, with undo. Everything stays in memory until the page
// writes the result of exportLayer() to a file.
//
// Functions that take a layer id edit that layer directly. With an empty id
// they edit the composed prim, and the change goes to the edit target.
#pragma once

#include "core.h"

/// Makes a layer of the local stack receive the edits of composed prims.
void setTarget(const std::string& layerId);
/// Falls back to another edit target if the current one cannot be used any more.
void checkTarget();
SdfLayerHandle targetLayer();
/// Whether a layer cannot be edited, because it lies inside of a .usdz.
bool isLocked(const SdfLayerHandle& layer);

/// The edits return JSON: ok, or an error, and what else the user should know.
/// `text` is written like in a .usda file, except that strings, tokens and
/// asset paths go without quotes. With `merge`, the edit joins the last one, so
/// that dragging a slider can be undone in one go.
std::string setValue(const std::string& layerId, const std::string& prim, const std::string& name,
                     const std::string& text, double time, bool merge);
/// Removes a time sample, or the whole property if there is no time.
std::string removeValue(const std::string& layerId, const std::string& prim,
                        const std::string& name, double time);
std::string setMetadata(const std::string& layerId, const std::string& prim,
                        const std::string& key, const std::string& text);
std::string removeMetadata(const std::string& layerId, const std::string& prim,
                           const std::string& key);
/// Selects a variant. An empty name removes the selection.
std::string setVariant(const std::string& prim, const std::string& set, const std::string& name);
/// Removes a prim from a layer.
std::string removePrim(const std::string& layerId, const std::string& prim);

std::string undo();
std::string redo();
void clearHistory();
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
