#include "place.h"
#include "history.h"

#include "pxr/base/tf/pathUtils.h"
#include "pxr/base/tf/stringUtils.h"
#include "pxr/usd/ar/packageUtils.h"
#include "pxr/usd/pcp/layerStack.h"
#include "pxr/usd/pcp/node.h"
#include "pxr/usd/sdf/fileFormat.h"
#include "pxr/usd/usd/editContext.h"
#include "pxr/usd/usd/primCompositionQuery.h"
#include "pxr/usd/usd/variantSets.h"

#include <algorithm>

/// The layer that edits go to. Not always one of the local layers.
static std::string gTarget;
/// The variant that edits go into, if any.
static struct { SdfPath prim; std::string set, name; } gVariant;

std::string fail(const std::string& why) {
    return Json().beginObj().kv("ok", false).kv("error", why).endObj().out;
}

std::string done(const Answer& a) {
    Json j;
    j.beginObj().kv("ok", true);
    if (a.winner) j.kv("winner", a.winner->GetIdentifier());
    if (a.hiddenSamples)
        j.kv("hiddenSamples", a.hiddenSamples).kv("hiddenIn", a.hiddenIn->GetIdentifier());
    if (!a.value.empty()) j.kv("value", a.value);
    if (!a.prim.empty()) j.kv("prim", a.prim);
    if (!a.spec.empty()) j.kv("spec", a.spec);
    if (!a.layers.empty()) {
        j.key("layers").beginArr();
        for (const auto& id : a.layers) j.val(id);
        j.endArr();
    }
    return j.endObj().out;
}

Place::Place(const std::string& id, const std::string& primPath) : path(primPath), name(path.GetName()) {
    if (!id.empty()) {
        layer = SdfLayer::Find(id);
        if (!layer) why = "That layer is not loaded.";
        else if (isLocked(layer)) why = "Layers inside of a .usdz cannot be edited.";
        return;
    }
    prim = gStage->GetPrimAtPath(path);
    why = editTargetFor(prim, &target);
    layer = target.GetLayer();
    path = target.MapToSpecPath(path);
}

std::string badName(const std::string& name) {
    return SdfPath::IsValidIdentifier(name) ? "" :
        "“" + name + "” cannot be the name of a prim. Use letters, digits and _, and no digit at the start.";
}

std::string whyNoChildren(const Place& at, const std::string& id, const std::string& parentPath) {
    if (id.empty() && SdfPath(parentPath).IsAbsoluteRootPath() && !gStage->HasLocalLayer(targetLayer()))
        return "Edits go to " + targetLayer()->GetDisplayName() +
               ". The scene only references parts of it, so a prim at its top would not show up.";
    if (!at) return at.why;
    if (at.prim && at.prim.IsInstance())
        return at.prim.GetName().GetString() + " is an instance. All of these share the same prims, so nothing can be added to only one.";
    return at.prim || at.layer->GetPrimAtPath(at.path) ? "" : "The layer has no such prim.";
}

std::string freeName(const Place& at, const std::string& name) {
    auto isTaken = [&](const std::string& n) {
        const TfToken child(n);
        return (at.prim && gStage->GetPrimAtPath(at.prim.GetPath().AppendChild(child))) ||
               at.layer->HasSpec(at.path.AppendChild(child));
    };
    if (!isTaken(name)) return name;
    const std::string base = name.substr(0, name.find_last_not_of("0123456789") + 1);
    for (int n = std::max(1, atoi(name.c_str() + base.size()) + 1); ; ++n)
        if (const std::string next = base + std::to_string(n); !isTaken(next)) return next;
}

std::string relativeTo(const SdfLayerHandle& layer, const std::string& path) {
    return layer->IsAnonymous() ? path : pathBetween(layer->GetIdentifier(), path);
}

