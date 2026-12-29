#include "send.h"
#include "extract.h"
#include "history.h"
#include "place.h"

#include "pxr/base/tf/pathUtils.h"
#include "pxr/usd/pcp/layerStack.h"
#include "pxr/usd/pcp/node.h"
#include "pxr/usd/pcp/primIndex.h"
#include "pxr/usd/sdf/changeBlock.h"
#include "pxr/usd/sdf/copyUtils.h"
#include "pxr/usd/sdf/payload.h"
#include "pxr/usd/sdf/primSpec.h"
#include "pxr/usd/sdf/reference.h"
#include "pxr/usd/sdf/variantSetSpec.h"
#include "pxr/usd/sdf/variantSpec.h"
#include "pxr/usd/usdUtils/dependencies.h"

#include <algorithm>
#include <set>

namespace {

/// A place where a layer talks about the prim, or could.
struct Site {
    SdfLayerHandle layer;
    SdfPath path;
    UsdEditTarget target;
    PcpLayerStackRefPtr stack;
};

std::vector<Site> sites(const UsdPrim& prim) {
    std::vector<Site> out;
    for (const PcpNodeRef& node : prim.GetPrimIndex().GetNodeRange()) {
        if (!node.IsRootNode() && !node.CanContributeSpecs()) continue;
        for (const SdfLayerRefPtr& layer : node.GetLayerStack()->GetLayers())
            if (node.IsRootNode() || layer->HasSpec(node.GetPath()))
                out.push_back({layer, node.GetPath(), UsdEditTarget(layer, node), node.GetLayerStack()});
    }
    return out;
}

/// What a layer says about a prim, except for what comes with every prim.
/// @param all also the type and the like, which only make sense along with the rest.
std::vector<std::string> itemsAt(const SdfLayerHandle& layer, const SdfPath& path, bool all = false) {
    std::vector<std::string> out;
    const SdfPrimSpecHandle prim = layer->GetPrimAtPath(path);
    if (!prim) return out;
    for (const auto& p : prim->GetProperties()) out.push_back("." + p->GetName());
    static const std::set<TfToken> children = {SdfChildrenKeys->PrimChildren, SdfChildrenKeys->PropertyChildren,
                                               SdfChildrenKeys->VariantSetChildren};
    static const std::set<TfToken> apart = {SdfFieldKeys->Specifier, SdfFieldKeys->TypeName, SdfFieldKeys->PrimOrder,
                                            SdfFieldKeys->PropertyOrder, SdfFieldKeys->VariantSetNames};
    for (const TfToken& f : layer->ListFields(path))
        if (!children.count(f) && (all || !apart.count(f))) out.push_back(f.GetString());
    return out;
}

/// The specs of a prim, of all prims below it, and of their variants, from the top down.
SdfPathVector primsBelow(const SdfLayerHandle& layer, const SdfPath& path) {
    SdfPathVector out;
    layer->Traverse(path, [&](const SdfPath& p) {
        if (p.IsPrimPath() || (p.IsPrimVariantSelectionPath() && !p.GetVariantSelection().second.empty())) out.push_back(p);
    });
    std::sort(out.begin(), out.end());
    return out;
}

/// Whether something in there refers to another prim of the same file.
bool refersInside(const SdfLayerHandle& layer, const SdfPathVector& prims) {
    for (const SdfPath& p : prims) {
        auto any = [&](auto list) { return std::any_of(list.begin(), list.end(), [](const auto& r) { return r.GetAssetPath().empty(); }); };
        const VtValue refs = layer->GetField(p, SdfFieldKeys->References), payloads = layer->GetField(p, SdfFieldKeys->Payload);
        if (refs.IsHolding<SdfReferenceListOp>() && any(refs.UncheckedGet<SdfReferenceListOp>().GetAppliedItems())) return true;
        if (payloads.IsHolding<SdfPayloadListOp>() && any(payloads.UncheckedGet<SdfPayloadListOp>().GetAppliedItems())) return true;
    }
    return false;
}

/// Takes away what was moved, and prims that say nothing any more.
void removeItems(const SdfLayerHandle& layer, const SdfPath& path, const std::vector<std::string>& items, bool below) {
    SdfPrimSpecHandle prim = layer->GetPrimAtPath(path);
    if (!prim) return;
    if (below && path.IsPrimPath()) {
        const SdfPrimSpecHandle parent = prim->GetRealNameParent();
        parent->RemoveNameChild(prim);
        if (parent->GetPath().IsPrimPath()) layer->RemovePrimIfInert(parent);
        return;
    }
    if (below) {
        // A variant stays, but without anything in it.
        const std::vector<SdfPrimSpecHandle> children = prim->GetNameChildren().values();
        for (const auto& c : children) prim->RemoveNameChild(c);
        std::vector<std::string> sets;
        for (const auto& s : prim->GetVariantSets()) sets.push_back(s.first);
        for (const auto& s : sets) prim->RemoveVariantSet(s);
    }
    for (const std::string& item : items) {
        const TfToken name(item[0] == '.' ? item.substr(1) : item);
        if (item[0] != '.') layer->EraseField(path, name);
        else if (const auto p = layer->GetPropertyAtPath(path.AppendProperty(name))) prim->RemoveProperty(p);
    }
    if (path.IsPrimPath()) layer->RemovePrimIfInert(prim);
}

/// The layer that decides about a property.
SdfLayerHandle strongest(const UsdPrim& prim, const std::string& item) {
    const UsdProperty p = item[0] == '.' ? prim.GetProperty(TfToken(item.substr(1))) : UsdProperty();
    if (!p) return {};
    for (const auto& s : p.GetPropertyStack())
        if (hasValue(s) || s->HasField(SdfFieldKeys->TargetPaths) || s->HasField(SdfFieldKeys->ConnectionPaths)) return s->GetLayer();
    return {};
}

std::string nameOf(const std::string& item) { return item[0] == '.' ? item.substr(1) : item; }

}  // namespace

