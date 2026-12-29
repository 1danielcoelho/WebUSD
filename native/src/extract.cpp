#include "extract.h"

#include "pxr/base/tf/pathUtils.h"
#include "pxr/base/tf/stringUtils.h"
#include "pxr/usd/pcp/layerStack.h"
#include "pxr/usd/pcp/node.h"
#include "pxr/usd/pcp/primIndex.h"
#include "pxr/usd/sdf/copyUtils.h"
#include "pxr/usd/sdf/layerUtils.h"
#include "pxr/usd/sdf/listOp.h"
#include "pxr/usd/sdf/payload.h"
#include "pxr/usd/sdf/primSpec.h"
#include "pxr/usd/sdf/reference.h"
#include "pxr/usd/usd/flattenUtils.h"
#include "pxr/usd/usd/prim.h"
#include "pxr/usd/usdUtils/dependencies.h"

#include <optional>
#include <set>

SdfPath holder() { return SdfPath("/__copy"); }

SdfLayerRefPtr emptyLayer() {
    const SdfLayerRefPtr layer = SdfLayer::CreateAnonymous("copy.usda");
    SdfCreatePrimInLayer(layer, holder());
    return layer;
}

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
static void modify(const SdfLayerHandle& layer, const SdfPath& path, const TfToken& field, const typename List::ModifyCallback& f) {
    VtValue v = layer->GetField(path, field);
    if (!v.IsHolding<List>()) return;
    List list = v.UncheckedGet<List>();
    if (list.ModifyOperations(f)) layer->SetField(path, field, list);
}

/// Calls `f` for each path that a target, a connection, an inherit or a specialize leads to.
void modifyPaths(const SdfLayerHandle& layer, const SdfPath& below, const PathMap& f) {
    std::vector<SdfPath> all;
    layer->Traverse(below, [&](const SdfPath& p) { all.push_back(p); });
    auto map = [&](const SdfPath& p) -> std::optional<SdfPath> {
        const SdfPath there = f(p);
        return there.IsEmpty() ? std::nullopt : std::optional(there);
    };
    for (const SdfPath& p : all)
        for (const TfToken& field : {SdfFieldKeys->TargetPaths, SdfFieldKeys->ConnectionPaths,
                                     SdfFieldKeys->InheritPaths, SdfFieldKeys->Specializes})
            modify<SdfPathListOp>(layer, p, field, map);
}

/// Gives the references that lead to another prim of their own file the name of that file.
static void nameSource(const SdfLayerHandle& layer, const SdfPath& below, const std::string& source) {
    std::vector<SdfPath> all;
    layer->Traverse(below, [&](const SdfPath& p) { all.push_back(p); });
    auto refer = [&](auto arc) {
        if (arc.GetAssetPath().empty() && !arc.GetPrimPath().HasPrefix(below)) arc.SetAssetPath(source);
        return std::optional(arc);
    };
    for (const SdfPath& p : all) {
        modify<SdfReferenceListOp>(layer, p, SdfFieldKeys->References, refer);
        modify<SdfPayloadListOp>(layer, p, SdfFieldKeys->Payload, refer);
    }
}

void copyItems(const SdfLayerHandle& from, const SdfPath& path, const SdfLayerHandle& layer, const SdfPath& to,
               const std::vector<std::string>& items) {
    if (!layer->HasSpec(to)) SdfJustCreatePrimInLayer(layer, to);
    const SdfPath inScene = path.StripAllVariantSelections(), there = to.StripAllVariantSelections();
    for (const std::string& item : items) {
        const TfToken name(item[0] == '.' ? item.substr(1) : item);
        if (item[0] == '.') {
            if (from->HasSpec(path.AppendProperty(name))) SdfCopySpec(from, path.AppendProperty(name), layer, to.AppendProperty(name));
            continue;
        }
        const VtValue v = from->GetField(path, name);
        if (v.IsEmpty()) continue;
        layer->SetField(to, name, v);
        // The same that SdfCopySpec does with the paths of properties.
        if (v.IsHolding<SdfPathListOp>())
            modify<SdfPathListOp>(layer, to, name, [&](const SdfPath& p) { return std::optional(p.ReplacePrefix(inScene, there)); });
    }
}

SdfLayerRefPtr extract(const SdfLayerHandle& from, const SdfPath& path, const SdfPath& to,
                       const PathMap& toStage, const std::string& source, const std::vector<std::string>* items,
                       bool sameFolder) {
    const SdfLayerRefPtr out = emptyLayer();
    if (items) copyItems(from, path, out, to, *items);
    else if (!SdfCopySpec(from, path, out, to)) return nullptr;
    if (!sameFolder) UsdUtilsModifyAssetPaths(out, [&](const std::string& p) { return anchored(from, p); }, true);
    // USD has already changed the paths that stay inside of the prim.
    modifyPaths(out, to, [&](const SdfPath& p) { return p.HasPrefix(to) ? p : toStage(p); });
    if (!source.empty()) nameSource(out, to, source);
    return out;
}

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
