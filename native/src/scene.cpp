#include "scene.h"
#include "mesh.h"

#include "pxr/base/gf/matrix4d.h"
#include "pxr/base/tf/stringUtils.h"
#include "pxr/usd/usd/attribute.h"
#include "pxr/usd/usd/primRange.h"
#include "pxr/usd/usdGeom/basisCurves.h"
#include "pxr/usd/usdGeom/camera.h"
#include "pxr/usd/usdGeom/capsule.h"
#include "pxr/usd/usdGeom/cone.h"
#include "pxr/usd/usdGeom/cube.h"
#include "pxr/usd/usdGeom/cylinder.h"
#include "pxr/usd/usdGeom/gprim.h"
#include "pxr/usd/usdGeom/mesh.h"
#include "pxr/usd/usdGeom/plane.h"
#include "pxr/usd/usdGeom/pointInstancer.h"
#include "pxr/usd/usdGeom/points.h"
#include "pxr/usd/usdGeom/primvarsAPI.h"
#include "pxr/usd/usdGeom/scope.h"
#include "pxr/usd/usdGeom/sphere.h"
#include "pxr/usd/usdGeom/subset.h"
#include "pxr/usd/usdGeom/xformCache.h"
#include "pxr/usd/usdLux/blackbody.h"
#include "pxr/usd/usdLux/domeLight.h"
#include "pxr/usd/usdLux/lightAPI.h"
#include "pxr/usd/usdLux/shapingAPI.h"
#include "pxr/usd/usdShade/material.h"
#include "pxr/usd/usdShade/materialBindingAPI.h"
#include "pxr/usd/usdShade/shader.h"
#include "pxr/usd/usdShade/utils.h"
#include "pxr/usd/usdSkel/binding.h"
#include "pxr/usd/usdSkel/cache.h"
#include "pxr/usd/usdSkel/root.h"

#include <emscripten/val.h>
#include <algorithm>
#include <map>
#include <memory>
#include <set>

using emscripten::val;

