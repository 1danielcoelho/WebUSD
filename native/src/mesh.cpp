#include "mesh.h"

#include "pxr/base/gf/matrix3f.h"
#include "pxr/base/gf/vec2f.h"
#include "pxr/usd/usdGeom/basisCurves.h"
#include "pxr/usd/usdGeom/mesh.h"
#include "pxr/usd/usdGeom/points.h"
#include "pxr/usd/usdGeom/primvarsAPI.h"
#include "pxr/usd/usdGeom/subset.h"
#include "pxr/usd/usdShade/materialBindingAPI.h"
#include "pxr/usd/usdSkel/animQuery.h"
#include "pxr/usd/usdSkel/bindingAPI.h"
#include "pxr/usd/usdSkel/blendShapeQuery.h"

#include <algorithm>
#include <numeric>

// ---------------------------------------------------------------- skinning

struct SkinBinding {
    UsdSkelSkeletonQuery skel;
    UsdSkelSkinningQuery query;
    // Blend shapes, read once.
    std::unique_ptr<UsdSkelBlendShapeQuery> blend;
    std::vector<VtIntArray> blendPoints;
    std::vector<VtVec3fArray> blendOffsets;
};

std::shared_ptr<SkinBinding> bindSkin(const UsdSkelSkeletonQuery& skel,
                                      const UsdSkelSkinningQuery& query) {
    auto s = std::make_shared<SkinBinding>();
    s->skel = skel;
    s->query = query;
    if (query.HasBlendShapes() && skel.GetAnimQuery()) {
        s->blend = std::make_unique<UsdSkelBlendShapeQuery>(UsdSkelBindingAPI(query.GetPrim()));
        s->blendPoints = s->blend->ComputeBlendShapePointIndices();
        s->blendOffsets = s->blend->ComputeSubShapePointOffsets();
    }
    return s;
}

static bool perPointJoints(const SkinBinding& s) {
    return s.query.HasJointInfluences() && !s.query.IsRigidlyDeformed();
}

bool skinDeforms(const SkinBinding& s) { return s.blend || perPointJoints(s); }

/// Skinning transforms in the joint order of the mesh.
static bool jointTransforms(const SkinBinding& s, VtMatrix4dArray* out, UsdTimeCode time) {
    if (!s.skel.ComputeSkinningTransforms(out, time)) return false;
    if (const auto& mapper = s.query.GetJointMapper()) {
        VtMatrix4dArray mapped;
        if (!mapper->RemapTransforms(*out, &mapped)) return false;
        *out = mapped;
    }
    return true;
}

GfMatrix4d skinnedMatrix(const SkinBinding& s, UsdGeomXformCache& xforms, UsdTimeCode time) {
    if (!s.query.HasJointInfluences()) return xforms.GetLocalToWorldTransform(s.query.GetPrim());
    const GfMatrix4d skelWorld = xforms.GetLocalToWorldTransform(s.skel.GetPrim());
    if (perPointJoints(s)) return skelWorld;
    // The whole mesh follows one set of joints. The transform already
    // includes the bind transform of the mesh.
    VtMatrix4dArray joints;
    GfMatrix4d m(1);
    UsdSkelSkinningQuery query = s.query;
    if (s.skel.ComputeSkinningTransforms(&joints, time))
        query.ComputeSkinnedTransform(joints, &m, time);
    return m * skelWorld;
}

static void applyBlendShapes(const SkinBinding& s, VtVec3fArray* points, UsdTimeCode time) {
    VtFloatArray weights;
    if (!s.skel.GetAnimQuery().ComputeBlendShapeWeights(&weights, time)) return;
    if (const auto& mapper = s.query.GetBlendShapeMapper()) {
        VtFloatArray mapped;
        if (!mapper->Remap(weights, &mapped)) return;
        weights = mapped;
    }
    VtFloatArray subWeights;
    VtUIntArray shapes, subShapes;
    if (s.blend->ComputeSubShapeWeights(weights, &subWeights, &shapes, &subShapes))
        s.blend->ComputeDeformedPoints(subWeights, shapes, subShapes, s.blendPoints,
                                       s.blendOffsets, TfMakeSpan(*points));
}

