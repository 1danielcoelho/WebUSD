#include "loading.h"

#include "pxr/usd/usd/primRange.h"
#include "pxr/usd/usd/stageLoadRules.h"
#include "pxr/usd/usdGeom/modelAPI.h"
#include "pxr/usd/usdGeom/xformCache.h"

#include <algorithm>
#include <deque>
#include <emscripten.h>
#include <emscripten/heap.h>

static std::deque<SdfPath> gWanted;
/// Prims whose payload stays out, also when the scene is opened again.
static SdfPathSet gLeftOut;
/// Prims whose payload was loaded on this stage.
static SdfPathSet gLoaded;

/// Prims with a payload that is not loaded, without looking below them.
static std::vector<UsdPrim> unloadedBelow(const SdfPath& root) {
    std::vector<UsdPrim> out;
    const UsdPrim start = gStage->GetPrimAtPath(root);
    if (!start) return out;
    // Copies that are instances have to agree on what is loaded.
    UsdPrimRange range(start, UsdTraverseInstanceProxies(UsdPrimAllPrimsPredicate));
    for (auto it = range.begin(); it != range.end(); ++it) {
        if (!it->IsActive()) it.PruneChildren();
        else if (it->HasAuthoredPayloads() && !it->IsLoaded()) {
            out.push_back(*it);
            it.PruneChildren();
        }
    }
    return out;
}

void resetLoading() {
    gWanted.clear();
    gLoaded.clear();
    gLeftOut.clear();
}
size_t stopLoading() {
    const size_t n = gWanted.size();
    gLeftOut.insert(gWanted.begin(), gWanted.end());
    gWanted.clear();
    return n;
}

size_t wantPayloads(const SdfPath& root, bool soon) {
    SdfPathVector wanted;
    // The page opens another stage, or a script unloaded something.
    if (root.IsAbsoluteRootPath()) gLoaded.clear();
    for (const UsdPrim& p : unloadedBelow(root)) {
        if (gLoaded.count(p.GetPath())) gLeftOut.insert(p.GetPath());
        if (!gLeftOut.count(p.GetPath())) wanted.push_back(p.GetPath());
    }
    gWanted.insert(soon ? gWanted.begin() : gWanted.end(), wanted.begin(), wanted.end());
    return wanted.size();
}

std::string loadMore(double ms) {
    const double start = emscripten_get_now();
    SdfPathVector loaded;
    // Every call has a cost of its own, so take many where that is quick.
    size_t take = 1;
    while (!gWanted.empty() && emscripten_get_now() - start < ms) {
        SdfPathSet now;
        while (!gWanted.empty() && now.size() < take) {
            now.insert(gWanted.front());
            gWanted.pop_front();
        }
        const double before = emscripten_get_now();
        gStage->LoadAndUnload(now, {}, UsdLoadWithoutDescendants);
        if (emscripten_get_now() - before < ms / 8) take *= 2;
        else if (take > 1) take /= 2;
        for (const SdfPath& p : now) {
            loaded.push_back(p);
            gLoaded.insert(p);
            wantPayloads(p);
        }
    }
    Json j;
    j.beginObj().key("loaded").beginArr();
    for (const SdfPath& p : loaded) j.val(p.GetString());
    j.endArr().kv("left", gWanted.size());
    j.kv("memory", (double)emscripten_get_heap_size());
    j.endObj();
    return j.out;
}

void retryPayloads(const std::vector<std::string>& prims) {
    SdfPathSet paths;
    for (const std::string& p : prims) paths.insert(SdfPath(p));
    gStage->LoadAndUnload({}, paths);
    for (const SdfPath& p : paths) gLoaded.erase(p);
    std::erase_if(gWanted, [&](const SdfPath& w) {
        return std::any_of(paths.begin(), paths.end(), [&](const SdfPath& p) { return w.HasPrefix(p); });
    });
    gWanted.insert(gWanted.begin(), paths.begin(), paths.end());
}

size_t loadPrim(const std::string& path) {
    const SdfPath root(path);
    std::erase_if(gLeftOut, [&](const SdfPath& p) { return p.HasPrefix(root) || root.HasPrefix(p); });
    std::erase_if(gLoaded, [&](const SdfPath& p) { return p.HasPrefix(root); });
    std::erase_if(gWanted, [&](const SdfPath& p) { return p.HasPrefix(root); });
    return wantPayloads(root, true);
}

size_t unloadPrim(const std::string& path) {
    const SdfPath root(path);
    std::erase_if(gWanted, [&](const SdfPath& p) { return p.HasPrefix(root); });
    gStage->Unload(root);
    const std::vector<UsdPrim> below = unloadedBelow(root);
    for (const UsdPrim& p : below) gLeftOut.insert(p.GetPath());
    return below.size();
}

std::string payloadsBelow(const std::string& path) {
    bool loaded = false, unloaded = false;
    if (const UsdPrim prim = gStage->GetPrimAtPath(SdfPath(path)))
        for (const UsdPrim& p : UsdPrimRange(prim, UsdPrimAllPrimsPredicate)) {
            if (!p.IsActive() || !p.HasAuthoredPayloads()) continue;
            (p.IsLoaded() ? loaded : unloaded) = true;
            if (loaded && unloaded) break;
        }
    return Json().beginObj().kv("loaded", loaded).kv("unloaded", unloaded).endObj().out;
}

std::string unloadedBoxes(double t, int limit) {
    const UsdTimeCode time = toTime(t);
    UsdGeomXformCache xforms(time);
    Json j;
    j.beginArr();
    for (const UsdPrim& p : unloadedBelow(SdfPath::AbsoluteRootPath())) {
        VtVec3fArray extents;
        if (!UsdGeomModelAPI(p).GetExtentsHint(&extents, time)) continue;
        GfRange3d box;  // of all purposes together
        for (size_t i = 0; i + 1 < extents.size(); i += 2)
            if (extents[i][0] <= extents[i + 1][0])
                box.UnionWith(GfRange3d(extents[i], extents[i + 1]));
        if (box.IsEmpty()) continue;
        if (limit-- <= 0) break;
        const GfMatrix4d m = xforms.GetLocalToWorldTransform(p);
        j.beginObj().kv("path", p.GetPath().GetString()).key("matrix").beginArr();
        for (int i = 0; i < 16; ++i) j.val(m.GetArray()[i]);
        j.endArr().key("box").beginArr();
        for (int i = 0; i < 3; ++i) j.val(box.GetMin()[i]);
        for (int i = 0; i < 3; ++i) j.val(box.GetMax()[i]);
        j.endArr().endObj();
    }
    j.endArr();
    return j.out;
}