namespace {

/// Not a constant, as USD's own may not be there yet when that is initialized.
Usd_PrimFlagsPredicate drawnPrims() { return UsdTraverseInstanceProxies(UsdPrimDefaultPredicate); }

struct Item {
    UsdPrim prim;
    const char* kind = "";
    bool moves = false;     // transform or visibility may change over time
    bool deforms = false;   // geometry may change over time
    std::shared_ptr<SkinBinding> skin;
    // Set when drawn through a point instancer.
    UsdPrim instancer, protoRoot;
    int protoIndex = -1;
};

std::vector<Item> gItems;
/// The items there are, by path and instancer, so that none is added twice.
std::set<std::pair<SdfPath, SdfPath>> gSeen;
/// Instancers that draw what is at or below a prim outside of them.
std::multimap<SdfPath, SdfPath> gProtoUsers;
UsdGeomXformCache gXforms;
UsdShadeMaterialBindingAPI::BindingsCache gBindings;
UsdShadeMaterialBindingAPI::CollectionQueryCache gCollections;
UsdSkelCache gSkels;
std::map<SdfPath, std::shared_ptr<SkinBinding>> gSkins;
/// Prims outside of a skinned mesh that its shape depends on.
std::map<SdfPath, std::vector<std::string>> gSkinSources;
std::vector<std::pair<std::string, std::string>> gUnsupported;  // path, type
/// The render contexts that materials have a surface for.
std::set<std::string> gContexts;
TfToken gPurpose = TfToken("preview"), gContext;

template <class T>
T get(const UsdAttribute& attr, UsdTimeCode time, T fallback = T()) {
    T v = fallback;
    if (attr) attr.Get(&v, time);
    return v;
}

template <class T> val copyArray(const std::vector<T>& v) {
    return val(emscripten::typed_memory_view(v.size(), v.data())).call<val>("slice");
}

void append(std::vector<float>& out, const GfMatrix4d& m) {
    const double* d = m.GetArray();
    for (int i = 0; i < 16; ++i) out.push_back((float)d[i]);
}

void write(Json& j, const GfMatrix4d& m) {
    j.beginArr();
    for (int i = 0; i < 16; ++i) j.val(m.GetArray()[i]);
    j.endArr();
}

void write(Json& j, const GfVec3f& c) {
    j.beginArr().val((double)c[0]).val((double)c[1]).val((double)c[2]).endArr();
}

GfMatrix4d itemMatrix(const Item& item, UsdTimeCode time) {
    if (item.skin) return skinnedMatrix(*item.skin, gXforms, time);
    const GfMatrix4d world = gXforms.GetLocalToWorldTransform(item.prim);
    if (item.protoRoot)
        return world * gXforms.GetLocalToWorldTransform(item.protoRoot).GetInverse();
    return world;
}

bool itemVisible(const Item& item, UsdTimeCode time) {
    const UsdPrim& p = item.instancer ? item.instancer : item.prim;
    UsdGeomImageable im(p);
    return !im || im.ComputeVisibility(time) != UsdGeomTokens->invisible;
}

/// More copies of one thing than this are too much for the page.
constexpr size_t kCopies = 300'000;

/// World matrices of every visible instance of the item's prototype. If there are
/// too many, `every` is set to more than one, and only one of that many is drawn.
std::vector<float> instanceMatrices(const Item& item, UsdTimeCode time, size_t* every) {
    UsdGeomPointInstancer inst(item.instancer);
    VtMatrix4dArray xforms;
    VtIntArray protos;
    inst.GetProtoIndicesAttr().Get(&protos, time);
    inst.ComputeInstanceTransformsAtTime(
        &xforms, time, time, UsdGeomPointInstancer::IncludeProtoXform,
        UsdGeomPointInstancer::IgnoreMask);
    const std::vector<bool> mask = inst.ComputeMaskAtTime(time);
    const GfMatrix4d world = gXforms.GetLocalToWorldTransform(item.instancer);
    std::vector<float> out;
    const size_t mine = std::count(protos.begin(), protos.end(), item.protoIndex);
    *every = mine / kCopies + 1;
    size_t n = 0;
    out.reserve(mine / *every * 16 + 16);
    for (size_t i = 0; i < std::min(xforms.size(), protos.size()); ++i) {
        if (protos[i] != item.protoIndex) continue;
        if (!mask.empty() && !mask[i]) continue;
        if (n++ % *every) continue;
        append(out, xforms[i] * world);
    }
    return out;
}

bool varies(const UsdAttribute& a) { return a && a.ValueMightBeTimeVarying(); }

bool gprimVaries(const UsdPrim& p) {
    static const TfTokenVector names = {
        UsdGeomTokens->points, UsdGeomTokens->normals, UsdGeomTokens->faceVertexCounts,
        UsdGeomTokens->faceVertexIndices, UsdGeomTokens->curveVertexCounts,
        UsdGeomTokens->widths, UsdGeomTokens->size, UsdGeomTokens->radius,
        UsdGeomTokens->height, UsdGeomTokens->width, UsdGeomTokens->length,
        TfToken("primvars:displayColor"), TfToken("primvars:normals"), TfToken("primvars:st")};
    for (const TfToken& n : names)
        if (varies(p.GetAttribute(n))) return true;
    return false;
}

void writeMaterials(Json& j, const UsdPrim& prim) {
    auto bound = [](const UsdPrim& p) {
        UsdPrim m = UsdShadeMaterialBindingAPI(p).ComputeBoundMaterial(&gBindings, &gCollections, gPurpose).GetPrim();
        // Copies made by scene graph instancing share their materials, too.
        if (m && m.IsInstanceProxy()) m = m.GetPrimInPrototype();
        return m ? m.GetPath().GetString() : std::string();
    };
    j.key("materials").beginArr();
    j.val(bound(prim));
    if (prim.IsA<UsdGeomMesh>())
        for (const auto& s : UsdShadeMaterialBindingAPI(prim).GetMaterialBindSubsets())
            j.val(bound(s.GetPrim()));
    j.endArr();
}

void writeLight(Json& j, const UsdPrim& prim, UsdTimeCode time) {
    UsdLuxLightAPI light(prim);
    GfVec3f color = get(light.GetColorAttr(), time, GfVec3f(1));
    if (get(light.GetEnableColorTemperatureAttr(), time, false))
        color = GfCompMult(color, UsdLuxBlackbodyTemperatureAsRgb(
                                      get(light.GetColorTemperatureAttr(), time, 6500.f)));
    const float power = get(light.GetIntensityAttr(), time, 1.f) *
                        std::exp2(get(light.GetExposureAttr(), time, 0.f)) *
                        get(light.GetDiffuseAttr(), time, 1.f);
    j.key("light").beginObj();
    j.kv("type", prim.GetTypeName()).key("color");
    write(j, color);
    j.kv("intensity", (double)power);
    j.kv("normalize", get(light.GetNormalizeAttr(), time, false));
    for (const char* n : {"radius", "width", "height", "length", "angle"}) {
        float v;
        if (prim.GetAttribute(TfToken(std::string("inputs:") + n)).Get(&v, time))
            j.kv(n, (double)v);
    }
    UsdLuxShapingAPI shaping(prim);
    if (shaping.GetShapingConeAngleAttr().HasAuthoredValue()) {
        j.kv("cone", (double)get(shaping.GetShapingConeAngleAttr(), time, 90.f));
        j.kv("softness", (double)get(shaping.GetShapingConeSoftnessAttr(), time, 0.f));
    }
    TfToken pole;
    if (prim.GetAttribute(TfToken("poleAxis")).Get(&pole)) j.kv("poleAxis", pole);
    const std::string file = assetPathOf(prim.GetAttribute(TfToken("inputs:texture:file")), time);
    if (!file.empty()) j.kv("texture", file);
    j.endObj();
}

void writeCamera(Json& j, const UsdPrim& prim, UsdTimeCode time) {
    const GfCamera cam = UsdGeomCamera(prim).GetCamera(time);
    j.key("camera").beginObj();
    j.kv("ortho", cam.GetProjection() == GfCamera::Orthographic);
    j.kv("fov", (double)cam.GetFieldOfView(GfCamera::FOVVertical));
    j.kv("aspect", (double)cam.GetAspectRatio());
    j.kv("near", (double)cam.GetClippingRange().GetMin());
    j.kv("far", (double)cam.GetClippingRange().GetMax());
    // Apertures are in tenths of a scene unit.
    j.kv("height", (double)cam.GetVerticalAperture() * GfCamera::APERTURE_UNIT);
    j.endObj();
}

void writeShape(Json& j, const UsdPrim& prim, UsdTimeCode time) {
    j.key("shape").beginObj().kv("type", prim.GetTypeName());
    for (const char* n : {"size", "radius", "height", "width", "length"}) {
        double v;
        if (prim.GetAttribute(TfToken(n)).Get(&v, time)) j.kv(n, v);
    }
    TfToken axis;
    if (prim.GetAttribute(UsdGeomTokens->axis).Get(&axis)) j.kv("axis", axis);
    j.endObj();
}

struct Parent {
    bool moves = false;
    UsdGeomImageable::PurposeInfo purpose;
    UsdPrim instancer, protoRoot;
    int protoIndex = -1;
};

const char* kindOf(const UsdPrim& p) {
    if (p.IsA<UsdGeomMesh>()) return "mesh";
    if (p.IsA<UsdGeomBasisCurves>()) return "curves";
    if (p.IsA<UsdGeomPoints>()) return "points";
    if (p.IsA<UsdGeomCube>() || p.IsA<UsdGeomSphere>() || p.IsA<UsdGeomCylinder>() ||
        p.IsA<UsdGeomCone>() || p.IsA<UsdGeomCapsule>() || p.IsA<UsdGeomPlane>())
        return "shape";
    if (p.IsA<UsdGeomCamera>()) return "camera";
    if (p.HasAPI<UsdLuxLightAPI>()) return "light";
    return nullptr;
}

void writeItem(Json& j, const UsdPrim& prim, const char* kind, const Parent& ctx,
               UsdTimeCode time) {
    if (!gSeen.emplace(prim.GetPath(), ctx.instancer ? ctx.instancer.GetPath() : SdfPath()).second)
        return;
    Item item;
    item.prim = prim;
    item.kind = kind;
    item.moves = ctx.moves;
    item.instancer = ctx.instancer;
    item.protoRoot = ctx.protoRoot;
    item.protoIndex = ctx.protoIndex;
    const auto skin = gSkins.find(prim.GetPath());
    if (skin != gSkins.end()) {
        item.skin = skin->second;
        item.moves = true;
    }
    item.deforms = gprimVaries(prim) || (item.skin && skinDeforms(*item.skin));

    j.beginObj();
    j.kv("id", gItems.size()).kv("path", prim.GetPath().GetString()).kv("kind", kind);
    j.kv("purpose", ctx.purpose.purpose);
    j.kv("visible", itemVisible(item, time));
    j.kv("moves", item.moves).kv("deforms", item.deforms);
    j.key("matrix");
    write(j, itemMatrix(item, time));
    if (item.instancer) j.kv("instancer", item.instancer.GetPath().GetString());

    const std::string k = kind;
    if (k == "light") {
        writeLight(j, prim, time);
    } else if (k == "camera") {
        writeCamera(j, prim, time);
    } else {
        // Copies made by scene graph instancing share one set of buffers.
        const bool shared = prim.IsInstanceProxy() && !item.skin;
        j.kv("geom", (shared ? prim.GetPrimInPrototype() : prim).GetPath().GetString());
        if (item.skin) {
            j.key("deps").beginArr();
            for (const auto& p : gSkinSources[prim.GetPath()]) j.val(p);
            j.endArr();
        }
        writeMaterials(j, prim);
        UsdGeomGprim g(prim);
        j.kv("doubleSided", get(g.GetDoubleSidedAttr(), time, false));
        VtVec3fArray c;
        const auto pv = UsdGeomPrimvarsAPI(prim).FindPrimvarWithInheritance(
            UsdGeomTokens->primvarsDisplayColor);
        if (pv && pv.ComputeFlattened(&c, time) && c.size() == 1) {
            j.key("color");
            write(j, c[0]);
        }
        VtFloatArray o;
        const auto po = UsdGeomPrimvarsAPI(prim).FindPrimvarWithInheritance(
            UsdGeomTokens->primvarsDisplayOpacity);
        if (po && po.ComputeFlattened(&o, time) && !o.empty() && o[0] < 1)
            j.kv("opacity", (double)o[0]);
        if (k == "shape") writeShape(j, prim, time);
    }
    j.endObj();
    gItems.push_back(item);
}

void visit(Json& j, const UsdPrim& prim, Parent ctx, UsdTimeCode time) {
    if (UsdGeomImageable im{prim}) {
        ctx.purpose = im.ComputePurposeInfo(ctx.purpose);
        ctx.moves |= gXforms.TransformMightBeTimeVarying(prim) ||
                     varies(im.GetVisibilityAttr());
    }
    if (prim.IsA<UsdShadeMaterial>())
        for (const UsdShadeOutput& o : UsdShadeMaterial(prim).GetSurfaceOutputs()) {
            const std::string name = o.GetBaseName();
            if (const size_t end = name.rfind(":surface"); end != std::string::npos) gContexts.insert(name.substr(0, end));
        }
    if (prim.IsA<UsdSkelRoot>()) {
        const UsdSkelRoot root(prim);
        std::vector<UsdSkelBinding> bindings;
        if (gSkels.Populate(root, drawnPrims()) &&
            gSkels.ComputeSkelBindings(root, &bindings, drawnPrims())) {
            for (const auto& b : bindings) {
                const UsdSkelSkeletonQuery skel = gSkels.GetSkelQuery(b.GetSkeleton());
                if (!skel) continue;
                std::vector<std::string> sources = {skel.GetPrim().GetPath().GetString()};
                if (const auto& anim = skel.GetAnimQuery())
                    sources.push_back(anim.GetPrim().GetPath().GetString());
                for (const auto& q : b.GetSkinningTargets()) {
                    if (!q) continue;
                    gSkins[q.GetPrim().GetPath()] = bindSkin(skel, q);
                    gSkinSources[q.GetPrim().GetPath()] = sources;
                }
            }
        }
    }
    if (prim.IsA<UsdGeomPointInstancer>()) {
        if (ctx.instancer) {
            gUnsupported.emplace_back(prim.GetPath().GetString(), "nested PointInstancer");
            return;
        }
        UsdGeomPointInstancer inst(prim);
        SdfPathVector targets;
        inst.GetPrototypesRel().GetForwardedTargets(&targets);
        for (size_t i = 0; i < targets.size(); ++i) {
            const UsdPrim root = gStage->GetPrimAtPath(targets[i]);
            if (!root) continue;
            Parent sub;
            sub.purpose = ctx.purpose;
            sub.moves = ctx.moves || varies(inst.GetPositionsAttr()) ||
                        varies(inst.GetOrientationsAttr()) || varies(inst.GetScalesAttr()) ||
                        varies(inst.GetInvisibleIdsAttr()) || varies(inst.GetProtoIndicesAttr());
            sub.instancer = prim;
            sub.protoRoot = root;
            sub.protoIndex = (int)i;
            if (!targets[i].HasPrefix(prim.GetPath())) gProtoUsers.emplace(targets[i], prim.GetPath());
            visit(j, root, sub, time);
        }
        return;
    }
    if (const char* kind = kindOf(prim)) {
        const bool drawable = std::string(kind) != "camera" && std::string(kind) != "light";
        if (drawable || !ctx.instancer) writeItem(j, prim, kind, ctx, time);
    } else if (prim.IsA<UsdGeomGprim>()) {
        gUnsupported.emplace_back(prim.GetPath().GetString(), prim.GetTypeName().GetString());
    }
    for (const UsdPrim& c : prim.GetFilteredChildren(drawnPrims())) visit(j, c, ctx, time);
}

}  // namespace

