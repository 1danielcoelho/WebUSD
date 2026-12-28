#include "edit.h"

#include "pxr/base/tf/errorMark.h"
#include "pxr/base/tf/stringUtils.h"
#include "pxr/usd/ar/packageUtils.h"
#include "pxr/usd/sdf/assetPath.h"
#include "pxr/usd/sdf/attributeSpec.h"
#include "pxr/usd/sdf/changeBlock.h"
#include "pxr/usd/sdf/copyUtils.h"
#include "pxr/usd/sdf/fileFormat.h"
#include "pxr/usd/sdf/layer.h"
#include "pxr/usd/sdf/namespaceEdit.h"
#include "pxr/usd/sdf/primSpec.h"
#include "pxr/usd/sdf/schema.h"
#include "pxr/usd/sdf/types.h"
#include "pxr/usd/sdf/usdFileFormat.h"
#include "pxr/usd/usd/attribute.h"
#include "pxr/usd/usd/editTarget.h"
#include "pxr/usd/usd/prim.h"
#include "pxr/usd/usd/resolveInfo.h"
#include "pxr/usd/usd/variantSets.h"

#include <map>
#include <set>

namespace {

// ---------------------------------------------------------------- history

/// One step to undo. It either replaces a single field, or a whole spec with
/// everything below it, of which the copies are kept in small layers.
struct Edit {
    int id;
    std::string label;
    SdfLayerRefPtr layer;       // also keeps an edited layer from being dropped
    SdfPath path;
    TfToken field;              // empty if this is about the whole spec
    VtValue oldValue, newValue; // empty if there was none
    SdfLayerRefPtr oldSpec, newSpec;
};
std::vector<Edit> gDone, gUndone;
int gNextId = 1;
/// For each saved layer, the last edit that is in the file.
std::map<std::string, int> gSaved;
std::string gTarget;

SdfLayerRefPtr copySpec(const SdfLayerHandle& layer, const SdfPath& path) {
    if (!layer->HasSpec(path)) return {};
    SdfLayerRefPtr copy = SdfLayer::CreateAnonymous("undo.usda");
    const SdfPath parent = path.IsPropertyPath() ? path.GetPrimPath() : path.GetParentPath();
    if (!parent.IsAbsoluteRootPath()) SdfJustCreatePrimInLayer(copy, parent);
    SdfCopySpec(layer, path, copy, path);
    return copy;
}

void removeSpec(const SdfLayerHandle& layer, const SdfPath& path) {
    if (!layer->HasSpec(path)) return;
    SdfBatchNamespaceEdit batch;
    batch.Add(SdfNamespaceEdit::Remove(path));
    layer->Apply(batch);
}

void restore(const Edit& e, bool old) {
    if (!e.field.IsEmpty()) {
        const VtValue& v = old ? e.oldValue : e.newValue;
        if (v.IsEmpty()) e.layer->EraseField(e.path, e.field);
        else e.layer->SetField(e.path, e.field, v);
        return;
    }
    const SdfLayerRefPtr& spec = old ? e.oldSpec : e.newSpec;
    if (spec) SdfCopySpec(spec, e.path, e.layer, e.path);
    else removeSpec(e.layer, e.path);
}

/// Notes the state of a place in a layer before an edit, and after it.
class Recorder {
public:
    Recorder(const SdfLayerHandle& layer, const SdfPath& path, const TfToken& field = TfToken()) {
        _edit.layer = layer;
        _edit.path = path;
        // An edit may create the prims above it. Undo has to remove them too.
        for (const SdfPath& p : path.GetPrefixes()) {
            if (layer->HasSpec(p)) continue;
            _edit.path = p;
            break;
        }
        if (layer->HasSpec(path) && !field.IsEmpty()) {
            _edit.field = field;
            _edit.oldValue = layer->GetField(path, field);
        } else {
            _edit.oldSpec = copySpec(layer, _edit.path);
        }
    }
    void finish(const std::string& label, bool merge = false) {
        gUndone.clear();
        if (merge && !gDone.empty() && gDone.back().layer == _edit.layer &&
            gDone.back().label == label) {
            note(gDone.back());
            return;
        }
        _edit.label = label;
        note(_edit);
        gDone.push_back(std::move(_edit));
    }
    void cancel() { restore(_edit, true); }

private:
    static void note(Edit& e) {
        e.id = gNextId++;
        if (e.field.IsEmpty()) e.newSpec = copySpec(e.layer, e.path);
        else e.newValue = e.layer->GetField(e.path, e.field);
    }
    Edit _edit;
};

int lastEditOf(const std::string& layerId) {
    for (auto e = gDone.rbegin(); e != gDone.rend(); ++e)
        if (e->layer->GetIdentifier() == layerId) return e->id;
    return 0;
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

/// The layer that an edit goes to, or null with a reason.
SdfLayerHandle layerFor(const std::string& id, std::string* why) {
    const SdfLayerHandle layer = id.empty() ? targetLayer() : SdfLayer::Find(id);
    if (!layer) *why = "That layer is not loaded.";
    else if (isLocked(layer)) { *why = "Layers inside of a .usdz cannot be edited."; return {}; }
    return layer;
}

UsdPrim editablePrim(const std::string& path, std::string* why) {
    const UsdPrim p = gStage->GetPrimAtPath(SdfPath(path));
    if (!p) *why = "There is no such prim.";
    else if (p.IsInstanceProxy() || p.IsInPrototype()) {
        *why = "This prim is part of an instance. Edit it in the layer it comes from.";
        return {};
    }
    return p;
}

}  // namespace

// ---------------------------------------------------------------- target

bool isLocked(const SdfLayerHandle& layer) {
    return layer->GetFileFormat()->IsPackage() || ArIsPackageRelativePath(layer->GetIdentifier());
}

SdfLayerHandle targetLayer() { return gStage->GetEditTarget().GetLayer(); }

void setTarget(const std::string& id) {
    gTarget = id;
    checkTarget();
}

void checkTarget() {
    if (!gStage) return;
    SdfLayerHandle layer = gTarget.empty() ? SdfLayerHandle() : SdfLayer::Find(gTarget);
    if (!layer || !gStage->HasLocalLayer(layer) || isLocked(layer)) layer = gStage->GetRootLayer();
    if (isLocked(layer)) layer = gStage->GetSessionLayer();
    gTarget = layer->GetIdentifier();
    // This also maps the times of layers that are shifted or stretched.
    gStage->SetEditTarget(gStage->GetEditTargetForLocalLayer(layer));
}

// ---------------------------------------------------------------- edits

std::string setValue(const std::string& id, const std::string& primPath, const std::string& name,
                     const std::string& text, double t, bool merge) {
    std::string why;
    const SdfLayerHandle layer = layerFor(id, &why);
    if (!layer) return fail(why);
    const SdfPath path = SdfPath(primPath).AppendProperty(TfToken(name));
    const std::string label = "Set " + name + " on " + SdfPath(primPath).GetName();
    Complaints complaints;
    VtValue v;

    if (!id.empty()) {
        const SdfAttributeSpecHandle spec = layer->GetAttributeAtPath(path);
        if (!spec) return fail("The layer has no such attribute.");
        if (!parse(spec->GetTypeName(), text, &v))
            return fail("This is not a valid " + spec->GetTypeName().GetAsToken().GetString() + ".");
        Recorder record(layer, path);
        if (std::isnan(t)) spec->SetDefaultValue(v);
        else layer->SetTimeSample(path, t, v);
        if (!complaints.mark.IsClean()) {
            record.cancel();
            return fail(complaints.take(""));
        }
        record.finish(label, merge);
        return done();
    }

    const UsdPrim prim = editablePrim(primPath, &why);
    if (!prim) return fail(why);
    const UsdAttribute attr = prim.GetAttribute(TfToken(name));
    if (!attr) return fail("The prim has no such attribute.");
    if (!parse(attr.GetTypeName(), text, &v))
        return fail("This is not a valid " + attr.GetTypeName().GetAsToken().GetString() + ".");

    // Where this layer already has keys, set one. Otherwise set a plain value.
    const bool keyed = !std::isnan(t) && layer->GetNumTimeSamplesForPath(path) > 0;
    // A plain value in a stronger layer replaces all keys of the weaker ones.
    SdfLayerHandle animatedIn;
    const size_t samples = attr.GetNumTimeSamples();
    if (samples && !keyed)
        for (const auto& s : attr.GetPropertyStack(toTime(t)))
            if (hasValue(s)) { animatedIn = s->GetLayer(); break; }

    Recorder record(layer, path);
    if (!attr.Set(v, keyed ? UsdTimeCode(t) : UsdTimeCode::Default())) {
        record.cancel();
        return fail(complaints.take("USD did not accept this value."));
    }
    record.finish(label, merge);
    SdfLayerHandle winner;
    for (const auto& s : attr.GetPropertyStack(toTime(t)))
        if (hasValue(s)) { winner = s->GetLayer(); break; }
    const bool hides = animatedIn && animatedIn != layer && winner == layer;
    return done(winner, layer, hides ? samples : 0, animatedIn);
}

std::string removeValue(const std::string& id, const std::string& primPath,
                        const std::string& name, double t) {
    std::string why;
    const SdfLayerHandle layer = layerFor(id, &why);
    if (!layer) return fail(why);
    const SdfPath path = SdfPath(primPath).AppendProperty(TfToken(name));
    if (!layer->HasSpec(path)) return fail("The layer says nothing about this property.");
    Recorder record(layer, path);
    if (std::isnan(t)) removeSpec(layer, path);
    else layer->EraseTimeSample(path, t);
    record.finish((std::isnan(t) ? "Remove " : "Remove a key of ") + name + " from " +
                  layer->GetDisplayName());
    return done();
}

static std::string editMetadata(const std::string& id, const std::string& primPath,
                                const std::string& name, const std::string* text) {
    std::string why;
    const SdfLayerHandle layer = layerFor(id, &why);
    if (!layer) return fail(why);
    const SdfPath path(primPath);
    const TfToken key(name);
    const bool ofStage = path.IsAbsoluteRootPath();
    UsdPrim prim;
    if (id.empty()) {
        if (ofStage && layer != gStage->GetRootLayer() && layer != gStage->GetSessionLayer())
            return fail("Metadata of the stage can only be set in its root layer.");
        if (!ofStage && !(prim = editablePrim(primPath, &why))) return fail(why);
    }
    VtValue v;
    if (text && !parseField(key, *text, &v)) return fail("This is not a valid " + name + ".");
    Complaints complaints;
    Recorder record(layer, path, key);
    if (!layer->HasSpec(path)) SdfJustCreatePrimInLayer(layer, path);
    if (text) layer->SetField(path, key, v);
    else layer->EraseField(path, key);
    if (!complaints.mark.IsClean()) {
        record.cancel();
        return fail(complaints.take(""));
    }
    record.finish((text ? "Set " : "Remove ") + name +
                  (ofStage ? " of " + layer->GetDisplayName() : " on " + path.GetName()));
    if (prim && (prim = gStage->GetPrimAtPath(path)) && text)
        return done(strongest(prim, [&](const auto& s) { return s->HasField(key); }), layer);
    return done();
}
std::string setMetadata(const std::string& id, const std::string& prim, const std::string& key,
                        const std::string& text) {
    return editMetadata(id, prim, key, &text);
}
std::string removeMetadata(const std::string& id, const std::string& prim, const std::string& key) {
    return editMetadata(id, prim, key, nullptr);
}

std::string setVariant(const std::string& path, const std::string& set, const std::string& name) {
    std::string why;
    const SdfLayerHandle layer = layerFor("", &why);
    const UsdPrim prim = layer ? editablePrim(path, &why) : UsdPrim();
    if (!prim) return fail(why);
    Complaints complaints;
    Recorder record(layer, SdfPath(path), SdfFieldKeys->VariantSelection);
    UsdVariantSet v = prim.GetVariantSet(set);
    if (!(name.empty() ? v.ClearVariantSelection() : v.SetVariantSelection(name))) {
        record.cancel();
        return fail(complaints.take("USD did not accept this variant."));
    }
    record.finish("Set variant " + set + " on " + SdfPath(path).GetName());
    if (name.empty()) return done();
    return done(strongest(gStage->GetPrimAtPath(SdfPath(path)), [&](const auto& s) {
        return s->GetVariantSelections().count(set) > 0;
    }), layer);
}

std::string removePrim(const std::string& id, const std::string& path) {
    std::string why;
    const SdfLayerHandle layer = layerFor(id, &why);
    if (!layer) return fail(why);
    const SdfPath p(path);
    if (!layer->HasSpec(p) || !p.IsPrimPath()) return fail("Only prims can be removed.");
    Recorder record(layer, p);
    removeSpec(layer, p);
    record.finish("Remove " + p.GetName() + " from " + layer->GetDisplayName());
    return done();
}

// ---------------------------------------------------------------- history

static std::string step(std::vector<Edit>& from, std::vector<Edit>& to, bool old) {
    if (from.empty()) return fail("");
    Edit e = std::move(from.back());
    from.pop_back();
    {
        SdfChangeBlock block;
        restore(e, old);
    }
    to.push_back(std::move(e));
    return done();
}
std::string undo() { return step(gDone, gUndone, true); }
std::string redo() { return step(gUndone, gDone, false); }

void clearHistory() {
    gDone.clear();
    gUndone.clear();
    gSaved.clear();
    gTarget.clear();
}

void writeEditState(Json& j) {
    j.kv("target", targetLayer()->GetIdentifier());
    j.kv("undo", gDone.empty() ? "" : gDone.back().label.c_str());
    j.kv("redo", gUndone.empty() ? "" : gUndone.back().label.c_str());
    std::set<std::string> edited;
    for (const auto* list : {&gDone, &gUndone})
        for (const Edit& e : *list)
            if (!e.layer->IsAnonymous()) edited.insert(e.layer->GetIdentifier());
    j.key("unsaved").beginArr();
    for (const std::string& id : edited) {
        const auto saved = gSaved.find(id);
        if (lastEditOf(id) != (saved == gSaved.end() ? 0 : saved->second)) j.val(id);
    }
    j.endArr();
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

void markSaved(const std::string& id) { gSaved[id] = lastEditOf(id); }
