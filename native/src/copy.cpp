#include "copy.h"
#include "history.h"
#include "place.h"
#include "text.h"

#include "pxr/base/tf/pathUtils.h"
#include "pxr/base/tf/stringUtils.h"
#include "pxr/usd/ar/resolver.h"
#include "pxr/usd/pcp/layerStack.h"
#include "pxr/usd/pcp/node.h"
#include "pxr/usd/pcp/primIndex.h"
#include "pxr/usd/sdf/copyUtils.h"
#include "pxr/usd/sdf/layerUtils.h"
#include "pxr/usd/sdf/listOp.h"
#include "pxr/usd/sdf/payload.h"
#include "pxr/usd/sdf/primSpec.h"
#include "pxr/usd/sdf/reference.h"
#include "pxr/usd/usd/editContext.h"
#include "pxr/usd/usd/flattenUtils.h"
#include "pxr/usd/usdUtils/dependencies.h"

namespace {

SdfLayerRefPtr gCopy;
/// The prim that holds the copies, with a name that no path in a scene starts with.
SdfPath holder() { return SdfPath("/__copy"); }

SdfLayerRefPtr emptyLayer() {
    const SdfLayerRefPtr layer = SdfLayer::CreateAnonymous("copy.usda");
    SdfCreatePrimInLayer(layer, holder());
    return layer;
}

/// An asset path the way it leads to the same file from anywhere.
std::string anchored(const SdfLayerHandle& layer, const std::string& path) {
    if (path.empty() || path[0] == '`') return path;
    const std::string id = SdfComputeAssetPathRelativeToLayer(layer, path);
    if (id.empty() || id[0] == '/' || id.find('[') != std::string::npos || id.find(':') != std::string::npos) return id;
    // USD did not find "a/b.png" next to the layer. But it only knows about USD files, not
    // about textures, which the page looks for right there.
    static const std::set<std::string> usd = {"usd", "usda", "usdc", "usdz"};
    if (usd.count(TfStringToLower(TfGetExtension(id))) || layer->GetRealPath().empty()) return id;
    return TfNormPath(TfGetPathName(layer->GetRealPath()) + id);
}

template <class List>
void modify(const SdfLayerHandle& layer, const SdfPath& path, const TfToken& field, const typename List::ModifyCallback& f) {
    VtValue v = layer->GetField(path, field);
    if (!v.IsHolding<List>()) return;
    List list = v.UncheckedGet<List>();
    if (list.ModifyOperations(f)) layer->SetField(path, field, list);
}

/// What one layer says about a prim, on its own.
/// @param toStage finds out where paths lead that go out of the prim.
/// @param source the file that a reference without a file is about, or "" to leave it alone.
SdfLayerRefPtr extract(const SdfLayerHandle& from, const SdfPath& path, const SdfPath& to,
                       const std::function<SdfPath(const SdfPath&)>& toStage, const std::string& source) {
    const SdfLayerRefPtr out = emptyLayer();
    if (!SdfCopySpec(from, path, out, to)) return nullptr;
    UsdUtilsModifyAssetPaths(out, [&](const std::string& p) { return anchored(from, p); }, true);
    std::vector<SdfPath> all;
    out->Traverse(to, [&](const SdfPath& p) { all.push_back(p); });
    // USD has already changed the paths that stay inside of the prim.
    auto map = [&](const SdfPath& p) -> std::optional<SdfPath> {
        if (p.HasPrefix(to)) return p;
        const SdfPath there = toStage(p);
        return there.IsEmpty() ? std::nullopt : std::optional(there);
    };
    auto refer = [&](auto arc) {
        if (arc.GetAssetPath().empty() && !source.empty() && !arc.GetPrimPath().HasPrefix(to)) arc.SetAssetPath(source);
        return std::optional(arc);
    };
    for (const SdfPath& p : all) {
        for (const TfToken& f : {SdfFieldKeys->TargetPaths, SdfFieldKeys->ConnectionPaths,
                                 SdfFieldKeys->InheritPaths, SdfFieldKeys->Specializes})
            modify<SdfPathListOp>(out, p, f, map);
        modify<SdfReferenceListOp>(out, p, SdfFieldKeys->References, refer);
        modify<SdfPayloadListOp>(out, p, SdfFieldKeys->Payload, refer);
    }
    return out;
}

using Part = std::pair<SdfLayerRefPtr, SdfLayerOffset>;
/// Makes one layer out of several, of which the first is the strongest.
SdfLayerRefPtr merge(const std::vector<Part>& parts) {
    if (parts.size() == 1 && parts[0].second.IsIdentity()) return parts[0].first;
    const SdfLayerRefPtr root = SdfLayer::CreateAnonymous("copy.usda");
    for (size_t i = 0; i < parts.size(); ++i) {
        root->InsertSubLayerPath(parts[i].first->GetIdentifier(), (int)i);
        root->SetSubLayerOffset(parts[i].second, (int)i);
    }
    // Only for its layers. Nothing in there needs to be composed.
    const UsdStageRefPtr stage = UsdStage::OpenMasked(root, UsdStagePopulationMask(), UsdStage::LoadNone);
    return UsdFlattenLayerStack(stage->GetPseudoRoot().GetPrimIndex().GetRootNode().GetLayerStack(),
        [](const SdfLayerHandle&, const std::string& path) { return path; });
}

/// Whether a node is there because of a prim above, and so has to come along.
bool comesFromAbove(PcpNodeRef node) {
    for (; node && !node.IsRootNode(); node = node.GetParentNode())
        if (!node.IsDueToAncestor()) return false;
    return true;
}

SdfLayerRefPtr copyOf(const UsdPrim& prim) {
    const SdfPath to = holder().AppendChild(prim.GetName());
    // What is inside of an instance may be composed for another one of its kind.
    const PcpPrimIndex& index = prim.GetPrimIndex();
    if (!index.IsValid()) return nullptr;
    SdfPath theirs = index.GetPath(), ours = prim.GetPath();
    while (theirs != ours && theirs.GetName() == ours.GetName()) {
        theirs = theirs.GetParentPath();
        ours = ours.GetParentPath();
    }
    std::vector<Part> parts;
    for (const PcpNodeRef& node : index.GetNodeRange()) {
        if (!node.CanContributeSpecs() || !node.HasSpecs() || !comesFromAbove(node)) continue;
        const PcpLayerStackRefPtr stack = node.GetLayerStack();
        const bool isLocal = stack->GetIdentifier().rootLayer == gStage->GetRootLayer();
        const auto map = node.GetMapToRoot().Evaluate();
        auto toStage = [&](const SdfPath& p) {
            const SdfPath there = map.MapSourceToTarget(p);
            return there.IsEmpty() ? there : there.StripAllVariantSelections().ReplacePrefix(theirs, ours);
        };
        const auto& layers = stack->GetLayers();
        for (size_t i = 0; i < layers.size(); ++i) {
            if (!layers[i]->HasSpec(node.GetPath())) continue;
            const SdfLayerOffset* local = stack->GetLayerOffsetForLayer(i);
            const SdfLayerRefPtr part = extract(layers[i], node.GetPath(), to, toStage,
                isLocal ? "" : stack->GetIdentifier().rootLayer->GetIdentifier());
            if (part) parts.emplace_back(part, map.GetTimeOffset() * (local ? *local : SdfLayerOffset()));
        }
    }
    return parts.empty() ? nullptr : merge(parts);
}

/// Copies a prim into a layer of its own.
SdfLayerRefPtr take(const std::string& id, const std::string& path, std::string* why) {
    *why = "There is no such prim.";
    const SdfPath from(path);
    if (!from.IsPrimPath()) return nullptr;
    Complaints complaints;
    SdfLayerRefPtr out;
    if (id.empty()) {
        if (const UsdPrim prim = gStage->GetPrimAtPath(from)) out = copyOf(prim);
    } else if (const SdfLayerHandle layer = SdfLayer::Find(id); layer && layer->GetPrimAtPath(from)) {
        out = extract(layer, from, holder().AppendChild(from.GetNameToken()), [](const SdfPath& p) { return p; }, "");
    }
    if (!out) *why = complaints.take(*why);
    return out;
}

std::string paste(const SdfLayerRefPtr& copy, const std::string& id, const std::string& parentPath, const char* verb) {
    const Place at(id, parentPath);
    if (const std::string why = whyNoChildren(at, id, parentPath); !why.empty()) return fail(why);
    // Times that the layer shifts have to be written the other way around.
    const SdfLayerOffset shift = at.prim ? at.target.GetMapFunction().GetTimeOffset().GetInverse() : SdfLayerOffset();
    const SdfLayerRefPtr source = SdfLayer::CreateAnonymous("copy.usda");
    source->TransferContent(merge({{copy, shift}}));
    UsdUtilsModifyAssetPaths(source, [&](const std::string& p) { return relativeTo(at.layer, p); }, true);
    const SdfPrimSpecHandle all = source->GetPrimAtPath(holder());
    std::vector<std::string> names;
    for (const auto& c : all->GetNameChildren()) names.push_back(c->GetName());
    if (names.empty()) return fail("There is nothing to paste.");

    Complaints complaints;
    Transaction step(std::string(verb) + (names.size() == 1 ? names[0] : std::to_string(names.size()) + " prims"));
    if (!at.layer->HasSpec(at.path)) SdfJustCreatePrimInLayer(at.layer, at.path);
    Answer answer;
    for (const std::string& name : names) {
        const TfToken to(freeName(at, name));
        const SdfPath path = at.path.AppendChild(to);
        if (!SdfCopySpec(source, holder().AppendChild(TfToken(name)), at.layer, path))
            return fail(complaints.take("USD could not paste this here."));
        if (at.prim) answer.prim = at.prim.GetPath().AppendChild(to).GetString();
        answer.spec = path.GetString();
    }
    if (!complaints.mark.IsClean()) return fail(complaints.take(""));
    step.commit();
    return done(answer);
}

}  // namespace