/// Forgets what was looked up on the stage before a change.
static void clearCaches() {
    gXforms.Clear();
    gBindings.clear();
    gCollections.clear();
}

void clearScene() {
    gItems.clear();
    gSeen.clear();
    gProtoUsers.clear();
    gSkins.clear();
    gSkinSources.clear();
    gUnsupported.clear();
    gContexts.clear();
    clearCaches();
    gSkels.Clear();
}

void setMaterialView(const std::string& purpose, const std::string& context) {
    gPurpose = TfToken(purpose);
    gContext = TfToken(context);
    gBindings.clear();
}
TfToken materialPurpose() { return gPurpose; }

static void writeFindings(Json& j) {
    j.key("unsupported").beginArr();
    for (const auto& [path, type] : gUnsupported)
        j.beginObj().kv("path", path).kv("type", type).endObj();
    j.endArr();
    j.key("contexts").beginArr();
    for (const std::string& c : gContexts) j.val(c);
    j.endArr();
}

std::string buildScene(double t) {
    const UsdTimeCode time = toTime(t);
    clearScene();
    gXforms.SetTime(time);
    Json j;
    j.beginObj().key("items").beginArr();
    for (const UsdPrim& p : gStage->GetPseudoRoot().GetFilteredChildren(drawnPrims()))
        visit(j, p, Parent(), time);
    j.endArr();
    writeFindings(j);
    j.endObj();
    return j.out;
}

