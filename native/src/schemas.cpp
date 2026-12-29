#include "schemas.h"
#include "history.h"
#include "place.h"

#include "pxr/base/plug/registry.h"
#include "pxr/base/tf/stringUtils.h"
#include "pxr/usd/sdf/listOp.h"
#include "pxr/usd/sdf/primSpec.h"
#include "pxr/usd/usd/apiSchemaBase.h"
#include "pxr/usd/usd/primTypeInfo.h"
#include "pxr/usd/usd/schemaRegistry.h"
#include "pxr/usd/usd/tokens.h"

#include <algorithm>
#include <map>
#include <set>

static bool holds(const TfTokenVector& all, const TfToken& name) {
    return std::find(all.begin(), all.end(), name) != all.end();
}

/// What is applied to a prim in a scene, or in just one layer.
static TfTokenVector appliedTo(const UsdPrim& prim, const SdfLayerHandle& layer, const SdfPath& path) {
    if (prim) return prim.GetPrimTypeInfo().GetAppliedAPISchemas();
    return layer->GetFieldAs<SdfTokenListOp>(path, UsdTokens->apiSchemas).GetAppliedItems();
}

std::string apiSchemas(const std::string& id, const std::string& primPath) {
    const SdfPath path(primPath);
    const SdfLayerHandle layer = id.empty() ? SdfLayerHandle() : SdfLayer::Find(id);
    const UsdPrim prim = id.empty() ? gStage->GetPrimAtPath(path) : UsdPrim();
    if (!prim && !(layer && layer->HasSpec(path))) return "null";
    const TfTokenVector applied = appliedTo(prim, layer, path);
    Json j;
    j.beginObj().key("applied").beginArr();
    for (const TfToken& a : applied) j.val(a);
    j.endArr().key("builtIn").beginArr();
    if (prim) for (const TfToken& a : prim.GetAppliedSchemas()) if (!holds(applied, a)) j.val(a);
    j.endArr().key("known").beginArr();
    std::set<TfType> types;
    PlugRegistry::GetAllDerivedTypes(TfType::Find<UsdAPISchemaBase>(), &types);
    std::map<std::string, TfType> byName;
    for (const TfType& t : types)
        if (UsdSchemaRegistry::IsAppliedAPISchema(t)) byName[UsdSchemaRegistry::GetAPISchemaTypeName(t).GetString()] = t;
    for (const auto& [name, type] : byName) {
        const bool many = UsdSchemaRegistry::IsMultipleApplyAPISchema(type);
        j.beginObj().kv("name", name);
        if (many) j.kv("many", true);
        std::string why;
        if (prim && !(many ? prim.CanApplyAPI(type, TfToken("name"), &why) : prim.CanApplyAPI(type, &why))) {
            // Only what the type of the prim is about. The rest depends on the name.
            const auto& only = UsdSchemaRegistry::GetAPISchemaCanOnlyApplyToTypeNames(TfToken(name));
            if (!only.empty()) {
                j.key("only").beginArr();
                for (const TfToken& t : only) j.val(t);
                j.endArr();
            }
        }
        j.endObj();
    }
    j.endArr().endObj();
    return j.out;
}

std::string applySchema(const std::string& id, const std::string& primPath, const std::string& name, bool on) {
    const Place at(id, primPath);
    if (!at) return fail(at.why);
    if (!at.path.IsPrimOrPrimVariantSelectionPath()) return fail("Only prims can have schemas.");
    if (!SdfPath::IsValidNamespacedIdentifier(name))
        return fail("“" + name + "” cannot be the name of a schema. Use letters, digits and _, with a colon before the name of one of many.");
    const TfToken schema(name);
    const auto [type, instance] = UsdSchemaRegistry::GetTypeNameAndInstance(schema);
    if (on && UsdSchemaRegistry::IsAppliedAPISchema(type)) {
        const bool many = UsdSchemaRegistry::IsMultipleApplyAPISchema(type);
        if (many && instance.IsEmpty())
            return fail(type.GetString() + " can be applied many times, so this one needs a name of its own.");
        if (!many && !instance.IsEmpty()) return fail(type.GetString() + " can only be applied once, without a name.");
        if (many && !UsdSchemaRegistry::IsAllowedAPISchemaInstanceName(type, instance))
            return fail("“" + instance.GetString() + "” is not a name that " + type.GetString() + " allows.");
    }
    auto isApplied = [&] {
        return holds(appliedTo(at.prim ? gStage->GetPrimAtPath(SdfPath(primPath)) : UsdPrim(), at.layer, at.path), schema);
    };
    if (isApplied() == on) return fail(name + (on ? " is applied already." : " is not applied."));

    Complaints complaints;
    Transaction step((on ? "Apply " : "Remove ") + name + (on ? " to " : " from ") + SdfPath(primPath).GetName());
    if (!at.layer->HasSpec(at.path)) SdfJustCreatePrimInLayer(at.layer, at.path);
    SdfTokenListOp list = at.layer->GetFieldAs<SdfTokenListOp>(at.path, UsdTokens->apiSchemas);
    list.ModifyOperations([&](const TfToken& t) { return t == schema ? std::nullopt : std::optional(t); });
    auto add = [&](SdfListOpType part) {
        TfTokenVector items = list.GetItems(part);
        items.push_back(schema);
        list.SetItems(items, part);
    };
    auto write = [&] {
        if (list.HasKeys()) at.layer->SetField(at.path, UsdTokens->apiSchemas, list);
        else at.layer->EraseField(at.path, UsdTokens->apiSchemas);
    };
    if (on) add(list.IsExplicit() ? SdfListOpTypeExplicit : SdfListOpTypePrepended);
    write();
    // A weaker layer may apply it as well.
    if (!on && at.prim && !list.IsExplicit() && isApplied()) {
        add(SdfListOpTypeDeleted);
        write();
    }
    if (!complaints.mark.IsClean()) return fail(complaints.take(""));
    step.commit();
    Answer answer;
    if (at.prim && isApplied() != on)
        answer.winner = winnerOver(at.layer, gStage->GetPrimAtPath(SdfPath(primPath)),
                                   [&](const auto& s) { return s->HasField(UsdTokens->apiSchemas); });
    return done(answer);
}
