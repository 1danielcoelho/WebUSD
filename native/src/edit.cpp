#include "edit.h"
#include "history.h"

#include "pxr/base/tf/errorMark.h"
#include "pxr/base/tf/stringUtils.h"
#include "pxr/usd/ar/packageUtils.h"
#include "pxr/usd/pcp/layerStack.h"
#include "pxr/usd/pcp/node.h"
#include "pxr/usd/sdf/assetPath.h"
#include "pxr/usd/sdf/attributeSpec.h"
#include "pxr/usd/sdf/fileFormat.h"
#include "pxr/usd/sdf/layer.h"
#include "pxr/usd/sdf/namespaceEdit.h"
#include "pxr/usd/sdf/primSpec.h"
#include "pxr/usd/sdf/schema.h"
#include "pxr/usd/sdf/types.h"
#include "pxr/usd/sdf/usdFileFormat.h"
#include "pxr/usd/usd/attribute.h"
#include "pxr/usd/usd/editContext.h"
#include "pxr/usd/usd/editTarget.h"
#include "pxr/usd/usd/prim.h"
#include "pxr/usd/usd/primCompositionQuery.h"
#include "pxr/usd/usd/resolveInfo.h"
#include "pxr/usd/usd/variantSets.h"

#include <algorithm>

namespace {

/// The layer that edits go to. Not always one of the local layers.
std::string gTarget;

void removeSpec(const SdfLayerHandle& layer, const SdfPath& path) {
    if (!layer->HasSpec(path)) return;
    SdfBatchNamespaceEdit batch;
    batch.Add(SdfNamespaceEdit::Remove(path));
    layer->Apply(batch);
}

// ---------------------------------------------------------------- results

std::string fail(const std::string& why) {
    return Json().beginObj().kv("ok", false).kv("error", why).endObj().out;
}
/// Collects what USD complained about while this exists, instead of logging it.
struct Complaints {
    TfErrorMark mark;
    std::string take(const std::string& otherwise) {
        const std::string text = mark.IsClean() ? otherwise : mark.begin()->GetCommentary();
        mark.Clear();
        return text;
    }
};

/// Result of an edit to a composed prim. The layer whose opinion wins instead
/// is what makes an edit seem to do nothing.
std::string done(const SdfLayerHandle& winner = {}, const SdfLayerHandle& target = {},
                 size_t hiddenSamples = 0, const SdfLayerHandle& hiddenIn = {}) {
    Json j;
    j.beginObj().kv("ok", true);
    if (winner && winner != target) j.kv("winner", winner->GetIdentifier());
    if (hiddenSamples) j.kv("hiddenSamples", hiddenSamples).kv("hiddenIn", hiddenIn->GetIdentifier());
    return j.endObj().out;
}

bool hasValue(const SdfPropertySpecHandle& s) {
    return s->HasDefaultValue() || s->HasField(SdfFieldKeys->TimeSamples) ||
           s->HasField(SdfFieldKeys->Spline);
}

/// The strongest prim spec that has a field.
template <class F> SdfLayerHandle strongest(const UsdPrim& p, F has) {
    for (const auto& s : p.GetPrimStack()) if (has(s)) return s->GetLayer();
    return {};
}

// ---------------------------------------------------------------- text

bool isPlainText(const SdfValueTypeName& t) {
    return t == SdfValueTypeNames->String || t == SdfValueTypeNames->Token ||
           t == SdfValueTypeNames->Asset;
}

/// Reads a value by letting USD parse a tiny layer that contains it.
bool parse(const SdfValueTypeName& type, const std::string& text, VtValue* out) {
    if (type == SdfValueTypeNames->String) { *out = VtValue(text); return true; }
    if (type == SdfValueTypeNames->Token) { *out = VtValue(TfToken(text)); return true; }
    if (type == SdfValueTypeNames->Asset) {
        *out = VtValue(SdfAssetPath(TfStringTrim(text, "@")));
        return true;
    }
    if (TfStringTrim(text).empty()) return false;
    TfErrorMark mark;
    SdfLayerRefPtr layer = SdfLayer::CreateAnonymous("value.usda");
    const bool read = layer->ImportFromString("#usda 1.0\nover \"x\"\n{\n    " +
        type.GetAsToken().GetString() + " v = " + text + "\n}\n");
    mark.Clear();
    const auto prim = read ? layer->GetPrimAtPath(SdfPath("/x")) : SdfPrimSpecHandle();
    const auto attr = prim ? layer->GetAttributeAtPath(SdfPath("/x.v")) : SdfAttributeSpecHandle();
    // Anything else in there means that the text was more than a value.
    if (!attr || prim->GetProperties().size() != 1 || !attr->HasDefaultValue() ||
        layer->GetRootPrims().size() != 1 || !prim->GetNameChildren().empty()) return false;
    *out = attr->GetDefaultValue();
    if (out->IsHolding<SdfValueBlock>() || text.find_first_of("\"'@") != std::string::npos)
        return true;
    // USD takes (1, 2) for a single number by ignoring the 2. So make sure that
    // the text has as many numbers as the value.
    size_t expected = out->IsArrayValued() ? out->GetArraySize() : 1;
    const SdfTupleDimensions dims = type.GetDimensions();
    for (size_t i = 0; i < dims.size; ++i) expected *= dims.d[i];
    return TfStringTokenize(text, " \t\r\n,()[]").size() == expected;
}

std::string print(const SdfValueTypeName& type, const VtValue& v) {
    if (v.IsHolding<std::string>()) return v.UncheckedGet<std::string>();
    if (v.IsHolding<TfToken>()) return v.UncheckedGet<TfToken>().GetString();
    if (v.IsHolding<SdfAssetPath>()) return v.UncheckedGet<SdfAssetPath>().GetAssetPath();
    SdfLayerRefPtr layer = SdfLayer::CreateAnonymous("value.usda");
    const auto attr = SdfAttributeSpec::New(SdfCreatePrimInLayer(layer, SdfPath("/x")), "v", type);
    attr->SetDefaultValue(v);
    std::string text;
    layer->ExportToString(&text);
    const size_t from = text.find(" v = ") + 5;
    return text.substr(from, text.rfind("\n}") - from);
}

/// Reads a metadata value. The field's fallback says what type it has.
bool parseField(const TfToken& key, const std::string& text, VtValue* out) {
    const VtValue& like = SdfSchema::GetInstance().GetFallback(key);
    if (like.IsHolding<std::string>()) *out = VtValue(text);
    else if (like.IsHolding<TfToken>()) *out = VtValue(TfToken(text));
    else if (like.IsHolding<bool>()) {
        if (text != "true" && text != "false") return false;
        *out = VtValue(text == "true");
    } else if (like.IsHolding<double>() || like.IsHolding<float>() || like.IsHolding<int>()) {
        char* end;
        const double x = strtod(text.c_str(), &end);
        if (text.empty() || *end || !std::isfinite(x)) return false;
        *out = like.IsHolding<double>() ? VtValue(x)
             : like.IsHolding<float>() ? VtValue(float(x)) : VtValue(int(x));
    } else {
        return false;
    }
    return true;
}

/// The layer to edit directly, or null with a reason.
SdfLayerHandle layerFor(const std::string& id, std::string* why) {
    const SdfLayerHandle layer = SdfLayer::Find(id);
    if (!layer) *why = "That layer is not loaded.";
    else if (isLocked(layer)) { *why = "Layers inside of a .usdz cannot be edited."; return {}; }
    return layer;
}

/// Everything an edit needs to know about where it goes: a place in a layer,
/// and the composed prim it is about unless it edits that layer directly.
struct Place {
    std::string why;          // not empty if this cannot be edited
    SdfLayerHandle layer;
    SdfPath path;             // of the prim, in the layer
    UsdPrim prim;
    UsdEditTarget target;