/// Where to start again so that a prim that was loaded is seen in its context.
static UsdPrim outerOf(const UsdPrim& prim) {
    UsdPrim out = prim;
    for (UsdPrim p = prim; p; p = p.GetParent())
        if (p.IsA<UsdGeomPointInstancer>() || p.IsA<UsdSkelRoot>()) out = p;
    return out;
}

std::string extendScene(const std::vector<std::string>& prims) {
    const UsdTimeCode time = gXforms.GetTime();
    clearCaches();
    gXforms.SetTime(time);
    gUnsupported.clear();
    // Loading a prim replaces it.
    for (Item& item : gItems)
        for (UsdPrim* p : {&item.prim, &item.instancer, &item.protoRoot})
            if (!p->IsValid() && !p->GetPath().IsEmpty()) *p = gStage->GetPrimAtPath(p->GetPath());

    SdfPathSet roots;
    for (const std::string& path : prims) {
        const UsdPrim prim = gStage->GetPrimAtPath(SdfPath(path));
        if (!prim) continue;
        roots.insert(outerOf(prim).GetPath());
        for (const SdfPath& p : prim.GetPath().GetPrefixes())
            for (auto [it, end] = gProtoUsers.equal_range(p); it != end; ++it) roots.insert(it->second);
    }
    Json j;
    j.beginObj().key("items").beginArr();
    SdfPath last;
    for (const SdfPath& path : roots) {
        if (!last.IsEmpty() && path.HasPrefix(last)) continue;
        last = path;
        const UsdPrim prim = gStage->GetPrimAtPath(path);
        if (!prim || !drawnPrims()(prim)) continue;
        Parent ctx;
        bool drawn = true;
        for (UsdPrim p = prim.GetParent(); p && !p.IsPseudoRoot(); p = p.GetParent()) {
            drawn &= drawnPrims()(p);
            UsdGeomImageable im{p};
            ctx.moves |= gXforms.TransformMightBeTimeVarying(p) || (im && varies(im.GetVisibilityAttr()));
        }
        if (UsdGeomImageable im{prim.GetParent()}) ctx.purpose = im.ComputePurposeInfo();
        if (drawn) visit(j, prim, ctx, time);
    }
    j.endArr();
    writeFindings(j);
    j.endObj();
    return j.out;
}