/// Deforms the points and returns, per point, the matrix that turns normals
/// along with them. Empty when the normals do not turn.
static std::vector<GfMatrix3f> skinPoints(const SkinBinding& s, VtVec3fArray* points,
                                          UsdTimeCode time) {
    std::vector<GfMatrix3f> turn;
    if (s.blend) applyBlendShapes(s, points, time);
    if (!perPointJoints(s)) return turn;

    VtMatrix4dArray skelJoints, joints;
    VtIntArray idx;
    VtFloatArray w;
    if (jointTransforms(s, &joints, time) &&
        s.query.ComputeVaryingJointInfluences(points->size(), &idx, &w, time)) {
        const size_t per = s.query.GetNumInfluencesPerComponent();
        std::vector<GfMatrix3f> jointTurn;
        for (const auto& m : joints)
            jointTurn.push_back(GfMatrix3f(m.ExtractRotationMatrix().GetInverse().GetTranspose()));
        const GfMatrix3f bind(s.query.GetGeomBindTransform(time)
                                  .ExtractRotationMatrix().GetInverse().GetTranspose());
        turn.assign(points->size(), GfMatrix3f(0));
        for (size_t p = 0; p < points->size(); ++p) {
            for (size_t k = 0; k < per; ++k) {
                const int joint = idx[p * per + k];
                if (joint >= 0 && joint < (int)jointTurn.size())
                    turn[p] += jointTurn[joint] * (double)w[p * per + k];
            }
            turn[p] = bind * turn[p];
        }
    }
    // Handles the skinning method and the joint order by itself.
    if (s.skel.ComputeSkinningTransforms(&skelJoints, time))
        s.query.ComputeSkinnedPoints(skelJoints, points, time);
    return turn;
}

// ---------------------------------------------------------------- primvars

namespace {
enum class Rate { Constant, Face, Point, Corner };

/// A primvar with its indices applied, ready to be looked up per vertex.
template <class T> struct Primvar {
    VtArray<T> data;
    Rate rate = Rate::Constant;

    bool load(const UsdGeomPrimvar& pv, UsdTimeCode time) {
        return pv && pv.ComputeFlattened(&data, time) && set(pv.GetInterpolation());
    }
    bool set(const TfToken& interp) {
        rate = interp == UsdGeomTokens->faceVarying ? Rate::Corner
             : interp == UsdGeomTokens->uniform     ? Rate::Face
             : interp == UsdGeomTokens->constant    ? Rate::Constant
                                                    : Rate::Point;
        return !data.empty();
    }
    bool perCorner() const { return rate == Rate::Corner || rate == Rate::Face; }
    T at(size_t point, size_t corner, size_t face) const {
        const size_t i = rate == Rate::Corner ? corner
                       : rate == Rate::Face   ? face
                       : rate == Rate::Point  ? point : 0;
        return i < data.size() ? data.cdata()[i] : T(0);
    }
};

/// Splits one polygon into triangles, given its corners' positions.
/// Appends three local corner numbers per triangle.
void triangulate(const std::vector<GfVec3f>& p, std::vector<int>& out) {
    const int n = (int)p.size();
    if (n < 3) return;
    if (n == 3) { out.insert(out.end(), {0, 1, 2}); return; }
    GfVec3f normal(0);  // Newell's method
    for (int i = 0; i < n; ++i) normal += GfCross(p[i] - p[0], p[(i + 1) % n] - p[0]);
    auto turn = [&](int a, int b, int c) {
        return GfDot(GfCross(p[b] - p[a], p[c] - p[b]), normal);
    };
    std::vector<int> ring(n);
    std::iota(ring.begin(), ring.end(), 0);
    bool convex = true;
    for (int i = 0; i < n && convex; ++i) convex = turn(i, (i + 1) % n, (i + 2) % n) >= 0;
    if (convex) {
        for (int i = 1; i + 1 < n; ++i) out.insert(out.end(), {0, i, i + 1});
        return;
    }
    // Ear clipping.
    while (ring.size() > 3) {
        const int m = (int)ring.size();
        int ear = -1;
        for (int i = 0; i < m && ear < 0; ++i) {
            const int a = ring[(i + m - 1) % m], b = ring[i], c = ring[(i + 1) % m];
            if (turn(a, b, c) <= 0) continue;
            bool empty = true;
            for (int q : ring) {
                if (q == a || q == b || q == c) continue;
                if (turn(a, b, q) >= 0 && turn(b, c, q) >= 0 && turn(c, a, q) >= 0) {
                    empty = false;
                    break;
                }
            }
            if (empty) ear = i;
        }
        if (ear < 0) ear = 0;  // degenerate polygon: cut anything
        out.insert(out.end(), {ring[(ear + m - 1) % m], ring[ear], ring[(ear + 1) % m]});
        ring.erase(ring.begin() + ear);
    }
    out.insert(out.end(), {ring[0], ring[1], ring[2]});
}

void push(std::vector<float>& out, const GfVec3f& v) { out.insert(out.end(), v.data(), v.data() + 3); }
}  // namespace