    Place(const std::string& id, const std::string& primPath) : path(primPath) {
        if (!id.empty()) {
            layer = layerFor(id, &why);
            return;
        }
        prim = gStage->GetPrimAtPath(path);
        why = editTargetFor(prim, &target);
        layer = target.GetLayer();
        path = target.MapToSpecPath(path);
    }
    explicit operator bool() const { return why.empty(); }
};

}  // namespace

// ---------------------------------------------------------------- target

bool isLocked(const SdfLayerHandle& layer) {
    return layer->GetFileFormat()->IsPackage() || ArIsPackageRelativePath(layer->GetIdentifier());
}

SdfLayerHandle targetLayer() { return SdfLayer::Find(gTarget); }

void setTarget(const std::string& id) {
    const std::string last = gTarget;
    gTarget = id;
    checkTarget();
    if (gTarget == id || last.empty()) return;
    gTarget = last;
    checkTarget();
}

void checkTarget() {
    if (!gStage) return;
    SdfLayerHandle layer = gTarget.empty() ? SdfLayerHandle() : SdfLayer::Find(gTarget);
    const auto used = gStage->GetUsedLayers();
    if (!layer || isLocked(layer) || std::find(used.begin(), used.end(), layer) == used.end())
        layer = gStage->GetRootLayer();
    if (isLocked(layer)) layer = gStage->GetSessionLayer();
    gTarget = layer->GetIdentifier();
}