val geometry(int id) {
    val out = val::object();
    if (id < 0 || id >= (int)gItems.size() || !gItems[id].prim) return out;
    const Item& item = gItems[id];
    const UsdTimeCode time = gXforms.GetTime();
    if (std::string(item.kind) == "shape") {
        Json j;
        j.beginObj();
        writeShape(j, item.prim, time);
        j.endObj();
        out.set("shape", j.out);
        return out;
    }
    MeshBuffers b;
    if (item.prim.IsA<UsdGeomMesh>()) b = meshBuffers(item.prim, item.skin.get(), time);
    else if (item.prim.IsA<UsdGeomBasisCurves>()) b = curveBuffers(item.prim, time);
    else if (item.prim.IsA<UsdGeomPoints>()) b = pointBuffers(item.prim, time);
    out.set("position", copyArray(b.position));
    if (!b.normal.empty()) out.set("normal", copyArray(b.normal));
    if (!b.color.empty()) out.set("color", copyArray(b.color));
    if (b.position.size() / 3 < 0xFFFF && !b.index.empty())
        out.set("index", copyArray(std::vector<uint16_t>(b.index.begin(), b.index.end())));
    else if (!b.index.empty()) out.set("index", copyArray(b.index));
    if (!b.groups.empty()) out.set("groups", copyArray(b.groups));
    if (b.pointSize > 0) out.set("pointSize", b.pointSize);
    val names = val::array(), uvs = val::array();
    for (const auto& [name, uv] : b.uvs) {
        names.call<void>("push", name);
        uvs.call<void>("push", copyArray(uv));
    }
    out.set("uvNames", names);
    out.set("uvs", uvs);
    return out;
}

static val copiesOf(int id, UsdTimeCode time) {
    size_t every = 1;
    val out = val::object();
    out.set("id", id);
    out.set("matrices", copyArray(instanceMatrices(gItems[id], time, &every)));
    out.set("every", (int)every);
    return out;
}

val instances(const std::vector<int>& items) {
    val out = val::array();
    for (int id : items)
        if (id >= 0 && id < (int)gItems.size() && gItems[id].instancer && gItems[id].prim)
            out.call<void>("push", copiesOf(id, gXforms.GetTime()));
    return out;
}

void forgetTransforms() { gXforms.Clear(); }

