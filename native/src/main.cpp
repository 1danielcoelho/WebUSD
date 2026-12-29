// The JavaScript interface of the core. The typed wrapper is src/core/worker.ts.
#include "check.h"
#include "copy.h"
#include "edit.h"
#include "history.h"
#include "inspect.h"
#include "loading.h"
#include "meta.h"
#include "prims.h"
#include "python.h"
#include "scene.h"
#include "schemas.h"
#include "send.h"
#include "stats.h"
#include "sublayers.h"
#include "text.h"
#include "transform.h"

#include "pxr/base/plug/registry.h"
#include "pxr/base/tf/diagnosticMgr.h"
#include "pxr/base/tf/notice.h"
#include "pxr/base/tf/stringUtils.h"
#include "pxr/base/tf/weakBase.h"
#include "pxr/base/work/threadLimits.h"
#include "pxr/usd/ar/asset.h"
#include "pxr/usd/ar/resolver.h"
#include "pxr/usd/sdf/layer.h"
#include "pxr/usd/usd/notice.h"

#include <emscripten/bind.h>

using emscripten::val;

UsdStageRefPtr gStage;

namespace {

/// Collects what USD would otherwise print, so the page can show it.
class Diagnostics final : public TfDiagnosticMgr::Delegate {
public:
    void IssueError(const TfError& e) override { add("error", e.GetCommentary()); }
    void IssueWarning(const TfWarning& w) override { add("warning", w.GetCommentary()); }
    void IssueStatus(const TfStatus&) override {}
    void IssueFatalError(const TfCallContext&, const std::string& m) override { add("fatal", m); }
    void add(const char* level, const std::string& text) {
        if (log.size() < 500) log.push_back({level, text});
    }
    std::vector<std::pair<std::string, std::string>> log;
};
Diagnostics gDiagnostics;

/// Collects what changes on the stage, so that the page can redraw only that.
struct Changes : TfWeakBase {
    void add(const UsdNotice::ObjectsChanged& n) {
        for (const SdfPath& p : n.GetResyncedPaths()) note(p, !p.IsPropertyPath());
        for (const SdfPath& p : n.GetChangedInfoOnlyPaths()) note(p, false);
    }
    void note(const SdfPath& p, bool all) {
        // Primvars and materials are inherited, so everything below may look different.
        const bool inherited = p.IsPropertyPath() &&
                               (TfStringStartsWith(p.GetName(), "primvars:") ||
                                TfStringStartsWith(p.GetName(), "material:binding"));
        (all || inherited ? resynced : changed).insert(p.GetPrimPath());
    }
    void reset() { resynced.clear(); changed.clear(); }
    SdfPathSet resynced;   // these prims and everything below them
    SdfPathSet changed;    // only these prims
};
Changes gChanges;

/// Layers read while a stage is being opened. Opening takes several rounds, and
/// this keeps each round from reading the same files again.
std::vector<SdfLayerRefPtr> gKept;
/// What a stage hands on to the next one that is opened from the same file.
SdfLayerRefPtr gSession;
std::vector<std::string> gMuted;

/// How USD fills the time between two keys. Not part of a scene, but up to who opens it.
UsdInterpolationType gInterpolation = UsdInterpolationTypeLinear;

void keepLayers() {
    gKept.clear();
    for (const auto& l : gStage->GetUsedLayers()) gKept.push_back(l);
}

void init() {
    ArSetPreferredResolver("WebResolver");
    WorkSetConcurrencyLimit(1);
    TfDiagnosticMgr::GetInstance().AddDelegate(&gDiagnostics);
    TfNotice::Register(TfCreateWeakPtr(&gChanges), &Changes::add);
}

std::string version() {
    return std::to_string(PXR_MINOR_VERSION) + "." +
           (PXR_PATCH_VERSION < 10 ? "0" : "") + std::to_string(PXR_PATCH_VERSION);
}

/// Lets go of all layers, so that they are read from their files again. The
/// session layer, the muted layers and the edit target are kept.
void releaseLayers() {
    clearScene();
    clearHistory();
    if (gStage) {
        gSession = SdfLayerRefPtr(gStage->GetSessionLayer());
        gMuted = gStage->GetMutedLayers();
    }
    // What was not saved is gone.
    forgetNewLayers();
    gStage.Reset();
    gKept.clear();
}

void closeStage() {
    releaseLayers();
    forgetEdits();
    forgetNewLayers();
    forgetCopy();
    resetLoading();
    forgetPython();
    gSession.Reset();
    gMuted.clear();
}

/// Whether USD can read a file. Leaves its complaints in the log.
bool canRead(const std::string& path) { return bool(SdfLayer::OpenAsAnonymous(path)); }

/// Opens a stage without its payloads, and plans to load those. Returns the
/// paths USD looked for in vain; the page adds those files and calls this again.
/// The session layer, the muted layers and what is loaded carry over from one
/// round to the next.
std::string openStage(const std::string& path) {
    clearScene();
    takeMisses();
    gDiagnostics.log.clear();
    if (gStage) keepLayers();
    const SdfLayerRefPtr root = SdfLayer::FindOrOpen(path);
    UsdStageRefPtr stage;
    if (gStage) {
        gSession = SdfLayerRefPtr(gStage->GetSessionLayer());
        gMuted = gStage->GetMutedLayers();
    }
    if (root && gSession) {
        stage = UsdStage::Open(root, gSession, UsdStage::LoadNone);
        stage->MuteAndUnmuteLayers(gMuted, {});
    } else if (root) {
        stage = UsdStage::Open(root, UsdStage::LoadNone);
    }
    if (stage) {
        stage->SetInterpolationType(gInterpolation);
        gStage = stage;
        keepLayers();
    } else {
        gStage.Reset();
    }
    checkTarget();
    if (gStage) wantPayloads(SdfPath::AbsoluteRootPath());
    gChanges.reset();
    gChanges.resynced.insert(SdfPath::AbsoluteRootPath());
    Json j;
    j.beginObj().kv("ok", bool(stage));
    j.key("misses").beginArr();
    for (const auto& m : takeMisses()) j.val(m);
    j.endArr().endObj();
    return j.out;
}

void setInterpolation(bool linear) {
    gInterpolation = linear ? UsdInterpolationTypeLinear : UsdInterpolationTypeHeld;
    if (!gStage) return;
    gStage->SetInterpolationType(gInterpolation);
    forgetTransforms();
    // USD says that everything changed, but it is only about what moves.
    gChanges.reset();
}

/// Prims that changed since the last call or since the stage was opened.
std::string takeChanges() {
    Json j;
    j.beginObj().key("resynced").beginArr();
    for (const SdfPath& p : gChanges.resynced) j.val(p.GetString());
    j.endArr().key("changed").beginArr();
    for (const SdfPath& p : gChanges.changed) j.val(p.GetString());
    j.endArr().endObj();
    gChanges.reset();
    return j.out;
}

/// Plans to load the payloads that a change to the stage brought in. Returns their number.
int wantChanged() {
    size_t n = 0;
    SdfPath last;
    for (const SdfPath& p : gChanges.resynced) {
        if (!last.IsEmpty() && p.HasPrefix(last)) continue;
        last = p;
        n += wantPayloads(p, true);
    }
    return (int)n;
}

val instancesOf(const val& items) { return instances(emscripten::vecFromJSArray<int>(items)); }

void retry(const val& prims) { retryPayloads(emscripten::vecFromJSArray<std::string>(prims)); }

std::string extend(const val& prims) { return extendScene(emscripten::vecFromJSArray<std::string>(prims)); }

/// @returns {"edited": whether it changed anything, "result": what runPython returns}
std::string python(const std::string& code, const std::string& file, const val& prims, double time) {
    gChanges.reset();
    bool edited = false;
    gInScript = true;
    const std::string result = runPython(code, file, emscripten::vecFromJSArray<std::string>(prims), time, &edited);
    gInScript = false;
    edited |= !gChanges.resynced.empty() || !gChanges.changed.empty();
    return std::string("{\"edited\":") + (edited ? "true" : "false") + ",\"result\":" + result + "}";
}

/// Bytes of any asset USD can open, including files inside a .usdz.
val readAsset(const std::string& path) {
    ArResolver& resolver = ArGetResolver();
    const ArResolvedPath resolved = resolver.Resolve(path);
    const auto asset = resolved ? resolver.OpenAsset(resolved) : nullptr;
    const auto buffer = asset ? asset->GetBuffer() : nullptr;
    if (!buffer) return val::null();
    return val(emscripten::typed_memory_view(
                   asset->GetSize(), reinterpret_cast<const uint8_t*>(buffer.get())))
        .call<val>("slice");
}

std::string transform(const std::string& prim, const std::string& tool, const val& by, double step,
                      double time, int gesture) {
    return transformPrim(prim, tool, emscripten::vecFromJSArray<double>(by), step, time, gesture);
}

std::string targets(const std::string& layer, const std::string& prim, const std::string& name, const val& paths) {
    return setTargets(layer, prim, name, emscripten::vecFromJSArray<std::string>(paths));
}

std::string send(const std::string& prim, const std::string& fromLayer, const std::string& fromPath, const std::string& toLayer,
                 const std::string& toPath, const val& items, bool below, bool keep) {
    return sendOpinions(prim, fromLayer, fromPath, toLayer, toPath, emscripten::vecFromJSArray<std::string>(items), below, keep);
}

std::string takeDiagnostics() {
    Json j;
    j.beginArr();
    for (const auto& [level, text] : gDiagnostics.log)
        j.beginObj().kv("level", level).kv("text", text).endObj();
    j.endArr();
    gDiagnostics.log.clear();
    return j.out;
}

val misses() {
    val out = val::array();
    for (const auto& m : takeMisses()) out.call<void>("push", m);
    return out;
}

}  // namespace