std::string editTargetFor(const UsdPrim& prim, UsdEditTarget* out) {
    if (!prim) return "There is no such prim.";
    if (prim.IsInstanceProxy() || prim.IsInPrototype())
        return "This prim is part of an instance. Edit it in a layer that it comes from.";
    const SdfLayerHandle layer = targetLayer();
    if (gStage->HasLocalLayer(layer)) {
        // This also maps the times of layers that are shifted or stretched.
        *out = gStage->GetEditTargetForLocalLayer(layer);
        return "";
    }
    // Through a reference, the prim may have another path in the layer.
    bool found = false;
    if (!prim.IsPseudoRoot()) {
        for (const auto& arc : UsdPrimCompositionQuery(prim).GetCompositionArcs()) {
            const PcpNodeRef node = arc.GetTargetNode();
            if (!node.GetLayerStack()->HasLayer(layer)) continue;
            const bool has = layer->HasSpec(node.GetPath());
            if (has || !found) *out = UsdEditTarget(layer, node);
            found = true;
            if (has) break;
        }
    }
    return found ? "" : prim.IsPseudoRoot()
        ? "Metadata of the stage can only be set in its root layer."
        : "Edits go to " + layer->GetDisplayName() + ", which this prim does not come from.";
}

// ---------------------------------------------------------------- edits