val evaluate(double t) {
    const UsdTimeCode time = toTime(t);
    gXforms.SetTime(time);
    std::vector<int> moved, deformed;
    std::vector<uint8_t> visible;
    std::vector<float> matrices;
    val instances = val::array();
    Json dynamic;  // lights and cameras, whose parameters may change too
    dynamic.beginArr();
    for (size_t i = 0; i < gItems.size(); ++i) {
        const Item& item = gItems[i];
        if (!item.prim) continue;
        if (item.instancer && item.moves) instances.call<void>("push", copiesOf((int)i, time));
        if (item.moves) {
            moved.push_back((int)i);
            visible.push_back(itemVisible(item, time));
            append(matrices, itemMatrix(item, time));
        }
        if (item.deforms) deformed.push_back((int)i);
        const std::string kind = item.kind;
        if (kind == "light" || kind == "camera") {
            dynamic.beginObj().kv("id", i);
            if (kind == "light") writeLight(dynamic, item.prim, time);
            else writeCamera(dynamic, item.prim, time);
            dynamic.endObj();
        }
    }
    dynamic.endArr();
    val out = val::object();
    out.set("moved", copyArray(moved));
    out.set("visible", copyArray(visible));
    out.set("matrices", copyArray(matrices));
    out.set("deformed", copyArray(deformed));
    out.set("instances", instances);
    out.set("dynamic", dynamic.out);
    return out;
}

// ---------------------------------------------------------------- materials

static void writeInputValue(Json& j, const UsdAttribute& a, UsdTimeCode time) {
    VtValue v;
    a.Get(&v, time);
    if (v.IsHolding<float>()) j.kv("value", (double)v.UncheckedGet<float>());
    else if (v.IsHolding<int>()) j.kv("value", v.UncheckedGet<int>());
    else if (v.IsHolding<GfVec3f>()) { j.key("value"); write(j, v.UncheckedGet<GfVec3f>()); }
}

/// The single attribute that feeds an input after following its connections.
static UsdAttribute producer(const UsdShadeInput& input) {
    if (!input) return {};
    const auto attrs = UsdShadeUtils::GetValueProducingAttributes(input);
    return attrs.empty() ? UsdAttribute() : attrs[0];
}

static TfToken shaderId(const UsdPrim& p) {
    TfToken id;
    if (UsdShadeShader s{p}) s.GetShaderId(&id);
    return id;
}

/// The name of the UV set that feeds `stInput`, and the 2D transform on the way.
static void writeUv(Json& j, const UsdShadeInput& stInput, UsdTimeCode time) {
    UsdAttribute src = producer(stInput);
    for (int hops = 0; src && hops < 4; ++hops) {
        UsdShadeShader s(src.GetPrim());
        const TfToken id = shaderId(src.GetPrim());
        if (id == "UsdTransform2d") {
            const GfVec2f scale = get(producer(s.GetInput(TfToken("scale"))), time, GfVec2f(1));
            const GfVec2f move = get(producer(s.GetInput(TfToken("translation"))), time, GfVec2f(0));
            j.key("transform").beginArr();
            j.val((double)scale[0]).val((double)scale[1]);
            j.val((double)get(producer(s.GetInput(TfToken("rotation"))), time, 0.f));
            j.val((double)move[0]).val((double)move[1]).endArr();
            src = producer(s.GetInput(TfToken("in")));
            continue;
        }
        if (UsdAttribute name = producer(s.GetInput(TfToken("varname")))) {
            VtValue v;
            name.Get(&v, time);
            j.kv("uv", v.IsHolding<TfToken>() ? v.UncheckedGet<TfToken>().GetString()
                                              : v.GetWithDefault<std::string>());
        }
        return;
    }
}

/// An input of another surface shader, and what it is for a UsdPreviewSurface.
struct Translated {
    const char *from, *to;
    bool isColor;
    double fallback;  // of a single number, or of all three
};
/// Shaders that are close enough to a UsdPreviewSurface to stand in for them. These are only
/// the inputs that matter most.
static const std::vector<Translated>* translationFor(const std::string& id) {
    static const std::vector<Translated> standard = {
        {"base_color", "diffuseColor", true, 0.8}, {"metalness", "metallic", false, 0}, {"specular_roughness", "roughness", false, 0.2},
        {"specular_IOR", "ior", false, 1.5}, {"coat", "clearcoat", false, 0}, {"coat_roughness", "clearcoatRoughness", false, 0.1},
        {"opacity", "opacity", false, 1}, {"normal", "normal", true, -1}};
    static const std::vector<Translated> open = {
        {"base_color", "diffuseColor", true, 0.8}, {"base_metalness", "metallic", false, 0}, {"specular_roughness", "roughness", false, 0.3},
        {"specular_ior", "ior", false, 1.5}, {"coat_weight", "clearcoat", false, 0}, {"coat_roughness", "clearcoatRoughness", false, 0},
        {"geometry_opacity", "opacity", false, 1}, {"geometry_normal", "normal", true, -1}};
    static const std::vector<Translated> gltf = {
        {"base_color", "diffuseColor", true, 1}, {"metallic", "metallic", false, 1}, {"roughness", "roughness", false, 1},
        {"ior", "ior", false, 1.5}, {"clearcoat", "clearcoat", false, 0}, {"clearcoat_roughness", "clearcoatRoughness", false, 0},
        {"emissive", "emissiveColor", true, 0}, {"alpha", "opacity", false, 1}, {"normal", "normal", true, -1}};
    if (id.find("standard_surface") != std::string::npos) return &standard;
    if (id.find("open_pbr") != std::string::npos) return &open;
    if (id.find("gltf_pbr") != std::string::npos) return &gltf;
    return nullptr;
}
static bool isPreviewSurface(const std::string& id) {
    return id == "UsdPreviewSurface" || id.rfind("ND_UsdPreviewSurface", 0) == 0;
}

