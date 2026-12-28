#include "place.h"
#include "history.h"

#include "pxr/base/tf/stringUtils.h"
#include "pxr/usd/sdf/assetPath.h"
#include "pxr/usd/sdf/attributeSpec.h"
#include "pxr/usd/sdf/primSpec.h"
#include "pxr/usd/sdf/relationshipSpec.h"
#include "pxr/usd/sdf/schema.h"
#include "pxr/usd/sdf/types.h"
#include "pxr/usd/sdf/usdFileFormat.h"
#include "pxr/usd/usd/editContext.h"
#include "pxr/usd/usd/relationship.h"
#include "pxr/usd/usd/variantSets.h"
#include "pxr/usd/usdShade/material.h"
#include "pxr/usd/usdShade/materialBindingAPI.h"
#include "pxr/usd/usdShade/tokens.h"

#include <algorithm>

// ---------------------------------------------------------------- text

/// Lets USD parse a tiny layer that contains the value.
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

namespace {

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

}  // namespace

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

    Answer answer;
    if (!assign(at, attr, v, t, &answer))
        return fail(complaints.take("USD did not accept this value."));
    step.commit();
    return done(answer);
}

std::string removeValue(const std::string& id, const std::string& primPath,
                        const std::string& name, double t) {
    const Place at(id, primPath);
    if (!at) return fail(at.why);
    const SdfPath path = at.path.AppendProperty(TfToken(name));
    if (!at.layer->HasSpec(path)) return fail("The layer says nothing about this property.");
    Transaction step((std::isnan(t) ? "Remove " : "Remove a key of ") + name + " from " +
                     at.layer->GetDisplayName());
    if (std::isnan(t)) at.layer->GetPrimAtPath(at.path)->RemoveProperty(at.layer->GetPropertyAtPath(path));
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
    return done({winnerOver(at.layer, prim, [&](const auto& s) { return s->HasField(key); })});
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
    return done({winnerOver(at.layer, prim, [&](const auto& s) {
        return s->GetVariantSelections().count(set) > 0;
    })});
}

std::string undo() { return undoStep() ? done() : fail(""); }
std::string jumpTo(int step) { return jumpToStep(step) ? done() : fail("This step is gone."); }
std::string redo() { return redoStep() ? done() : fail(""); }

// ---------------------------------------------------------------- targets

std::string setTargets(const std::string& id, const std::string& primPath, const std::string& name,
                       const std::vector<std::string>& targets) {
    const Place at(id, primPath);
    if (!at) return fail(at.why);
    SdfPathVector paths;
    for (const std::string& t : targets) {
        const SdfPath p = SdfPath::IsValidPathString(t) ? SdfPath(t) : SdfPath();
        if (!p.IsAbsolutePath() || !(p.IsPrimPath() || p.IsPropertyPath()))
            return fail("“" + t + "” is not a path. It has to look like /World/Tree or /World/Tree.color.");
        if (std::find(paths.begin(), paths.end(), p) == paths.end()) paths.push_back(p);
    }
    const TfToken key(name);
    const SdfPath path = at.path.AppendProperty(key);
    const UsdProperty prop = at.prim ? at.prim.GetProperty(key) : UsdProperty();
    const SdfPropertySpecHandle spec = at.layer->GetPropertyAtPath(path);
    if (at.prim ? !prop : !spec) return fail("There is no such property.");
    const bool isRelationship = at.prim ? prop.Is<UsdRelationship>() : spec->GetSpecType() == SdfSpecTypeRelationship;
    const TfToken field = isRelationship ? SdfFieldKeys->TargetPaths : SdfFieldKeys->ConnectionPaths;
    Complaints complaints;
    Transaction step((isRelationship ? "Set " : "Connect ") + name + " on " + at.path.GetName());
    bool ok = true;
    if (at.prim) {
        UsdEditContext context(gStage, at.target);
        ok = isRelationship ? prop.As<UsdRelationship>().SetTargets(paths)
                            : prop.As<UsdAttribute>().SetConnections(paths);
    } else if (isRelationship) {
        auto list = at.layer->GetRelationshipAtPath(path)->GetTargetPathList();
        list.ClearEditsAndMakeExplicit();
        for (const SdfPath& p : paths) list.Add(p);
    } else {
        auto list = at.layer->GetAttributeAtPath(path)->GetConnectionPathList();
        list.ClearEditsAndMakeExplicit();
        for (const SdfPath& p : paths) list.Add(p);
    }
    if (!ok || !complaints.mark.IsClean())
        return fail(complaints.take("These paths cannot be used in " + at.layer->GetDisplayName() + "."));
    step.commit();
    Answer answer;
    if (at.prim)
        for (const auto& s : prop.GetPropertyStack())
            if (s->HasField(field)) {
                if (s->GetLayer() != at.layer) answer.winner = s->GetLayer();
                break;
            }
    return done(answer);
}

std::string bindMaterial(const std::string& path, const std::string& material) {
    const Place at("", path);
    if (!at) return fail(at.why);
    const UsdShadeMaterial to(gStage->GetPrimAtPath(material.empty() ? SdfPath("/") : SdfPath(material)));
    if (!material.empty() && !to) return fail("“" + material + "” is not a material.");
    Complaints complaints;
    Transaction step((to ? "Bind " + to.GetPrim().GetName().GetString() + " to " : "Unbind the material of ") +
                     at.prim.GetName().GetString());
    const TfToken name = UsdShadeTokens->materialBinding;
    {
        UsdEditContext context(gStage, at.target);
        if (to) {
            if (!UsdShadeMaterialBindingAPI::Apply(at.prim).Bind(to))
                return fail(complaints.take("USD could not bind this."));
        } else {
            // First only what this layer says, then also what weaker ones do.
            if (const auto spec = at.layer->GetPropertyAtPath(at.path.AppendProperty(name)))
                at.layer->GetPrimAtPath(at.path)->RemoveProperty(spec);
            SdfPathVector left;
            if (const auto rel = at.prim.GetRelationship(name); rel && rel.GetTargets(&left) && !left.empty())
                UsdShadeMaterialBindingAPI(at.prim).UnbindDirectBinding();
        }
    }
    if (!complaints.mark.IsClean()) return fail(complaints.take(""));
    step.commit();
    Answer answer;
    if (const auto rel = at.prim.GetRelationship(name))
        for (const auto& s : rel.GetPropertyStack())
            if (s->HasField(SdfFieldKeys->TargetPaths)) {
                if (s->GetLayer() != at.layer) answer.winner = s->GetLayer();
                break;
            }
    return done(answer);
}

// ---------------------------------------------------------------- reading

std::string attributeType(const std::string& id, const std::string& prim, const std::string& name) {
    const SdfPath path = SdfPath(prim).AppendProperty(TfToken(name));
    if (id.empty()) {
        const UsdAttribute attr = gStage->GetAttributeAtPath(path);
        return attr ? attr.GetTypeName().GetAsToken().GetString() : "";
    }
    const SdfLayerHandle layer = SdfLayer::Find(id);
    const auto spec = layer ? layer->GetAttributeAtPath(path) : SdfAttributeSpecHandle();
    return spec ? spec->GetTypeName().GetAsToken().GetString() : "";
}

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