// ---------------------------------------------------------------- meshes

MeshBuffers meshBuffers(const UsdPrim& prim, const SkinBinding* skin, UsdTimeCode time) {
    MeshBuffers out;
    const UsdGeomMesh mesh(prim);
    const UsdGeomPrimvarsAPI primvars(prim);
    VtVec3fArray points;
    VtIntArray counts, indices, holes;
    mesh.GetPointsAttr().Get(&points, time);
    mesh.GetFaceVertexCountsAttr().Get(&counts, time);
    mesh.GetFaceVertexIndicesAttr().Get(&indices, time);
    mesh.GetHoleIndicesAttr().Get(&holes, time);
    TfToken orientation, scheme;
    mesh.GetOrientationAttr().Get(&orientation);
    mesh.GetSubdivisionSchemeAttr().Get(&scheme);
    const bool flip = orientation == UsdGeomTokens->leftHanded;
    const bool subdiv = scheme != UsdGeomTokens->none;

    std::vector<GfMatrix3f> turn;
    if (skin) turn = skinPoints(*skin, &points, time);

    // Subdivision surfaces ignore authored normals. The primvar beats the attribute.
    Primvar<GfVec3f> normals;
    bool authored = false;
    if (!subdiv) {
        authored = normals.load(primvars.FindPrimvarWithInheritance(TfToken("primvars:normals")), time);
        if (!authored && mesh.GetNormalsAttr().Get(&normals.data, time))
            authored = normals.set(mesh.GetNormalsInterpolation());
    }
    const bool faceted = !subdiv && !authored;

    Primvar<GfVec3f> color;
    const bool hasColor = color.load(primvars.FindPrimvarWithInheritance(
                              UsdGeomTokens->primvarsDisplayColor), time) && color.data.size() > 1;

    std::vector<std::pair<std::string, Primvar<GfVec2f>>> uvs;
    for (const UsdGeomPrimvar& pv : primvars.FindPrimvarsWithInheritance()) {
        const SdfValueTypeName type = pv.GetTypeName();
        if (type != SdfValueTypeNames->TexCoord2fArray && type != SdfValueTypeNames->Float2Array)
            continue;
        Primvar<GfVec2f> uv;
        if (uv.load(pv, time)) uvs.emplace_back(pv.GetPrimvarName().GetString(), uv);
    }
    // three.js materials can address four UV sets. "st" is the usual one.
    std::stable_sort(uvs.begin(), uvs.end(),
                     [](const auto& a, const auto& b) { return a.first == "st" && b.first != "st"; });
    if (uvs.size() > 4) uvs.resize(4);

    bool split = faceted || (authored && normals.perCorner()) || (hasColor && color.perCorner());
    for (const auto& [name, uv] : uvs) split |= uv.perCorner();

    // Material of each face, as a slot in the item's material list.
    std::vector<uint32_t> slot(counts.size(), 0);
    uint32_t slots = 1;
    for (const auto& s : UsdShadeMaterialBindingAPI(prim).GetMaterialBindSubsets()) {
        VtIntArray faces;
        s.GetIndicesAttr().Get(&faces, time);
        for (int f : faces) if (f >= 0 && f < (int)slot.size()) slot[f] = slots;
        ++slots;
    }
    std::vector<bool> hole(counts.size(), false);
    for (int h : holes) if (h >= 0 && h < (int)hole.size()) hole[h] = true;

    // A vertex is a point, or several where anything differs between its faces.
    struct Vertex { uint32_t point, corner, face; };
    std::vector<Vertex> vertices;
    if (!split) {
        vertices.resize(points.size());
        for (uint32_t i = 0; i < points.size(); ++i) vertices[i] = {i, i, 0};
    } else {
        vertices.reserve(points.size());
    }
    constexpr uint32_t kNone = ~0u;
    // The vertices of each point, as linked lists.
    std::vector<uint32_t> firstOf(split ? points.size() : 0, kNone), nextOf;
    auto same = [&](const Vertex& a, const Vertex& b) {
        if (faceted && a.face != b.face) return false;
        if (authored && normals.at(a.point, a.corner, a.face) != normals.at(b.point, b.corner, b.face)) return false;
        if (hasColor && color.at(a.point, a.corner, a.face) != color.at(b.point, b.corner, b.face)) return false;
        for (const auto& [name, uv] : uvs)
            if (uv.at(a.point, a.corner, a.face) != uv.at(b.point, b.corner, b.face)) return false;
        return true;
    };
    auto vertexOf = [&](const Vertex& v) {
        if (!split) return v.point;
        // Not looking forever where a lot of faces meet.
        int tries = 64;
        for (uint32_t at = firstOf[v.point]; at != kNone && tries--; at = nextOf[at])
            if (same(vertices[at], v)) return at;
        nextOf.push_back(firstOf[v.point]);
        vertices.push_back(v);
        return firstOf[v.point] = (uint32_t)vertices.size() - 1;
    };

    std::vector<std::vector<uint32_t>> bySlot(slots);
    std::vector<GfVec3f> smooth(authored || faceted ? 0 : points.size(), GfVec3f(0));
    std::vector<GfVec3f> faceNormal(faceted ? counts.size() : 0, GfVec3f(0));
    std::vector<GfVec3f> poly;
    std::vector<int> tris;
    size_t corner = 0;
    for (size_t f = 0; f < counts.size(); ++f) {
        const size_t n = (size_t)std::max(counts[f], 0), first = corner;
        corner += n;
        if (corner > indices.size()) break;
        poly.clear();
        bool valid = true;
        for (size_t c = first; c < corner; ++c) {
            const int p = indices[c];
            if (p < 0 || p >= (int)points.size()) { valid = false; break; }
            poly.push_back(points[p]);
        }
        if (!valid || hole[f]) continue;
        tris.clear();
        triangulate(poly, tris);
        for (size_t t = 0; t + 2 < tris.size(); t += 3) {
            int a = tris[t], b = tris[t + 1], c = tris[t + 2];
            if (flip) std::swap(b, c);
            const GfVec3f area = GfCross(poly[b] - poly[a], poly[c] - poly[a]);
            for (int k : {a, b, c}) {
                const uint32_t point = (uint32_t)indices[first + k];
                bySlot[slot[f]].push_back(vertexOf({point, (uint32_t)(first + k), (uint32_t)f}));
                if (!smooth.empty()) smooth[point] += area;
            }
            if (faceted) faceNormal[f] += area;
        }
    }

    for (uint32_t s = 0; s < slots; ++s) {
        if (bySlot[s].empty()) continue;
        out.groups.insert(out.groups.end(),
                          {(uint32_t)out.index.size(), (uint32_t)bySlot[s].size(), s});
        out.index.insert(out.index.end(), bySlot[s].begin(), bySlot[s].end());
        bySlot[s] = {};
    }

    out.position.reserve(vertices.size() * 3);
    out.normal.reserve(vertices.size() * 3);
    if (hasColor) out.color.reserve(vertices.size() * 3);
    for (const auto& [name, uv] : uvs) out.uvs.push_back({name, {}});
    for (auto& [name, uv] : out.uvs) uv.reserve(vertices.size() * 2);
    for (const Vertex& v : vertices) {
        push(out.position, v.point < points.size() ? points[v.point] : GfVec3f(0));
        GfVec3f n;
        if (faceted) n = faceNormal[v.face];
        else if (authored) {
            n = normals.at(v.point, v.corner, v.face);
            if (v.point < turn.size()) n = n * turn[v.point];
        } else n = smooth[v.point];
        push(out.normal, n.GetNormalized());
        if (hasColor) push(out.color, color.at(v.point, v.corner, v.face));
        for (size_t u = 0; u < uvs.size(); ++u) {
            const GfVec2f uv = uvs[u].second.at(v.point, v.corner, v.face);
            out.uvs[u].second.insert(out.uvs[u].second.end(), {uv[0], uv[1]});
        }
    }
    return out;
}