/// The surface of a material to draw: that of the chosen context, else the one for all
/// renderers, else any that can be drawn.
static UsdShadeShader surfaceOf(const UsdShadeMaterial& mat) {
    if (!mat) return UsdShadeShader();
    const UsdShadeShader wanted = mat.ComputeSurfaceSource(TfTokenVector{gContext});
    if (wanted) return wanted;
    UsdShadeShader other;
    for (const UsdShadeOutput& o : mat.GetSurfaceOutputs()) {
        const std::string name = o.GetBaseName();
        const size_t end = name.rfind(":surface");
        if (end == std::string::npos) continue;
        const UsdShadeShader s = mat.ComputeSurfaceSource(TfTokenVector{TfToken(name.substr(0, end))});
        const std::string id = s ? shaderId(s.GetPrim()).GetString() : "";
        if (isPreviewSurface(id) || translationFor(id)) return s;
        if (!other) other = s;
    }
    return other;
}

/// The image that an output of a node in a material leads to, and which part of it.
struct Image {
    UsdShadeShader node = UsdShadeShader();
    UsdAttribute file;
    std::string channel;
};
static Image imageBehind(const UsdAttribute& src, int depth = 0) {
    Image out;
    if (!src || depth > 8 || !UsdShadeOutput::IsOutput(src)) return out;
    const UsdShadeShader node(src.GetPrim());
    const std::string id = shaderId(src.GetPrim()), name = UsdShadeOutput(src).GetBaseName();
    std::string channel;
    if (name.size() == 4 && name.rfind("out", 0) == 0) channel = name.substr(3);
    if (id.find("extract") != std::string::npos) {
        const int at = get(producer(node.GetInput(TfToken("index"))), UsdTimeCode::EarliestTime(), 0);
        channel = std::string(1, "rgba"[std::clamp(at, 0, 3)]);
    }
    for (const char* n : {"file", "filename"})
        if (const UsdAttribute file = producer(node.GetInput(TfToken(n)))) return Image{node, file, channel};
    for (const UsdShadeInput& input : node.GetInputs()) {
        const UsdAttribute next = producer(input);
        if (!next || next.GetPrim() == src.GetPrim()) continue;
        out = imageBehind(next, depth + 1);
        if (!out.file) continue;
        if (!channel.empty()) out.channel = channel;
        return out;
    }
    return out;
}

/// Writes an input of a shader in the words of another one.
static void writeTranslated(Json& j, const UsdShadeShader& surface, const Translated& t, UsdTimeCode time) {
    const UsdAttribute src = producer(surface.GetInput(TfToken(t.from)));
    if (const Image image = imageBehind(src); image.file) {
        j.key(t.to).beginObj().key("texture").beginObj();
        j.kv("file", assetPathOf(image.file, time));
        j.kv("output", t.isColor ? std::string("rgb") : image.channel.empty() ? std::string("r") : image.channel);
        j.kv("wrapS", "repeat").kv("wrapT", "repeat");
        const std::string space = TfStringToLower(image.file.GetColorSpace().GetString());
        if (space.find("srgb") != std::string::npos) j.kv("sourceColorSpace", "sRGB");
        else if (!space.empty() && space != "auto") j.kv("sourceColorSpace", "raw");
        const GfVec2f tiles = get(producer(image.node.GetInput(TfToken("uvtiling"))), time, GfVec2f(1));
        if (tiles != GfVec2f(1)) {
            j.key("transform").beginArr();
            for (double d : {(double)tiles[0], (double)tiles[1], 0., 0., 0.}) j.val(d);
            j.endArr();
        }
        // "texcoord" may lead to a node that names the UV set.
        if (const UsdAttribute uv = producer(image.node.GetInput(TfToken("texcoord")))) {
            VtValue name;
            if (const UsdAttribute a = producer(UsdShadeShader(uv.GetPrim()).GetInput(TfToken("geomprop")))) a.Get(&name, time);
            if (!name.IsEmpty()) j.kv("uv", TfStringify(name));
        }
        j.endObj().endObj();
        return;
    }
    if (t.fallback < 0) return;
    VtValue v;
    if (src && !UsdShadeOutput::IsOutput(src)) src.Get(&v, time);
    GfVec3f color((float)t.fallback);
    if (v.IsHolding<GfVec3f>()) color = v.UncheckedGet<GfVec3f>();
    else if (v.IsHolding<float>()) color = GfVec3f(v.UncheckedGet<float>());
    j.key(t.to).beginObj();
    if (t.isColor) { j.key("value"); write(j, color); }
    else j.kv("value", (double)(color[0] + color[1] + color[2]) / 3);
    j.endObj();
}