std::string sitesOf(const std::string& path) {
    const UsdPrim prim = gStage->GetPrimAtPath(SdfPath(path));
    Json j;
    j.beginObj();
    if (!prim) j.kv("why", "This prim is not part of the composed scene.");
    else if (prim.IsPseudoRoot()) j.kv("why", "Metadata of the scene only counts in its root layer.");
    else if (prim.IsInstanceProxy() || prim.IsInPrototype()) j.kv("why", "This prim is part of an instance. Edit it in a layer that it comes from.");
    j.key("sites").beginArr();
    if (prim && !prim.IsPseudoRoot() && !prim.IsInstanceProxy() && !prim.IsInPrototype()) {
        for (const Site& s : sites(prim)) {
            const SdfPrimSpecHandle spec = s.layer->GetPrimAtPath(s.path);
            j.beginObj().kv("layer", s.layer->GetIdentifier()).kv("path", s.path.GetString());
            j.kv("local", gStage->HasLocalLayer(s.layer)).kv("locked", isLocked(s.layer));
            j.kv("below", spec && (!spec->GetNameChildren().empty() || !spec->GetVariantSets().empty()));
            j.key("items").beginArr();
            for (const std::string& i : itemsAt(s.layer, s.path)) j.val(i);
            j.endArr().endObj();
        }
    }
    return j.endArr().endObj().out;
}

