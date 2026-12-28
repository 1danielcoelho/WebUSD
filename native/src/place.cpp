#include "place.h"
#include "history.h"

#include "pxr/usd/ar/packageUtils.h"
#include "pxr/usd/pcp/layerStack.h"
#include "pxr/usd/pcp/node.h"
#include "pxr/usd/sdf/fileFormat.h"
#include "pxr/usd/usd/editContext.h"
#include "pxr/usd/usd/primCompositionQuery.h"

#include <algorithm>

/// The layer that edits go to. Not always one of the local layers.
static std::string gTarget;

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

Place::Place(const std::string& id, const std::string& primPath) : path(primPath) {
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

void forgetEdits() {
    clearHistory();
    gTarget.clear();
}

void writeEditState(Json& j) {
    j.kv("target", gTarget);
    writeHistory(j);
}