std::string pathBetween(const std::string& file, const std::string& path) {
    if (path.empty() || path[0] != '/') return path;
    const auto from = TfStringSplit(TfGetPathName(file), "/");
    const auto to = TfStringSplit(path, "/");
    size_t same = 0;
    while (same + 1 < from.size() && same + 1 < to.size() && from[same] == to[same]) ++same;
    if (same < 2) return path;   // nothing in common but the root
    std::string out = same + 1 == from.size() ? "./" : "";
    for (size_t i = same; i + 1 < from.size(); ++i) out += "../";
    return out + TfStringJoin(std::vector<std::string>(to.begin() + same, to.end()), "/");
}

bool assign(const Place& at, const UsdAttribute& attr, const VtValue& v, double t, Answer* answer) {
    const SdfPath path = at.path.AppendProperty(attr.GetName());
    // Where this layer already has keys, set one. Otherwise set a plain value.
    const bool keyed = !std::isnan(t) && at.layer->GetNumTimeSamplesForPath(path) > 0;
    auto strongest = [&] {
        for (const auto& s : attr.GetPropertyStack(toTime(t))) if (hasValue(s)) return s->GetLayer();
        return SdfLayerHandle();
    };
    // A plain value in a stronger layer replaces all keys of the weaker ones.
    const size_t samples = keyed ? 0 : attr.GetNumTimeSamples();
    const SdfLayerHandle animatedIn = samples ? strongest() : SdfLayerHandle();
    {
        UsdEditContext context(gStage, at.target);
        if (!attr.Set(v, keyed ? UsdTimeCode(t) : UsdTimeCode::Default())) return false;
    }
    const SdfLayerHandle winner = strongest();
    if (winner && winner != at.layer) answer->winner = winner;
    else if (animatedIn && animatedIn != at.layer) {
        answer->hiddenSamples = samples;
        answer->hiddenIn = animatedIn;
    }
    return true;
}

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
    if (gVariant.set.empty()) return;
    const UsdPrim prim = gStage->GetPrimAtPath(gVariant.prim);
    if (!prim || !gStage->HasLocalLayer(layer) || prim.GetVariantSet(gVariant.set).GetVariantSelection() != gVariant.name)
        gVariant = {};
}

std::string setVariantTarget(const std::string& path, const std::string& set, const std::string& name) {
    gVariant = {};
    if (set.empty()) return done();
    const SdfPath prim(path);
    UsdEditTarget target;
    const std::string why = editTargetFor(gStage->GetPrimAtPath(prim), &target);
    if (!why.empty()) return fail(why);
    if (!gStage->HasLocalLayer(targetLayer()))
        return fail("This only works while edits go to a layer of the scene itself, not to one that is referenced.");
    gVariant = {prim, set, name};
    checkTarget();
    return gVariant.set.empty() ? fail("This variant is not selected.") : done();
}

static decltype(gVariant) gAside;
OutsideOfVariant::OutsideOfVariant() { std::swap(gAside, gVariant); }
OutsideOfVariant::~OutsideOfVariant() { std::swap(gAside, gVariant); }

std::string editTargetFor(const UsdPrim& prim, UsdEditTarget* out) {
    if (!prim) return "There is no such prim.";
    if (prim.IsInstanceProxy() || prim.IsInPrototype())
        return "This prim is part of an instance. Edit it in a layer that it comes from.";
    const SdfLayerHandle layer = targetLayer();
    if (gStage->HasLocalLayer(layer)) {
        if (!gVariant.set.empty() && prim.GetPath().HasPrefix(gVariant.prim)) {
            *out = UsdEditTarget::ForLocalDirectVariant(layer, gVariant.prim.AppendVariantSelection(gVariant.set, gVariant.name));
            return "";
        }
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

void forgetEdits() {
    clearHistory();
    gTarget.clear();
    gVariant = {};
}

void writeEditState(Json& j) {
    j.kv("target", gTarget);
    if (!gVariant.set.empty())
        j.key("inVariant").beginObj().kv("prim", gVariant.prim.GetString()).kv("set", gVariant.set).kv("name", gVariant.name).endObj();
    writeHistory(j);
}