std::string sendOpinions(const std::string& path, const std::string& fromLayer, const std::string& fromPath,
                         const std::string& toLayer, const std::string& toPath,
                         const std::vector<std::string>& wanted, bool below, bool keep) {
    const SdfPath primPath(path);
    UsdPrim prim = gStage->GetPrimAtPath(primPath);
    if (!prim) return fail("There is no such prim.");
    const auto all = sites(prim);
    auto find = [&](const std::string& id, const std::string& p) {
        return std::find_if(all.begin(), all.end(), [&](const Site& s) { return s.layer->GetIdentifier() == id && s.path == SdfPath(p); });
    };
    const auto a = find(fromLayer, fromPath), b = find(toLayer, toPath);
    if (a == all.end() || b == all.end()) return fail("The scene has changed. Try again.");
    const Site from = *a, to = *b;
    if (from.layer == to.layer && from.path == to.path) return fail("They are in there already.");
    if (isLocked(to.layer) || (isLocked(from.layer) && !keep)) return fail("Layers inside of a .usdz cannot be edited.");
    if (below && from.layer == to.layer && (from.path.HasPrefix(to.path) || to.path.HasPrefix(from.path)))
        return fail("One of these places is inside of the other. Choose what to send instead of all of it.");
    const SdfPathVector prims = below ? primsBelow(from.layer, from.path) : SdfPathVector{from.path};
    if (prims.empty() || (!below && wanted.empty())) return fail("There is nothing to send.");
    if (from.stack != to.stack && refersInside(from.layer, prims))
        return fail("This refers to another prim of its own file, which means something else in " + to.layer->GetDisplayName() + ".");

    Complaints complaints;
    // First out of both layers, with paths and times that hold for the whole scene.
    const SdfPath held = holder().AppendChild(prim.GetName());
    const bool sameFolder = TfGetPathName(from.layer->GetIdentifier()) == TfGetPathName(to.layer->GetIdentifier());
    auto toStage = [](const Site& s) {
        return [map = s.target.GetMapFunction()](const SdfPath& p) {
            const SdfPath there = map.MapSourceToTarget(p);
            return there.IsEmpty() ? there : there.StripAllVariantSelections();
        };
    };
    const SdfLayerRefPtr mine = extract(from.layer, from.path, held, toStage(from), "", below ? nullptr : &wanted, sameFolder);
    if (!mine) return fail(complaints.take("USD could not read this."));
    std::vector<std::pair<SdfPath, std::vector<std::string>>> items;   // for each prim, from its place in there
    const SdfLayerRefPtr theirs = emptyLayer();
    bool overlap = false;
    for (const SdfPath& p : prims) {
        const SdfPath there = p.ReplacePrefix(from.path, to.path), here = p.ReplacePrefix(from.path, held);
        items.emplace_back(here, below ? itemsAt(from.layer, p, true) : wanted);
        const auto has = itemsAt(to.layer, there, true);
        std::vector<std::string> both;
        for (const auto& i : items.back().second) if (std::find(has.begin(), has.end(), i) != has.end()) both.push_back(i);
        if (both.empty()) continue;
        const SdfLayerRefPtr part = extract(to.layer, there, held, toStage(to), "", &both, sameFolder);
        SdfJustCreatePrimInLayer(theirs, here);
        copyItems(part, held, theirs, here, both);
        overlap = true;
    }
    const SdfLayerOffset shift = to.target.GetMapFunction().GetTimeOffset().GetInverse() * from.target.GetMapFunction().GetTimeOffset();
    std::vector<Part> parts = {{mine, shift}};
    if (overlap) parts.emplace_back(theirs, SdfLayerOffset());
    const SdfLayerRefPtr both = SdfLayer::CreateAnonymous("copy.usda");
    both->TransferContent(merge(parts));

    // Then to how the other layer sees them.
    SdfPath lost;
    const SdfPath own = to.path.StripAllVariantSelections();
    modifyPaths(both, held, [&](const SdfPath& p) {
        if (p.HasPrefix(held)) return p.ReplacePrefix(held, own);
        const SdfPath there = to.target.MapToSpecPath(p);
        if (there.IsEmpty()) lost = p;
        return there.IsEmpty() ? there : there.StripAllVariantSelections();
    });
    if (!lost.IsEmpty()) return fail("This leads to " + lost.GetString() + ", which " + to.layer->GetDisplayName() + " knows nothing about.");
    if (!sameFolder) UsdUtilsModifyAssetPaths(both, [&](const std::string& p) { return relativeTo(to.layer, p); }, true);

    const std::string what = below ? "all about " + prim.GetName().GetString()
        : wanted.size() == 1 ? nameOf(wanted[0]) + " of " + prim.GetName().GetString()
        : std::to_string(wanted.size()) + " opinions about " + prim.GetName().GetString();
    Transaction step((keep ? "Copy " : "Move ") + what + " to " + to.layer->GetDisplayName());
    std::vector<std::pair<std::string, SdfLayerHandle>> before;
    if (!below) for (const auto& i : wanted) before.emplace_back(i, strongest(prim, i));
    {
        SdfChangeBlock block;
        for (const auto& [here, names] : items) {
            const SdfPath there = here.ReplacePrefix(held, to.path);
            // What it replaces may have more to it, such as keys where there is a plain value now.
            if (const SdfPrimSpecHandle old = to.layer->GetPrimAtPath(there))
                for (const auto& i : names)
                    if (const auto p = i[0] == '.' ? to.layer->GetPropertyAtPath(there.AppendProperty(TfToken(i.substr(1)))) : SdfPropertySpecHandle())
                        old->RemoveProperty(p);
            copyItems(both, here, to.layer, there, names);
        }
        if (!keep) removeItems(from.layer, from.path, below ? itemsAt(from.layer, from.path) : wanted, below);
    }
    if (!complaints.mark.IsClean()) return fail(complaints.take(""));
    Answer answer;
    answer.layers = step.layers();
    step.commit();
    prim = gStage->GetPrimAtPath(primPath);
    // A layer in between, or one above both, may have taken over.
    for (const auto& [item, first] : before) {
        const SdfLayerHandle now = prim ? strongest(prim, item) : SdfLayerHandle();
        if (first == from.layer && now && now != from.layer && now != to.layer) answer.winner = now;
    }
    return done(answer);
}