std::string copyPrim(const std::string& id, const std::string& path) {
    std::string why;
    const SdfLayerRefPtr copy = take(id, path, &why);
    if (!copy) return fail(why);
    gCopy = copy;
    Answer answer;
    answer.value = SdfPath(path).GetName();
    return done(answer);
}

std::string pastePrim(const std::string& id, const std::string& parent) {
    return gCopy ? paste(gCopy, id, parent, "Paste ") : fail("There is nothing to paste.");
}

std::string duplicatePrim(const std::string& id, const std::string& path) {
    std::string why;
    const SdfLayerRefPtr copy = take(id, path, &why);
    return copy ? paste(copy, id, SdfPath(path).GetParentPath().GetString(), "Duplicate ") : fail(why);
}

std::string copyText(double longest) {
    if (!gCopy || textSize(gCopy->GetIdentifier()) > longest) return "";
    const SdfLayerRefPtr out = SdfLayer::CreateAnonymous("copy.usda");
    for (const auto& c : gCopy->GetPrimAtPath(holder())->GetNameChildren())
        SdfCopySpec(gCopy, c->GetPath(), out, SdfPath("/" + c->GetName()));
    std::string text;
    out->ExportToString(&text);
    return text;
}

std::string copyFromText(const std::string& text) {
    Complaints complaints;
    const SdfLayerRefPtr in = SdfLayer::CreateAnonymous("copy.usda");
    if (!in->ImportFromString(text)) return fail(complaints.take("USD cannot read this."));
    if (in->GetRootPrims().empty()) return fail("There are no prims in this text.");
    const SdfLayerRefPtr copy = emptyLayer();
    std::vector<std::string> names;
    for (const auto& p : in->GetRootPrims()) {
        names.push_back(p->GetName());
        SdfCopySpec(in, p->GetPath(), copy, holder().AppendChild(p->GetNameToken()));
    }
    gCopy = copy;
    Answer answer;
    answer.value = TfStringJoin(names, ", ");
    return done(answer);
}

void forgetCopy() { gCopy.Reset(); }
