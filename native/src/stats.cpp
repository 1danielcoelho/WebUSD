#include "stats.h"

#include "pxr/usd/usd/primRange.h"
#include "pxr/usd/usdGeom/mesh.h"
#include "pxr/usd/usdGeom/pointInstancer.h"
#include "pxr/usd/usdLux/lightAPI.h"
#include "pxr/usd/usdShade/material.h"
#include "pxr/usd/usdSkel/bindingAPI.h"
#include "pxr/usd/usdSkel/root.h"

#include <emscripten.h>

#include <algorithm>
#include <map>
#include <set>

namespace {

// Not constants, as USD's own may not be there yet when those are initialized.
Usd_PrimFlagsPredicate everything() { return UsdTraverseInstanceProxies(UsdPrimAllPrimsPredicate); }

/// How many things there are of each size. The last one is for all that are larger.
struct Histogram {
    std::vector<double> limits;
    std::vector<double> counts = std::vector<double>(limits.size() + 1);
    void add(double size, double times = 1) {
        counts[std::lower_bound(limits.begin(), limits.end(), size) - limits.begin()] += times;
    }
    void write(Json& j, const char* name) const {
        j.key(name).beginObj().key("limits").beginArr();
        for (double l : limits) j.val(l);
        j.endArr().key("counts").beginArr();
        for (double c : counts) j.val(c);
        j.endArr().endObj();
    }
};

struct Counter {
    std::map<SdfPath, size_t> faces;       // of the meshes seen so far. Instances share them
    std::map<SdfPath, double> facesBelow;  // of the prototypes of point instancers
    bool nested = false;

    size_t facesOf(const UsdPrim& mesh) {
        const UsdPrim source = mesh.IsInstanceProxy() ? mesh.GetPrimInPrototype() : mesh;
        const auto known = faces.find(source.GetPath());
        if (known != faces.end()) return known->second;
        VtIntArray counts;
        // Those that are animated may have nothing else.
        UsdGeomMesh(source).GetFaceVertexCountsAttr().Get(&counts, UsdTimeCode::EarliestTime());
        return faces[source.GetPath()] = counts.size();
    }
    /// Calls f(faces of the prototype, number of its instances).
    template <class F> void eachPrototype(const UsdPrim& instancer, F f) {
        const UsdGeomPointInstancer pi(instancer);
        SdfPathVector targets;
        pi.GetPrototypesRel().GetForwardedTargets(&targets);
        VtIntArray indices;
        pi.GetProtoIndicesAttr().Get(&indices, UsdTimeCode::EarliestTime());
        std::vector<double> times(targets.size());
        for (int i : indices) if (i >= 0 && size_t(i) < times.size()) ++times[i];
        for (size_t i = 0; i < targets.size(); ++i) f(facesAt(targets[i]), times[i]);
    }
    double facesAt(const SdfPath& root) {
        const auto known = facesBelow.find(root);
        if (known != facesBelow.end()) return known->second;
        facesBelow[root] = 0;  // in case it leads back to itself
        const UsdPrim prim = gStage->GetPrimAtPath(root);
        double n = 0;
        if (prim) {
            const UsdPrimRange range(prim, everything());
            for (auto p = range.begin(); p != range.end(); ++p) {
                if (p->IsA<UsdGeomMesh>()) n += facesOf(*p);
                else if (p->IsA<UsdGeomPointInstancer>()) {
                    nested = true;
                    eachPrototype(*p, [&](double faces, double times) { n += faces * times; });
                    p.PruneChildren();
                }
            }
        }
        return facesBelow[root] = n;
    }
};

/// The ones with the most of something.
struct Top {
    std::multimap<double, std::string, std::greater<>> all;
    void add(double n, const UsdPrim& p) {
        if (n <= 0 || (all.size() == 10 && n <= all.rbegin()->first)) return;
        all.emplace(n, p.GetPath().GetString());
        if (all.size() > 10) all.erase(std::prev(all.end()));
    }
    void write(Json& j, const char* name) const {
        j.key(name).beginArr();
        for (const auto& [n, path] : all) j.beginObj().kv("path", path).kv("count", n).endObj();
        j.endArr();
    }
};

}  // namespace