std::string setValue(const std::string& id, const std::string& primPath, const std::string& name,
                     const std::string& text, double t, int gesture) {
    const Place at(id, primPath);
    if (!at) return fail(at.why);
    const SdfPath path = at.path.AppendProperty(TfToken(name));
    const UsdAttribute attr = at.prim ? at.prim.GetAttribute(TfToken(name)) : UsdAttribute();
    const SdfAttributeSpecHandle spec = at.layer->GetAttributeAtPath(path);
    if (at.prim ? !attr : !spec) return fail("There is no such attribute.");
    const SdfValueTypeName type = attr ? attr.GetTypeName() : spec->GetTypeName();
    VtValue v;
    if (!parse(type, text, &v))
        return fail("This is not a valid " + type.GetAsToken().GetString() + ".");

    Complaints complaints;
    Transaction step("Set " + name + " on " + at.path.GetName(), gesture);
    if (!attr) {
        if (std::isnan(t)) spec->SetDefaultValue(v);
        else at.layer->SetTimeSample(path, t, v);
        if (!complaints.mark.IsClean()) return fail(complaints.take(""));
        step.commit();
        return done();
    }

    // Where this layer already has keys, set one. Otherwise set a plain value.
    const bool keyed = !std::isnan(t) && at.layer->GetNumTimeSamplesForPath(path) > 0;
    // A plain value in a stronger layer replaces all keys of the weaker ones.
    SdfLayerHandle animatedIn;
    const size_t samples = attr.GetNumTimeSamples();
    if (samples && !keyed)
        for (const auto& s : attr.GetPropertyStack(toTime(t)))
            if (hasValue(s)) { animatedIn = s->GetLayer(); break; }
    {
        UsdEditContext context(gStage, at.target);
        if (!attr.Set(v, keyed ? UsdTimeCode(t) : UsdTimeCode::Default()))
            return fail(complaints.take("USD did not accept this value."));
    }
    step.commit();
    SdfLayerHandle winner;
    for (const auto& s : attr.GetPropertyStack(toTime(t)))
        if (hasValue(s)) { winner = s->GetLayer(); break; }
    const bool hides = animatedIn && animatedIn != at.layer && winner == at.layer;
    return done(winner, at.layer, hides ? samples : 0, animatedIn);
}

std::string removeValue(const std::string& id, const std::string& primPath,
                        const std::string& name, double t) {
    const Place at(id, primPath);
    if (!at) return fail(at.why);
    const SdfPath path = at.path.AppendProperty(TfToken(name));
    if (!at.layer->HasSpec(path)) return fail("The layer says nothing about this property.");
    Transaction step((std::isnan(t) ? "Remove " : "Remove a key of ") + name + " from " +
                     at.layer->GetDisplayName());
    if (std::isnan(t)) removeSpec(at.layer, path);
    else at.layer->EraseTimeSample(path, t);
    step.commit();
    return done();
}

static std::string editMetadata(const std::string& id, const std::string& primPath,
                                const std::string& name, const std::string* text, int gesture) {
    const Place at(id, primPath);
    if (!at) return fail(at.why);
    const TfToken key(name);
    const bool ofStage = at.path.IsAbsoluteRootPath();
    if (at.prim && ofStage && at.layer != gStage->GetRootLayer() &&
        at.layer != gStage->GetSessionLayer())
        return fail("Metadata of the stage can only be set in its root layer.");
    VtValue v;
    if (text && !parseField(key, *text, &v)) return fail("This is not a valid " + name + ".");
    Complaints complaints;
    Transaction step((text ? "Set " : "Remove ") + name +
                     (ofStage ? " of " + at.layer->GetDisplayName() : " on " + at.path.GetName()),
                     gesture);
    if (!at.layer->HasSpec(at.path)) SdfJustCreatePrimInLayer(at.layer, at.path);
    if (text) at.layer->SetField(at.path, key, v);
    else at.layer->EraseField(at.path, key);
    if (!complaints.mark.IsClean()) return fail(complaints.take(""));
    step.commit();
    const UsdPrim prim = at.prim && text ? gStage->GetPrimAtPath(SdfPath(primPath)) : UsdPrim();
    if (!prim) return done();
    return done(strongest(prim, [&](const auto& s) { return s->HasField(key); }), at.layer);
}
std::string setMetadata(const std::string& id, const std::string& prim, const std::string& key,
                        const std::string& text, int gesture) {
    return editMetadata(id, prim, key, &text, gesture);
}
std::string removeMetadata(const std::string& id, const std::string& prim, const std::string& key) {
    return editMetadata(id, prim, key, nullptr, 0);
}