/// Binds a function that may bring in files. As name + "Async", it returns a
/// promise and can wait for them, where the browser supports that.
template <class F> void opening(const char* name, F f) {
    emscripten::function(name, f);
    emscripten::function((std::string(name) + "Async").c_str(), f, emscripten::async());
}

EMSCRIPTEN_BINDINGS(webusd) {
    using emscripten::function;
    function("mayWait", +[](bool may) { gMayWait = may; });
    function("wantChanged", &wantChanged);
    function("retryPayloads", &retry);
    function("stopLoading", +[] { return (int)stopLoading(); });
    function("unloadPrim", +[](const std::string& p) { return (int)unloadPrim(p); });
    function("loadPrim", +[](const std::string& p) { return (int)loadPrim(p); });
    function("payloadsBelow", &payloadsBelow);
    function("unloadedBoxes", &unloadedBoxes);
    function("extendScene", &extend);
    function("instances", &instancesOf);
    opening("loadMore", &loadMore);
    function("startPython", &startPython);
    opening("runPython", &python);
    function("completePython", &completePython);
    function("init", &init);
    function("version", &version);
    opening("openStage", &openStage);
    function("closeStage", &closeStage);
    function("releaseLayers", &releaseLayers);
    function("canRead", &canRead);
    function("takeMisses", &misses);
    function("takeDiagnostics", &takeDiagnostics);
    function("takeChanges", &takeChanges);
    function("readAsset", &readAsset);

    function("setTarget", &setTarget);
    function("setValue", &setValue);
    function("removeValue", &removeValue);
    opening("setMetadata", &setMetadata);
    function("addProperty", &addProperty);
    function("typeNames", &typeNames);
    opening("removeMetadata", &removeMetadata);
    opening("setVariant", &setVariant);
    opening("addPrim", &addPrim);
    opening("renamePrim", &renamePrim);
    opening("reparentPrim", &reparentPrim);
    opening("deletePrim", &deletePrim);
    function("setTargets", &targets);
    function("bindMaterial", &bindMaterial);
    opening("addSublayer", &addSublayer);
    opening("newSublayer", &newSublayer);
    opening("removeSublayer", &removeSublayer);
    opening("moveSublayer", &moveSublayer);
    opening("swapSublayer", &swapSublayer);
    opening("setSublayerOffset", &setSublayerOffset);
    function("copyPrim", &copyPrim);
    opening("pastePrim", &pastePrim);
    opening("duplicatePrim", &duplicatePrim);
    function("copyText", &copyText);
    function("copyFromText", &copyFromText);
    function("apiSchemas", &apiSchemas);
    opening("applySchema", &applySchema);
    opening("addVariant", &addVariant);
    function("setVariantTarget", &setVariantTarget);
    function("addKey", &addKey);
    function("statistics", &statistics);
    function("checkStage", &checkStage);
    opening("fixAll", &fixAll);
    function("sitesOf", &sitesOf);
    opening("sendOpinions", &send);
    function("setMaterialView", &setMaterialView);
    function("exportStage", &exportStage);
    function("materials", &materials);
    function("attributeType", &attributeType);
    opening("jumpTo", &jumpTo);
    opening("removePrim", &removePrim);
    opening("addReference", &addReference);
    opening("removeReference", &removeReference);
    function("gizmoInfo", &gizmoInfo);
    function("transformPrim", &transform);
    opening("undo", &undo);
    opening("redo", &redo);
    function("valueText", &valueText);
    function("timeSamples", &timeSamples);
    function("exportLayer", &exportLayer);
    function("markSaved", &markSaved);

    function("stageInfo", &stageInfo);
    function("layers", &layers);
    opening("setLayerMuted", &setLayerMuted);
    function("layerText", &layerText);
    function("textSize", &textSize);
    opening("setLayerText", &setLayerText);
    function("documentation", &documentation);
    function("schemaDocumentation", &schemaDocumentation);
    function("setInterpolation", &setInterpolation);
    function("primChildren", &primChildren);
    function("findRows", &findRows);
    function("primInfo", &primInfo);
    function("propertyInfo", &propertyInfo);
    function("primsTouchedBy", &primsTouchedBy);
    function("primFromSpec", &primFromSpec);
    function("specChildren", &specChildren);
    function("specInfo", &specInfo);

    function("buildScene", &buildScene);
    function("geometry", &geometry);
    function("evaluate", &evaluate);
    function("materialInfo", &materialInfo);
}