std::string statistics() {
    const double start = emscripten_get_now();
    const std::vector<double> sizes = {1e3, 1e4, 1e5, 1e6, 1e7, 1e8};
    Histogram plain{sizes}, skinned{sizes}, instanced{sizes}, depths{{0, 3, 10, 30, 50, 100, 300}};
    size_t prims = 0, instanceable = 0, instances = 0, proxies = 0, inactive = 0, unloaded = 0;
    size_t meshes = 0, skinnedMeshes = 0, materials = 0, instancers = 0, lights = 0;
    double points = 0, faces = 0;
    std::set<std::string> contexts;
    std::map<std::string, size_t> types;
    Counter counter;
    Top largest, most;

    std::vector<bool> inSkel;  // for each level above, whether that is inside of a SkelRoot
    const UsdPrimRange range = UsdPrimRange(gStage->GetPseudoRoot(), everything());
    for (const UsdPrim& p : range) {
        if (p.IsPseudoRoot()) continue;
        const size_t depth = p.GetPath().GetPathElementCount() - 1;
        inSkel.resize(depth + 1);
        inSkel[depth] = (depth && inSkel[depth - 1]) || p.IsA<UsdSkelRoot>();
        ++prims;
        depths.add((double)depth);
        ++types[p.GetTypeName().GetString()];
        instances += p.IsInstance();
        proxies += p.IsInstanceProxy();
        instanceable += p.IsInstanceable();
        inactive += !p.IsActive();
        unloaded += p.IsActive() && p.HasAuthoredPayloads() && !p.IsLoaded();
        lights += p.HasAPI<UsdLuxLightAPI>();
        if (p.IsA<UsdGeomMesh>()) {
            const bool isSkinned = inSkel[depth] && p.HasAPI<UsdSkelBindingAPI>();
            const size_t n = counter.facesOf(p);
            ++(isSkinned ? skinnedMeshes : meshes);
            (isSkinned ? skinned : plain).add((double)n);
            faces += n;
            if (!p.IsInstanceProxy()) largest.add((double)n, p);
        } else if (p.IsA<UsdShadeMaterial>()) {
            ++materials;
            for (const UsdShadeOutput& o : UsdShadeMaterial(p).GetSurfaceOutputs()) {
                const std::string name = o.GetBaseName();
                const size_t end = name.rfind(":surface");
                contexts.insert(end == std::string::npos ? "" : name.substr(0, end));
            }
        } else if (p.IsA<UsdGeomPointInstancer>()) {
            ++instancers;
            double n = 0;
            counter.eachPrototype(p, [&](double size, double times) {
                instanced.add(size, times);
                n += times;
            });
            points += n;
            if (!p.IsInstanceProxy()) most.add(n, p);
        }
    }

    Json j;
    j.beginObj();
    j.kv("prims", prims).kv("instanceable", instanceable).kv("instances", instances).kv("proxies", proxies);
    j.kv("inactive", inactive).kv("unloaded", unloaded).kv("prototypes", gStage->GetPrototypes().size());
    j.kv("meshes", meshes).kv("skinnedMeshes", skinnedMeshes).kv("faces", faces).kv("materials", materials);
    j.kv("lights", lights).kv("pointInstancers", instancers).kv("points", points).kv("nested", counter.nested);
    j.key("contexts").beginArr();
    for (const std::string& c : contexts) j.val(c);
    j.endArr();
    std::vector<std::pair<size_t, std::string>> common;
    for (const auto& [type, n] : types) common.emplace_back(n, type);
    std::sort(common.rbegin(), common.rend());
    if (common.size() > 12) common.resize(12);
    j.key("types").beginArr();
    for (const auto& [n, type] : common) j.beginObj().kv("type", type).kv("count", n).endObj();
    j.endArr();
    plain.write(j, "meshSizes");
    skinned.write(j, "skinnedSizes");
    instanced.write(j, "instancedSizes");
    depths.write(j, "depths");
    largest.write(j, "largest");
    most.write(j, "most");
    j.kv("ms", emscripten_get_now() - start).endObj();
    return j.out;
}