std::string setVariant(const std::string& id, const std::string& path, const std::string& set,
                       const std::string& name) {
    const Place at(id, path);
    if (!at) return fail(at.why);
    Complaints complaints;
    Transaction step("Set variant " + set + " on " + at.path.GetName());
    if (at.prim) {
        UsdEditContext context(gStage, at.target);
        UsdVariantSet v = at.prim.GetVariantSet(set);
        if (!(name.empty() ? v.ClearVariantSelection() : v.SetVariantSelection(name)))
            return fail(complaints.take("USD did not accept this variant."));
    } else {
        const SdfPrimSpecHandle spec = at.layer->GetPrimAtPath(at.path);
        if (!spec) return fail("The layer has no such prim.");
        spec->SetVariantSelection(set, name);
    }
    step.commit();
    const UsdPrim prim = at.prim && !name.empty() ? gStage->GetPrimAtPath(SdfPath(path)) : UsdPrim();
    if (!prim) return done();
    return done(strongest(prim, [&](const auto& s) {
        return s->GetVariantSelections().count(set) > 0;
    }), at.layer);
}

std::string removePrim(const std::string& id, const std::string& path) {
    const Place at(id, path);
    if (!at) return fail(at.why);
    if (!at.layer->HasSpec(at.path) || !at.path.IsPrimPath()) return fail("Only prims can be removed.");
    Transaction step("Remove " + at.path.GetName() + " from " + at.layer->GetDisplayName());
    removeSpec(at.layer, at.path);
    step.commit();
    return done();
}

std::string undo() { return undoStep() ? done() : fail(""); }
std::string redo() { return redoStep() ? done() : fail(""); }

void forgetEdits() {
    clearHistory();
    gTarget.clear();
}

void writeEditState(Json& j) {
    j.kv("target", gTarget);
    writeHistory(j);
}

// ---------------------------------------------------------------- reading

std::string valueText(const std::string& id, const std::string& primPath,
                      const std::string& name, double t) {
    const SdfPath path = SdfPath(primPath).AppendProperty(TfToken(name));
    VtValue v;
    SdfValueTypeName type;
    if (id.empty()) {
        const UsdAttribute attr = gStage->GetAttributeAtPath(path);
        if (!attr) return "null";
        type = attr.GetTypeName();
        attr.Get(&v, toTime(t));
    } else {
        const SdfLayerHandle layer = SdfLayer::Find(id);
        const auto spec = layer ? layer->GetAttributeAtPath(path) : SdfAttributeSpecHandle();
        if (!spec) return "null";
        type = spec->GetTypeName();
        if (std::isnan(t)) v = spec->GetDefaultValue();
        else layer->QueryTimeSample(path, t, &v);
    }
    if (v.IsArrayValued() && v.GetArraySize() > 2000) return "null";
    Json j;
    j.val(v.IsEmpty() ? std::string() : print(type, v));
    return j.out;
}

std::string timeSamples(const std::string& id, const std::string& primPath, const std::string& name) {
    const SdfPath path = SdfPath(primPath).AppendProperty(TfToken(name));
    Json j;
    j.beginArr();
    if (const SdfLayerHandle layer = SdfLayer::Find(id)) {
        size_t n = 0;
        for (double t : layer->ListTimeSamplesForPath(path)) {
            VtValue v;
            layer->QueryTimeSample(path, t, &v);
            j.beginObj().kv("time", t).kv("value", preview(v));
            if (v.IsArrayValued()) j.kv("size", v.GetArraySize());
            j.endObj();
            if (++n == 500) break;
        }
    }
    j.endArr();
    return j.out;
}

// ---------------------------------------------------------------- saving

std::string exportLayer(const std::string& id) {
    const SdfLayerHandle layer = SdfLayer::Find(id);
    if (!layer || isLocked(layer)) return "";
    const std::string ext = TfStringGetSuffix(id);
    const std::string file = "/tmp/webusd-export." + ext;
    SdfLayer::FileFormatArguments args;
    // A .usd file can be text or binary. Without this it would become binary.
    if (ext == "usd")
        args["format"] = SdfUsdFileFormat::GetUnderlyingFormatForLayer(*layer).GetString();
    return layer->Export(file, "", args) ? file : "";
}

void markSaved(const std::string& id) { noteSaved(id); }