std::string materialInfo(const std::string& path, double t) {
    const UsdTimeCode time = toTime(t);
    UsdShadeMaterial mat(gStage->GetPrimAtPath(SdfPath(path)));
    // One that the user can find.
    SdfPath shown(path);
    for (UsdPrim p = mat.GetPrim(); p && p.IsInPrototype(); p = gStage->GetPrimAtPath(shown)) {
        UsdPrim top = p;
        while (!top.IsPrototype()) top = top.GetParent();
        const std::vector<UsdPrim> instances = top.GetInstances();
        if (instances.empty()) break;
        shown = shown.ReplacePrefix(top.GetPath(), instances[0].GetPath());
    }
    Json j;
    j.beginObj().kv("path", shown.GetString());
    const UsdShadeShader surface = surfaceOf(mat);
    const TfToken id = surface ? shaderId(surface.GetPrim()) : TfToken();
    j.kv("shader", id);
    const auto* translation = translationFor(id);
    j.kv("drawn", isPreviewSurface(id) || translation);
    j.key("inputs").beginObj();
    if (translation) {
        const float glass = std::max(get(producer(surface.GetInput(TfToken("transmission"))), time, 0.f),
                                     get(producer(surface.GetInput(TfToken("transmission_weight"))), time, 0.f));
        for (const Translated& input : *translation) {
            // Light passes through glass, which is as good as not being there.
            if (glass > 0 && std::string(input.to) == "opacity") j.key("opacity").beginObj().kv("value", 1 - 0.8 * glass).endObj();
            else writeTranslated(j, surface, input, time);
        }
        const float glow = std::max(get(producer(surface.GetInput(TfToken("emission"))), time, 0.f),
                                    std::min(get(producer(surface.GetInput(TfToken("emission_luminance"))), time, 0.f) / 1000, 1.f));
        if (glow > 0) {
            j.key("emissiveColor").beginObj().key("value");
            write(j, get(producer(surface.GetInput(TfToken("emission_color"))), time, GfVec3f(1)) * glow);
            j.endObj();
        }
    } else if (isPreviewSurface(id)) {
        for (const UsdShadeInput& input : surface.GetInputs()) {
            const UsdAttribute src = producer(input);
            if (!src) continue;
            j.key(input.GetBaseName().GetString()).beginObj();
            UsdShadeShader tex(src.GetPrim());
            const TfToken srcId = shaderId(src.GetPrim());
            if (srcId == "UsdUVTexture" && UsdShadeOutput::IsOutput(src)) {
                j.key("texture").beginObj();
                j.kv("file", assetPathOf(producer(tex.GetInput(TfToken("file"))), time));
                j.kv("output", UsdShadeOutput(src).GetBaseName());
                for (const char* n : {"wrapS", "wrapT", "sourceColorSpace"}) {
                    TfToken v;
                    if (UsdAttribute a = producer(tex.GetInput(TfToken(n))))
                        if (a.Get(&v, time)) j.kv(n, v);
                }
                for (const char* n : {"scale", "bias", "fallback"}) {
                    GfVec4f v;
                    if (UsdAttribute a = producer(tex.GetInput(TfToken(n))))
                        if (a.Get(&v, time)) {
                            j.key(n).beginArr();
                            for (int i = 0; i < 4; ++i) j.val((double)v[i]);
                            j.endArr();
                        }
                }
                writeUv(j, tex.GetInput(TfToken("st")), time);
                j.endObj();
            } else if (srcId.IsEmpty() || !UsdShadeOutput::IsOutput(src)) {
                writeInputValue(j, src, time);
            } else if (UsdAttribute name = producer(tex.GetInput(TfToken("varname")))) {
                VtValue v;
                name.Get(&v, time);
                j.kv("primvar", v.IsHolding<TfToken>() ? v.UncheckedGet<TfToken>().GetString()
                                                       : v.GetWithDefault<std::string>());
            }
            j.endObj();
        }
    }
    j.endObj().endObj();
    return j.out;
}
