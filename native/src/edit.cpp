#include "place.h"
#include "extract.h"
#include "history.h"
#include "sublayers.h"

#include "pxr/base/tf/pathUtils.h"
#include "pxr/base/tf/stringUtils.h"
#include "pxr/usd/sdf/assetPath.h"
#include "pxr/usd/sdf/attributeSpec.h"
#include "pxr/usd/sdf/primSpec.h"
#include "pxr/usd/sdf/relationshipSpec.h"
#include "pxr/usd/sdf/schema.h"
#include "pxr/usd/sdf/types.h"
#include "pxr/usd/sdf/usdFileFormat.h"
#include "pxr/usd/sdf/variantSetSpec.h"
#include "pxr/usd/sdf/variantSpec.h"
#include "pxr/usd/usd/editContext.h"
#include "pxr/usd/usd/relationship.h"
#include "pxr/usd/usd/variantSets.h"
#include "pxr/usd/usdShade/material.h"
#include "pxr/usd/usdShade/materialBindingAPI.h"
#include "pxr/usd/usdShade/tokens.h"
#include "pxr/usd/usdUtils/dependencies.h"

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
    Transaction step("Set " + name + " on " + at.name, gesture);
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

std::string setVariant(const std::string& id, const std::string& path, const std::string& set,
                       const std::string& name) {
    const OutsideOfVariant outside;
    const Place at(id, path);
    if (!at) return fail(at.why);
    Complaints complaints;
    Transaction step("Set variant " + set + " on " + at.name);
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

std::string addVariant(const std::string& id, const std::string& path, const std::string& set,
                       const std::string& name) {
    const OutsideOfVariant outside;
    const Place at(id, path);
    if (!at) return fail(at.why);
    if (at.path.IsAbsoluteRootPath()) return fail("Only prims have variants.");
    if (!SdfPath::IsValidIdentifier(set))
        return fail("“" + set + "” cannot be the name of a variant set. Use letters, digits and _, and no digit at the start.");
    if (!SdfSchema::IsValidVariantIdentifier(name))
        return fail("“" + name + "” cannot be the name of a variant. Use letters, digits, _ and -.");
    Complaints complaints;
    Transaction step("Add variant " + set + " = " + name + " to " + at.name);
    bool ok = true;
    if (at.prim) {
        if (at.prim.GetVariantSets().GetVariantSet(set).HasAuthoredVariant(name)) return fail(set + " already has a variant called " + name + ".");
        UsdEditContext context(gStage, at.target);
        UsdVariantSet v = at.prim.GetVariantSets().AddVariantSet(set);
        ok = v.AddVariant(name) && v.SetVariantSelection(name);
    } else {
        const SdfPrimSpecHandle prim = at.layer->GetPrimAtPath(at.path);
        if (!prim) return fail("The layer has no such prim.");
        SdfVariantSetSpecHandle there;
        for (const auto& entry : prim->GetVariantSets()) if (entry.first == set) there = entry.second;
        if (!there) {
            there = SdfVariantSetSpec::New(prim, set);
            prim->GetVariantSetNameList().Prepend(set);
        }
        if (there && at.layer->HasSpec(at.path.AppendVariantSelection(set, name))) return fail(set + " already has a variant called " + name + ".");
        ok = there && SdfVariantSpec::New(there, name);
        prim->SetVariantSelection(set, name);
    }
    if (!ok || !complaints.mark.IsClean()) return fail(complaints.take("USD could not add this variant."));
    step.commit();
    return done();
}

std::string addKey(const std::string& id, const std::string& primPath, const std::string& name, double t) {
    const Place at(id, primPath);
    if (!at) return fail(at.why);
    if (std::isnan(t)) return fail("This scene has no time.");
    const SdfPath path = at.path.AppendProperty(TfToken(name));
    const UsdAttribute attr = at.prim ? at.prim.GetAttribute(TfToken(name)) : UsdAttribute();
    const SdfAttributeSpecHandle spec = at.layer->GetAttributeAtPath(path);
    if (at.prim ? !attr : !spec) return fail("There is no such attribute.");
    if ((attr ? attr.GetVariability() : spec->GetVariability()) == SdfVariabilityUniform)
        return fail(name + " is uniform, which means that it cannot be animated.");
    VtValue v;
    if (attr) attr.Get(&v, t);
    else if (!at.layer->QueryTimeSample(path, t, &v)) v = spec->GetDefaultValue();
    if (v.IsEmpty() || v.IsHolding<SdfValueBlock>()) return fail("There is no value to make a key of. Set one first.");
    Complaints complaints;
    Transaction step("Add a key to " + name + " on " + at.name);
    Answer answer;
    if (attr) {
        UsdEditContext context(gStage, at.target);
        if (!attr.Set(v, t)) return fail(complaints.take("USD did not accept this key."));
        // A plain value in a stronger layer hides all keys of this one.
        for (const auto& s : attr.GetPropertyStack(t))
            if (hasValue(s)) {
                if (s->GetLayer() != at.layer) answer.winner = s->GetLayer();
                break;
            }
    } else at.layer->SetTimeSample(path, t, v);
    if (!complaints.mark.IsClean()) return fail(complaints.take(""));
    step.commit();
    answer.value = "at " + TfStringify(t);
    return done(answer);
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
    Transaction step((isRelationship ? "Set " : "Connect ") + name + " on " + at.name);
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

std::string bindMaterial(const std::string& path, const std::string& material, const std::string& purpose) {
    const Place at("", path);
    if (!at) return fail(at.why);
    const UsdShadeMaterial to(gStage->GetPrimAtPath(material.empty() ? SdfPath("/") : SdfPath(material)));
    if (!material.empty() && !to) return fail("“" + material + "” is not a material.");
    Complaints complaints;
    Transaction step((to ? "Bind " + to.GetPrim().GetName().GetString() + " to " : "Bind no material to ") +
                     at.prim.GetName().GetString());
    const TfToken use(purpose), name("material:binding" + (purpose.empty() ? "" : ":" + purpose));
    {
        UsdEditContext context(gStage, at.target);
        const auto binding = UsdShadeMaterialBindingAPI::Apply(at.prim);
        if (!(to ? binding.Bind(to, UsdShadeTokens->fallbackStrength, use) : binding.UnbindDirectBinding(use)))
            return fail(complaints.take("USD could not bind this."));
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

std::string exportLayer(const std::string& id, const std::string& as) {
    SdfLayerHandle layer = SdfLayer::Find(id);
    if (!layer || (as.empty() && isLocked(layer))) return "";
    const std::string ext = TfStringGetSuffix(as.empty() ? id : as);
    SdfLayerRefPtr moved;
    if (!as.empty() && as[0] == '/' && !layer->IsAnonymous() && TfGetPathName(as) != TfGetPathName(id)) {
        moved = SdfLayer::CreateAnonymous("moved.usda");
        moved->TransferContent(layer);
        UsdUtilsModifyAssetPaths(moved, [&](const std::string& p) { return pathBetween(as, anchored(layer, p)); }, true);
        layer = moved;
    }
    const std::string file = "/tmp/webusd-export." + ext;
    SdfLayer::FileFormatArguments args;
    // A .usd file can be text or binary. Without this it would become binary.
    if (ext == "usd")
        args["format"] = SdfUsdFileFormat::GetUnderlyingFormatForLayer(*layer).GetString();
    return layer->Export(file, "", args) ? file : "";
}

void markSaved(const std::string& id) {
    noteSaved(id);
    noteHasFile(id);
}

std::string exportStage(const std::string& ext) {
    const SdfLayerRefPtr all = gStage->Flatten();
    const SdfLayerHandle root = gStage->GetRootLayer();
    UsdUtilsModifyAssetPaths(all, [&](const std::string& p) { return relativeTo(root, p); }, true);
    const std::string file = "/tmp/webusd-export." + ext;
    return all->Export(file) ? file : "";
}
