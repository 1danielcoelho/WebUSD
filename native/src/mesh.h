// Vertex buffers for meshes, curves and points, and CPU skinning through UsdSkel.
#pragma once

#include "core.h"

#include "pxr/usd/usdGeom/xformCache.h"
#include "pxr/usd/usdSkel/skeletonQuery.h"
#include "pxr/usd/usdSkel/skinningQuery.h"

#include <memory>

struct MeshBuffers {
    std::vector<float> position, normal, color;
    std::vector<std::pair<std::string, std::vector<float>>> uvs;
    std::vector<uint32_t> index;
    /// Triples of first index, index count and slot in the item's materials.
    std::vector<uint32_t> groups;
    float pointSize = 0;
};

/// A mesh bound to a skeleton.
struct SkinBinding;
std::shared_ptr<SkinBinding> bindSkin(const UsdSkelSkeletonQuery&, const UsdSkelSkinningQuery&);
/// Whether skinning moves single points, rather than the mesh as a whole.
bool skinDeforms(const SkinBinding&);
/// Places the skinned mesh in the world. Skinned points are in skeleton space.
GfMatrix4d skinnedMatrix(const SkinBinding&, UsdGeomXformCache&, UsdTimeCode);

MeshBuffers meshBuffers(const UsdPrim& mesh, const SkinBinding* skin, UsdTimeCode);
MeshBuffers curveBuffers(const UsdPrim& curves, UsdTimeCode);
MeshBuffers pointBuffers(const UsdPrim& points, UsdTimeCode);
