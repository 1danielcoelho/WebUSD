// What all edits have in common: where they go, and what they answer.
#pragma once

#include "edit.h"

#include "pxr/base/tf/errorMark.h"
#include "pxr/usd/sdf/layer.h"
#include "pxr/usd/sdf/propertySpec.h"
#include "pxr/usd/usd/attribute.h"
#include "pxr/usd/usd/prim.h"

/// Everything an edit needs to know about where it goes: a place in a layer,
/// and the composed prim it is about unless it edits that layer directly.
struct Place {
    std::string why;          // not empty if this cannot be edited
    SdfLayerHandle layer;
    SdfPath path;             // of the prim, in the layer
    std::string name;         // of the prim
    UsdPrim prim;
    UsdEditTarget target;

    Place(const std::string& layerId, const std::string& primPath);
    explicit operator bool() const { return why.empty(); }
};

/// The answer to an edit, as JSON.
struct Answer {
    /// The layer whose opinion wins over the edit, which makes it seem to do nothing.
    SdfLayerHandle winner;
    /// The edit replaces this many keys, from this layer.
    size_t hiddenSamples = 0;
    SdfLayerHandle hiddenIn;
    /// What was set, if the page cannot know that by itself.
    std::string value;
    /// Where a prim is afterwards: in the composed scene, and in the layer.
    std::string prim, spec;
    /// Layers that were changed, if the edit does not only go to the target.
    std::vector<std::string> layers;
};
std::string done(const Answer& answer = {});
std::string fail(const std::string& why);

/// Why a prim cannot have this name, or "".
std::string badName(const std::string& name);
/// Why nothing can be added below a place, or "". The other two are what it was made from.
std::string whyNoChildren(const Place& at, const std::string& layerId, const std::string& parentPath);
/// The name for a new prim below a place: this one, or with another number if it is taken.
std::string freeName(const Place& at, const std::string& name);
/// `path` relative to the file of a layer, the way that USD resolves it from there.
std::string relativeTo(const SdfLayerHandle& layer, const std::string& path);
std::string pathBetween(const std::string& file, const std::string& path);

/// While this exists, edits do not go into the variant that setVariantTarget() chose.
struct OutsideOfVariant {
    OutsideOfVariant();
    ~OutsideOfVariant();
};

/// Collects what USD complained about while this exists, instead of logging it.
struct Complaints {
    TfErrorMark mark;
    std::string take(const std::string& otherwise) {
        const std::string text = mark.IsClean() ? otherwise : mark.begin()->GetCommentary();
        mark.Clear();
        return text;
    }
};

inline bool hasValue(const SdfPropertySpecHandle& s) {
    return s->HasDefaultValue() || s->HasField(SdfFieldKeys->TimeSamples) ||
           s->HasField(SdfFieldKeys->Spline);
}

/// The strongest prim spec that has a field, unless that is in `target`.
template <class F>
SdfLayerHandle winnerOver(const SdfLayerHandle& target, const UsdPrim& p, F has) {
    for (const auto& s : p.GetPrimStack())
        if (has(s)) return s->GetLayer() == target ? SdfLayerHandle() : s->GetLayer();
    return {};
}

/// Values as text, the way they are written in a .usda file, except that strings,
/// tokens and asset paths go without quotes.
std::string print(const SdfValueTypeName& type, const VtValue& v);
bool parse(const SdfValueTypeName& type, const std::string& text, VtValue* out);
/// Sets an attribute of the composed prim: a key where the layer has keys, and a
/// plain value otherwise. Notes in the answer what gets in the way of that.
bool assign(const Place& at, const UsdAttribute& attr, const VtValue& v, double time, Answer* answer);