// ---------------------------------------------------------------- curves and points

/// One point on a cubic segment. The weights depend on the basis.
static GfVec3f cubic(const TfToken& basis, const GfVec3f* p, float t) {
    const float t2 = t * t, t3 = t2 * t, u = 1 - t;
    if (basis == UsdGeomTokens->bspline)
        return (p[0] * (u * u * u) + p[1] * (3 * t3 - 6 * t2 + 4) +
                p[2] * (-3 * t3 + 3 * t2 + 3 * t + 1) + p[3] * t3) / 6.f;
    if (basis == UsdGeomTokens->catmullRom)
        return (p[0] * (-t3 + 2 * t2 - t) + p[1] * (3 * t3 - 5 * t2 + 2) +
                p[2] * (-3 * t3 + 4 * t2 + t) + p[3] * (t3 - t2)) * 0.5f;
    return p[0] * (u * u * u) + p[1] * (3 * t * u * u) + p[2] * (3 * t2 * u) + p[3] * t3;
}

/// Curves are drawn as plain lines: pairs of indices into the positions.
MeshBuffers curveBuffers(const UsdPrim& prim, UsdTimeCode time) {
    MeshBuffers out;
    const UsdGeomBasisCurves curves(prim);
    VtVec3fArray points;
    VtIntArray counts;
    TfToken type, basis, wrap;
    curves.GetPointsAttr().Get(&points, time);
    curves.GetCurveVertexCountsAttr().Get(&counts, time);
    curves.GetTypeAttr().Get(&type);
    curves.GetBasisAttr().Get(&basis);
    curves.GetWrapAttr().Get(&wrap);
    const bool periodic = wrap == UsdGeomTokens->periodic;
    const int steps = 8;

    size_t first = 0;
    std::vector<GfVec3f> line, cv;
    for (int count : counts) {
        if (count < 0 || first + count > points.size()) break;
        const GfVec3f* p = points.cdata() + first;
        first += count;
        line.clear();
        if (type == UsdGeomTokens->linear || count < 4) {
            line.assign(p, p + count);
            if (periodic && count > 2) line.push_back(p[0]);
        } else {
            cv.assign(p, p + count);
            const bool bezier = basis == UsdGeomTokens->bezier;
            if (periodic) {
                for (int i = 0; i < (bezier ? 1 : 3); ++i) cv.push_back(p[i]);
            } else if (wrap == UsdGeomTokens->pinned && !bezier) {
                // Phantom points make the curve reach its first and last point.
                cv.insert(cv.begin(), p[0] * 2 - p[1]);
                cv.push_back(p[count - 1] * 2 - p[count - 2]);
            }
            const size_t stride = bezier ? 3 : 1;
            for (size_t i = 0; i + 3 < cv.size(); i += stride)
                for (int s = i ? 1 : 0; s <= steps; ++s)
                    line.push_back(cubic(basis, &cv[i], (float)s / steps));
        }
        const uint32_t base = (uint32_t)(out.position.size() / 3);
        for (const auto& q : line) push(out.position, q);
        for (uint32_t i = 0; i + 1 < line.size(); ++i)
            out.index.insert(out.index.end(), {base + i, base + i + 1});
    }
    return out;
}

MeshBuffers pointBuffers(const UsdPrim& prim, UsdTimeCode time) {
    MeshBuffers out;
    const UsdGeomPoints pts(prim);
    VtVec3fArray points;
    VtFloatArray widths;
    pts.GetPointsAttr().Get(&points, time);
    pts.GetWidthsAttr().Get(&widths, time);
    for (const auto& p : points) push(out.position, p);
    // The viewport draws one size per item, so use the average.
    if (!widths.empty())
        out.pointSize = std::accumulate(widths.begin(), widths.end(), 0.f) / widths.size();
    Primvar<GfVec3f> color;
    if (color.load(UsdGeomPrimvarsAPI(prim).FindPrimvarWithInheritance(
                       UsdGeomTokens->primvarsDisplayColor), time) &&
        color.data.size() == points.size())
        for (const auto& c : color.data) push(out.color, c);
    return out;
}
