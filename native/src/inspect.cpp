// Read-only queries about the stage, its layers, prims and properties.
// Every function returns a JSON string.
#include "inspect.h"
#include "edit.h"
#include "meta.h"

#include "pxr/base/tf/pathUtils.h"
#include "pxr/base/tf/stringUtils.h"
#include "pxr/base/vt/array.h"
#include "pxr/base/vt/dictionary.h"
#include "pxr/base/vt/typeHeaders.h"
#include "pxr/base/vt/visitValue.h"
#include "pxr/usd/ar/resolver.h"
#include "pxr/usd/kind/registry.h"
#include "pxr/usd/pcp/layerStack.h"
#include "pxr/usd/pcp/primIndex.h"
#include "pxr/usd/sdf/attributeSpec.h"
#include "pxr/usd/sdf/fileFormat.h"
#include "pxr/usd/sdf/layer.h"
#include "pxr/usd/sdf/layerTree.h"
#include "pxr/usd/sdf/layerUtils.h"
#include "pxr/usd/sdf/primSpec.h"
#include "pxr/usd/sdf/relationshipSpec.h"
#include "pxr/usd/sdf/schema.h"
#include "pxr/usd/sdf/variantSetSpec.h"
#include "pxr/usd/sdf/variantSpec.h"
#include "pxr/usd/usd/attribute.h"
#include "pxr/usd/usd/modelAPI.h"
#include "pxr/usd/usd/primCompositionQuery.h"
#include "pxr/usd/usd/primRange.h"
#include "pxr/usd/usd/relationship.h"
#include "pxr/usd/usd/primDefinition.h"
#include "pxr/usd/usd/resolveInfo.h"
#include "pxr/usd/usd/schemaRegistry.h"
#include "pxr/usd/usd/variantSets.h"
#include "pxr/usd/usdGeom/gprim.h"
#include "pxr/usd/usdGeom/imageable.h"
#include "pxr/usd/usdGeom/metrics.h"
#include "pxr/usd/usdGeom/subset.h"
#include "pxr/usd/usdShade/material.h"
#include "pxr/usd/usdShade/materialBindingAPI.h"
#include "pxr/usd/usdShade/tokens.h"

#include <algorithm>
#include <functional>
#include <map>
#include <set>
#include <unordered_set>

void Json::quote(const std::string& s) {
    out += '"';
    for (unsigned char c : s) {
        switch (c) {
            case '"': out += "\\\""; break;
            case '\\': out += "\\\\"; break;
            case '\n': out += "\\n"; break;
            case '\r': out += "\\r"; break;
            case '\t': out += "\\t"; break;
            default:
                if (c < 0x20) {
                    char buf[8];
                    snprintf(buf, sizeof buf, "\\u%04x", c);
                    out += buf;
                } else {
                    out += (char)c;
                }
        }
    }
    out += '"';
}

// ---------------------------------------------------------------- values

namespace {
struct PreviewVisitor {
    size_t maxItems;

    template <class T> std::string operator()(const VtArray<T>& a) const {
        std::string s = "[";
        const size_t n = std::min(a.size(), maxItems);
        for (size_t i = 0; i < n; ++i) {
            if (i) s += ", ";
            s += TfStringify(a.cdata()[i]);
        }
        if (a.size() > n) s += ", …";
        return s + "]";
    }
    std::string operator()(const VtValue& v) const {
        if (v.IsHolding<SdfTimeSampleMap>()) {
            const auto& m = v.UncheckedGet<SdfTimeSampleMap>();
            std::string s = "{";
            size_t i = 0;
            for (const auto& [t, x] : m) {
                if (i++ == maxItems) { s += ", …"; break; }
                if (i > 1) s += ", ";
                s += TfStringify(t) + ": " + preview(x, 4);
            }
            return s + "}";
        }
        if (v.IsHolding<SdfAssetPath>())
            return "@" + v.UncheckedGet<SdfAssetPath>().GetAssetPath() + "@";
        if (v.IsHolding<SdfValueBlock>()) return "None (blocked)";
        if (v.IsHolding<bool>()) return v.UncheckedGet<bool>() ? "true" : "false";
        if (v.IsHolding<SdfVariability>())
            return v.UncheckedGet<SdfVariability>() == SdfVariabilityUniform ? "uniform" : "varying";
        if (v.IsHolding<std::vector<std::string>>())
            return "[" + TfStringJoin(v.UncheckedGet<std::vector<std::string>>(), ", ") + "]";
        if (v.IsHolding<SdfLayerOffsetVector>()) {
            std::vector<std::string> all;
            for (const auto& o : v.UncheckedGet<SdfLayerOffsetVector>())
                all.push_back(TfStringify(o.GetOffset()) + " × " + TfStringify(o.GetScale()));
            return "[" + TfStringJoin(all, ", ") + "]";
        }
        const std::string text = TfStringify(v);
        // Types without a text form print as their address.
        return text.rfind("<'", 0) == 0 ? "(" + v.GetTypeName() + ")" : text;
    }
    template <class T> std::string operator()(const T& x) const {
        return (*this)(VtValue(x));
    }
};
}

std::string preview(const VtValue& value, size_t maxItems) {
    if (value.IsEmpty()) return "";
    return VtVisitValue(value, PreviewVisitor{maxItems});
}

/// Writes a value: dictionaries become objects, everything else a preview.
static void writeValue(Json& j, const VtValue& v) {
    if (v.IsHolding<SdfVariantSelectionMap>()) {
        j.beginObj();
        for (const auto& [set, name] : v.UncheckedGet<SdfVariantSelectionMap>()) j.kv(set, name);
        j.endObj();
    } else if (v.IsHolding<SdfRelocates>()) {
        j.beginObj();
        for (const auto& [from, to] : v.UncheckedGet<SdfRelocates>())
            j.kv(from.GetString(), to.GetString());
        j.endObj();
    } else if (v.IsHolding<VtDictionary>()) {
        j.beginObj();
        for (const auto& [k, x] : v.UncheckedGet<VtDictionary>()) {
            j.key(k);
            writeValue(j, x);
        }
        j.endObj();
    } else {
        j.val(preview(v));
    }
}

static std::string subLayerId(const SdfLayerHandle& parent, const std::string& path);

static void writeListItem(Json& j, const std::string& s, const SdfLayerHandle&) { j.kv("text", s); }
static void writeListItem(Json& j, const TfToken& t, const SdfLayerHandle&) { j.kv("text", t); }
static void writeListItem(Json& j, const SdfPath& p, const SdfLayerHandle&) {
    j.kv("path", p.GetString());
}
/// References and payloads.
template <class Arc> static void writeListItem(Json& j, const Arc& a, const SdfLayerHandle& in) {
    if (!a.GetAssetPath().empty()) {
        j.kv("asset", a.GetAssetPath());
        const std::string id = in ? subLayerId(in, a.GetAssetPath()) : std::string();
        if (!id.empty() && SdfLayer::Find(id)) j.kv("layer", id);
    }
    if (!a.GetPrimPath().IsEmpty()) j.kv("path", a.GetPrimPath().GetString());
    const SdfLayerOffset& o = a.GetLayerOffset();
    if (o.GetOffset() != 0) j.kv("offset", o.GetOffset());
    if (o.GetScale() != 1) j.kv("scale", o.GetScale());
}

/// Writes the parts of a list edit, such as "prepend", each with its items.
/// Returns false if the value is something else.
/// @param in the layer that has the value, to find the layers it refers to.
template <class List>
static bool writeListAs(Json& j, const VtValue& v, const SdfLayerHandle& in) {
    if (!v.IsHolding<List>()) return false;
    const List& list = v.UncheckedGet<List>();
    j.key("list").beginArr();
    auto part = [&](const char* op, const auto& items, bool always = false) {
        if (items.empty() && !always) return;
        j.beginObj().kv("op", op).key("items").beginArr();
        for (const auto& i : items) {
            j.beginObj();
            writeListItem(j, i, in);
            j.endObj();
        }
        j.endArr().endObj();
    };
    if (list.IsExplicit()) {
        part("explicit", list.GetExplicitItems(), true);
    } else {
        part("delete", list.GetDeletedItems());
        part("add", list.GetAddedItems());
        part("prepend", list.GetPrependedItems());
        part("append", list.GetAppendedItems());
        part("reorder", list.GetOrderedItems());
    }
    j.endArr();
    return true;
}
static bool writeList(Json& j, const VtValue& v, const SdfLayerHandle& in) {
    return writeListAs<SdfReferenceListOp>(j, v, in) || writeListAs<SdfPayloadListOp>(j, v, in) ||
           writeListAs<SdfPathListOp>(j, v, in) || writeListAs<SdfTokenListOp>(j, v, in) ||
           writeListAs<SdfStringListOp>(j, v, in);
}

/// Writes the references and payloads that one spec brings in, or takes away.
/// @param own whether edits go to this spec.
static void writeReferences(Json& j, const SdfLayerHandle& layer, const SdfPath& path, bool own) {
    for (const TfToken& field : {SdfFieldKeys->References, SdfFieldKeys->Payload}) {
        const VtValue v = layer->GetField(path, field);
        if (v.IsEmpty()) continue;
        j.beginObj().kv("kind", field).kv("in", layer->GetIdentifier()).kv("own", own);
        writeList(j, v, layer);
        j.endObj();
    }
}

static std::string assetString(const VtValue& v) {
    if (v.IsHolding<SdfAssetPath>()) {
        const auto& a = v.UncheckedGet<SdfAssetPath>();
        return a.GetEvaluatedPath().empty() ? a.GetAssetPath() : a.GetEvaluatedPath();
    }
    return {};
}

static bool specHasValue(const SdfPropertySpecHandle& spec) {
    return spec->HasDefaultValue() ||
           spec->HasField(SdfFieldKeys->TimeSamples) ||
           spec->HasField(SdfFieldKeys->Spline);
}

std::string assetPathOf(const UsdAttribute& attr, UsdTimeCode time) {
    VtValue v;
    if (!attr || !attr.Get(&v, time)) return {};
    const std::string path = assetString(v);
    if (path.empty()) return {};
    for (const auto& spec : attr.GetPropertyStack(time)) {
        if (!specHasValue(spec)) continue;
        const SdfLayerHandle layer = spec->GetLayer();
        const std::string id = SdfComputeAssetPathRelativeToLayer(layer, path);
        // USD leaves "a/b.png" alone if there is no such file next to the
        // layer. Only the page can tell, so say where it would be.
        const bool plain = id[0] != '/' && id.find('[') == std::string::npos;
        return plain && !layer->GetRealPath().empty()
                   ? TfNormPath(TfGetPathName(layer->GetRealPath()) + id) : id;
    }
    return path;
}

// ---------------------------------------------------------------- layers

static void writeLayer(Json& j, const SdfLayerHandle& layer) {
    j.kv("id", layer->GetIdentifier());
    j.kv("name", layer->IsAnonymous() ? layer->GetDisplayName()
                                      : TfGetBaseName(layer->GetIdentifier()));
    j.kv("anonymous", layer->IsAnonymous());
    j.kv("format", layer->GetFileFormat()->GetFormatId());
    if (isLocked(layer)) j.kv("locked", true);
}

/// Sublayer `path` of `parent` as the identifier USD knows it by.
static std::string subLayerId(const SdfLayerHandle& parent, const std::string& path) {
    return SdfComputeAssetPathRelativeToLayer(parent, path);
}

/// Writes a layer and its sublayers, strongest first. Sublayers that are muted
/// or missing are not part of the composed tree, so they come from the paths.
static void writeStack(Json& j, const SdfLayerHandle& layer,
                       const SdfLayerOffset& offset, std::set<std::string>& seen) {
    j.beginObj();
    writeLayer(j, layer);
    j.kv("offset", offset.GetOffset()).kv("scale", offset.GetScale());
    j.kv("muted", gStage->IsLayerMuted(layer->GetIdentifier()));
    j.key("children").beginArr();
    const bool cycle = !seen.insert(layer->GetIdentifier()).second;
    if (!cycle) {
        const auto paths = layer->GetSubLayerPaths();
        const auto offsets = layer->GetSubLayerOffsets();
        for (size_t i = 0; i < paths.size(); ++i) {
            const std::string id = subLayerId(layer, paths[i]);
            const SdfLayerOffset local = i < offsets.size() ? offsets[i] : SdfLayerOffset();
            if (SdfLayerHandle sub = SdfLayer::Find(id)) {
                writeStack(j, sub, offset * local, seen);
            } else {
                j.beginObj();
                j.kv("id", id).kv("name", TfGetBaseName(id));
                j.kv("missing", !gStage->IsLayerMuted(id));
                j.kv("muted", gStage->IsLayerMuted(id));
                j.key("children").beginArr().endArr();
                j.endObj();
            }
        }
        seen.erase(layer->GetIdentifier());
    }
    j.endArr();
    j.endObj();
}

std::string layers() {
    Json j;
    j.beginObj();
    std::set<std::string> seen;
    j.key("stack").beginArr();
    writeStack(j, gStage->GetSessionLayer(), SdfLayerOffset(), seen);
    writeStack(j, gStage->GetRootLayer(), SdfLayerOffset(), seen);
    j.endArr();

    // Everything else the stage pulled in through references, payloads and clips.
    std::set<SdfLayerHandle> local;
    for (const auto& l : gStage->GetLayerStack()) local.insert(l);
    SdfLayerHandleVector used = gStage->GetUsedLayers();
    std::sort(used.begin(), used.end(), [](const auto& a, const auto& b) {
        return a->GetIdentifier() < b->GetIdentifier();
    });
    j.key("others").beginArr();
    for (const auto& l : used) {
        if (local.count(l)) continue;
        j.beginObj();
        writeLayer(j, l);
        j.kv("muted", gStage->IsLayerMuted(l->GetIdentifier()));
        j.endObj();
    }
    j.endArr();

    // Which layer names which other layer, to indent the list above.
    j.key("uses").beginObj();
    for (const auto& l : used) {
        const auto deps = l->GetCompositionAssetDependencies();
        if (deps.empty()) continue;
        j.key(l->GetIdentifier()).beginArr();
        for (const auto& d : deps) j.val(subLayerId(l, d));
        j.endArr();
    }
    j.endObj();
    j.key("mutedIds").beginArr();
    for (const auto& id : gStage->GetMutedLayers()) j.val(id);
    j.endArr();
    writeEditState(j);
    j.endObj();
    return j.out;
}

std::string setLayerMuted(const std::string& id, bool muted) {
    if (muted) gStage->MuteLayer(id);
    else gStage->UnmuteLayer(id);
    checkTarget();
    return "{}";
}

/// Shortens long arrays in place so that a layer can be shown as text.
static void elideArrays(const SdfLayerRefPtr& layer, size_t* elided) {
    const size_t keep = 8;
    std::vector<SdfPath> attrs;
    layer->Traverse(SdfPath::AbsoluteRootPath(), [&](const SdfPath& p) {
        if (p.IsPropertyPath()) attrs.push_back(p);
    });
    auto cut = [&](VtValue& v) {
        if (!v.IsArrayValued() || v.GetArraySize() <= keep) return false;
        v = VtVisitValue(v, [&](const auto& x) -> VtValue {
            if constexpr (VtIsArray<std::decay_t<decltype(x)>>::value) {
                auto copy = x;
                copy.resize(keep);
                return VtValue(copy);
            } else {
                return VtValue(x);
            }
        });
        ++*elided;
        return true;
    };
    for (const SdfPath& p : attrs) {
        VtValue v;
        if (layer->HasField(p, SdfFieldKeys->Default, &v) && cut(v))
            layer->SetField(p, SdfFieldKeys->Default, v);
        if (layer->HasField(p, SdfFieldKeys->TimeSamples)) {
            const auto times = layer->ListTimeSamplesForPath(p);
            size_t n = 0;
            for (double t : times) {
                if (n++ >= keep) { layer->EraseTimeSample(p, t); ++*elided; continue; }
                if (layer->QueryTimeSample(p, t, &v) && cut(v))
                    layer->SetTimeSample(p, t, v);
            }
        }
    }
}

std::string layerText(const std::string& id, bool full) {
    Json j;
    j.beginObj();
    if (SdfLayerHandle layer = SdfLayer::Find(id)) {
        std::string text;
        size_t elided = 0;
        if (full) {
            layer->ExportToString(&text);
        } else {
            SdfLayerRefPtr copy = SdfLayer::CreateAnonymous(".usda");
            copy->TransferContent(layer);
            elideArrays(copy, &elided);
            copy->ExportToString(&text);
        }
        j.kv("text", text).kv("elided", elided);
    }
    j.endObj();
    return j.out;
}

// ---------------------------------------------------------------- stage

std::string stageInfo() {
    Json j;
    j.beginObj();
    j.kv("root", gStage->GetRootLayer()->GetIdentifier());
    j.kv("upAxis", UsdGeomGetStageUpAxis(gStage));
    j.kv("metersPerUnit", UsdGeomGetStageMetersPerUnit(gStage));
    j.kv("hasTime", gStage->HasAuthoredTimeCodeRange());
    j.kv("start", gStage->GetStartTimeCode());
    j.kv("end", gStage->GetEndTimeCode());
    j.kv("tcps", gStage->GetTimeCodesPerSecond());
    j.kv("fps", gStage->GetFramesPerSecond());
    j.kv("defaultPrim", gStage->GetDefaultPrim()
             ? gStage->GetDefaultPrim().GetPath().GetString() : std::string());
    j.key("errors").beginArr();
    for (const auto& e : gStage->GetCompositionErrors()) j.val(e->ToString());
    j.endArr();
    j.endObj();
    return j.out;
}

// ---------------------------------------------------------------- hierarchy

/// Not a constant, as the one of USD may not be there yet when that is initialized.
static Usd_PrimFlagsPredicate allPrims() { return UsdTraverseInstanceProxies(UsdPrimAllPrimsPredicate); }

/// One line of the hierarchy, holding all the text that the page shows on it.
struct Row {
    std::string path, name, type, spec;
    std::string label;               // the type, or what the prim is instead
    std::vector<std::string> tags;   // short marks for composition arcs
    bool inactive = false, variant = false, kids = false, unloaded = false;

    /// Whether each of the lower-case words appears somewhere on the line.
    bool matches(const std::vector<std::string>& words) const {
        return std::all_of(words.begin(), words.end(), [&](const std::string& w) {
            auto has = [&](const std::string& s) { return TfStringContains(TfStringToLower(s), w); };
            return has(name) || has(label) || std::any_of(tags.begin(), tags.end(), has);
        });
    }
    void write(Json& j) const {
        j.beginObj().kv("path", path).kv("name", name).kv("type", type).kv("spec", spec);
        j.kv("label", label).key("tags").beginArr();
        for (const auto& t : tags) j.val(t);
        j.endArr();
        if (inactive) j.kv("inactive", true);
        if (unloaded) j.kv("unloaded", true);
        if (variant) j.kv("variant", true);
        j.kv("kids", kids).endObj();
    }
};

static Row rowOf(const UsdPrim& p) {
    Row r;
    r.path = p.GetPath().GetString();
    r.name = p.GetName();
    r.type = p.GetTypeName();
    r.spec = TfEnum::GetDisplayName(p.GetSpecifier());
    r.label = r.type.empty() ? TfStringToLower(r.spec) : r.type;
    if (p.HasAuthoredReferences()) r.tags.push_back("ref");
    if (p.HasAuthoredPayloads()) r.tags.push_back("pay");
    if (p.IsInstance()) r.tags.push_back("inst");
    r.unloaded = p.IsActive() && p.HasAuthoredPayloads() && !p.IsLoaded();
    r.inactive = !p.IsActive();
    r.kids = !p.GetFilteredChildren(allPrims()).empty();
    return r;
}

static Row rowOf(const SdfPrimSpecHandle& s, const std::string& name) {
    Row r;
    r.path = s->GetPath().GetString();
    r.name = name;
    r.type = s->GetTypeName();
    r.spec = TfEnum::GetDisplayName(s->GetSpecifier());
    r.variant = s->GetPath().IsPrimVariantSelectionPath();
    r.label = !r.type.empty() ? r.type : r.variant ? "variant" : TfStringToLower(r.spec);
    if (s->HasReferences()) r.tags.push_back("ref");
    if (s->HasPayloads()) r.tags.push_back("pay");
    r.inactive = s->HasActive() && !s->GetActive();
    r.kids = !s->GetNameChildren().empty() || !s->GetVariantSets().empty();
    return r;
}

/// Calls `f` with the row and spec of everything directly below a prim spec.
template <class F> static void eachSpecChild(const SdfPrimSpecHandle& p, F f) {
    for (const auto& c : p->GetNameChildren()) f(rowOf(c, c->GetName()), c);
    for (const auto& entry : p->GetVariantSets()) {
        const SdfVariantSetSpecHandle set = entry.second;
        for (const auto& v : set->GetVariants()) {
            const SdfPrimSpecHandle s = v->GetPrimSpec();
            f(rowOf(s, set->GetName() + " = " + v->GetName()), s);
        }
    }
}

std::string primChildren(const std::string& path) {
    Json j;
    j.beginArr();
    if (UsdPrim p = gStage->GetPrimAtPath(SdfPath(path)))
        for (const UsdPrim& c : p.GetFilteredChildren(allPrims())) rowOf(c).write(j);
    j.endArr();
    return j.out;
}

std::string specChildren(const std::string& id, const std::string& path) {
    Json j;
    j.beginArr();
    SdfLayerHandle layer = SdfLayer::Find(id);
    if (SdfPrimSpecHandle p = layer ? layer->GetPrimAtPath(SdfPath(path)) : SdfPrimSpecHandle())
        eachSpecChild(p, [&](const Row& r, const SdfPrimSpecHandle&) { r.write(j); });
    j.endArr();
    return j.out;
}

/// Paths of the rows whose text holds every word of the query, from top to
/// bottom. Looks in one layer, or in the composed stage if `id` is empty.
std::string findRows(const std::string& id, const std::string& query, int limit) {
    const auto words = TfStringTokenize(TfStringToLower(query));
    int n = 0;
    Json j;
    j.beginObj().key("paths").beginArr();
    // Returns false once there are enough.
    auto look = [&](const Row& r) {
        if (!r.matches(words)) return true;
        if (++n > limit) return false;
        j.val(r.path);
        return true;
    };
    if (id.empty()) {
        for (const UsdPrim& p : UsdPrimRange(gStage->GetPseudoRoot(), allPrims()))
            if (!p.IsPseudoRoot() && !look(rowOf(p))) break;
    } else if (SdfLayerHandle layer = SdfLayer::Find(id)) {
        std::function<void(const SdfPrimSpecHandle&)> visit = [&](const SdfPrimSpecHandle& p) {
            eachSpecChild(p, [&](const Row& r, const SdfPrimSpecHandle& s) {
                if (n <= limit && look(r)) visit(s);
            });
        };
        visit(layer->GetPseudoRoot());
    }
    j.endArr().kv("more", n > limit).endObj();
    return j.out;
}

/// Whether a spec says something itself, rather than only holding child prims.
static bool saysSomething(const SdfPrimSpecHandle& s) {
    return !s->GetProperties().empty() || s->HasReferences() || s->HasPayloads() ||
           s->HasInheritPaths() || s->HasSpecializes() || !s->GetVariantSelections().empty() ||
           s->GetNameChildren().empty();
}

/// Prims of the composed stage that `id` has a real opinion about.
std::string primsTouchedBy(const std::string& id) {
    Json j;
    j.beginArr();
    if (SdfLayerHandle layer = SdfLayer::Find(id)) {
        for (const UsdPrim& p : UsdPrimRange(gStage->GetPseudoRoot(), allPrims())) {
            if (p.IsPseudoRoot()) continue;
            for (const auto& spec : p.GetPrimStack()) {
                if (spec->GetLayer() == layer && saysSomething(spec)) {
                    j.val(p.GetPath().GetString());
                    break;
                }
            }
        }
    }
    j.endArr();
    return j.out;
}

/// The first composed prim that a prim spec contributes to, or "".
std::string primFromSpec(const std::string& id, const std::string& path) {
    SdfLayerHandle layer = SdfLayer::Find(id);
    const SdfPath spec(path);
    if (!layer) return "";
    // Layers in the root stack nearly always share the stage's paths.
    const UsdPrim same = gStage->GetPrimAtPath(spec.StripAllVariantSelections());
    auto uses = [&](const UsdPrim& p) {
        for (const auto& s : p.GetPrimStack())
            if (s->GetLayer() == layer && s->GetPath() == spec) return true;
        return false;
    };
    if (same && uses(same)) return same.GetPath().GetString();
    for (const UsdPrim& p : UsdPrimRange(gStage->GetPseudoRoot(), allPrims()))
        if (!p.IsPseudoRoot() && uses(p)) return p.GetPath().GetString();
    return "";
}

// ---------------------------------------------------------------- composed prim

static const char* arcName(PcpArcType t) {
    switch (t) {
        case PcpArcTypeRoot: return "root";
        case PcpArcTypeInherit: return "inherit";
        case PcpArcTypeVariant: return "variant";
        case PcpArcTypeReference: return "reference";
        case PcpArcTypePayload: return "payload";
        case PcpArcTypeSpecialize: return "specialize";
        case PcpArcTypeRelocate: return "relocate";
        default: return "other";
    }
}

static const char* sourceName(UsdResolveInfoSource s) {
    switch (s) {
        case UsdResolveInfoSourceFallback: return "fallback";
        case UsdResolveInfoSourceDefault: return "default";
        case UsdResolveInfoSourceTimeSamples: return "samples";
        case UsdResolveInfoSourceValueClips: return "clips";
        case UsdResolveInfoSourceSpline: return "spline";
        default: return "none";
    }
}

/// Starts an object for a field, or for an entry of a dictionary.
static void writeEntry(Json& j, const std::string& key, const VtValue& v, const SdfLayerHandle& from, bool own) {
    const std::string type = metaType(key, v);
    j.beginObj().kv("key", key);
    if (!type.empty()) j.kv("type", type);
    if (own) j.kv("own", true);
    if (!type.empty()) j.kv("value", metaText(v));
    else if (!writeList(j, v, from)) {
        j.key("value");
        writeValue(j, v);
    }
}

/// @param specs the opinions on the object, strongest first.
/// @param own the spec that edits go to, to mark what is set in there.
template <class Specs>
static void writeMetadata(Json& j, const UsdMetadataValueMap& data, const Specs& specs,
                          const std::set<TfToken>& skip = {},
                          const SdfSpecHandle& own = SdfSpecHandle()) {
    j.beginArr();
    for (const auto& [field, value] : data) {
        if (skip.count(field)) continue;
        eachEntry(field, value, [&](const std::string& k, const VtValue& v) {
            SdfLayerHandle from;
            for (const auto& s : specs) if (hasMeta(s, k)) { from = s->GetLayer(); break; }
            writeEntry(j, k, v, from, hasMeta(own, k));
            if (from) j.kv("layer", from->GetIdentifier());
            j.endObj();
        });
    }
    j.endArr();
}

static void writePaths(Json& j, const SdfPathVector& paths) {
    j.beginArr();
    for (const auto& p : paths) j.val(p.GetString());
    j.endArr();
}

static void writeOptions(Json& j, const VtTokenArray& tokens) {
    j.key("options").beginArr();
    for (const auto& t : tokens) j.val(t);
    j.endArr();
}

/// Why edits to a prim cannot go to the target layer, or "".
static std::string lockOf(const UsdPrim& p, UsdEditTarget* target) {
    const std::string why = editTargetFor(p, target);
    if (!why.empty() || !p.IsPseudoRoot()) return why;
    const SdfLayerHandle layer = targetLayer();
    return layer == gStage->GetRootLayer() || layer == gStage->GetSessionLayer() ? "" :
        "Metadata of the stage can only be set in its root layer.";
}

std::string primInfo(const std::string& path, double t) {
    const UsdTimeCode time = toTime(t);
    Json j;
    UsdPrim p = gStage->GetPrimAtPath(SdfPath(path));
    if (!p) return "null";
    UsdEditTarget target;
    const std::string locked = lockOf(p, &target);
    const SdfPath ownPath = target.IsValid() ? target.MapToSpecPath(p.GetPath()) : SdfPath();
    auto ownSpec = [&](const SdfPath& at) {
        return ownPath.IsEmpty() ? SdfSpecHandle() : target.GetLayer()->GetObjectAtPath(at);
    };
    j.beginObj();
    if (!locked.empty()) j.kv("locked", locked);
    j.kv("path", p.GetPath().GetString()).kv("name", p.GetName());
    j.kv("type", p.GetTypeName());
    j.kv("spec", TfEnum::GetDisplayName(p.GetSpecifier()));
    j.kv("active", p.IsActive()).kv("loaded", p.IsLoaded());
    j.kv("instance", p.IsInstance()).kv("proxy", p.IsInstanceProxy());
    TfToken kind;
    UsdModelAPI(p).GetKind(&kind);
    j.kv("kind", kind);
    if (UsdGeomImageable im{p}) {
        j.kv("visible", im.ComputeVisibility(time) != UsdGeomTokens->invisible);
        j.kv("purpose", im.ComputePurpose());
    }
    // Lights and cameras could be bound to a material as well, to no effect.
    static const std::set<TfToken> groups = {TfToken("Xform"), TfToken("Scope"), TfToken("SkelRoot"), TfToken("PointInstancer")};
    if (p.IsA<UsdGeomGprim>() || p.IsA<UsdGeomSubset>() || groups.count(p.GetTypeName())) {
        UsdRelationship binding;
        const UsdShadeMaterial material = UsdShadeMaterialBindingAPI(p).ComputeBoundMaterial(
            UsdShadeTokens->allPurpose, &binding);
        j.key("material").beginObj();
        if (material) j.kv("path", material.GetPath().GetString()).kv("from", binding.GetPrim().GetPath().GetString());
        j.endObj();
    }
    j.key("apis").beginArr();
    for (const auto& a : p.GetAppliedSchemas()) j.val(a);
    j.endArr();

    j.key("metadata");
    SdfPrimSpecHandleVector specs = p.GetPrimStack();
    if (p.IsPseudoRoot())
        specs = {gStage->GetSessionLayer()->GetPseudoRoot(), gStage->GetRootLayer()->GetPseudoRoot()};
    writeMetadata(j, p.GetAllMetadata(), specs,
                  {SdfFieldKeys->TypeName, SdfFieldKeys->Specifier,
                   SdfFieldKeys->VariantSelection, SdfFieldKeys->VariantSetNames,
                   SdfFieldKeys->References, SdfFieldKeys->Payload,
                   SdfFieldKeys->InheritPaths, SdfFieldKeys->Specializes},
                  ownSpec(ownPath));

    j.key("variants").beginArr();
    UsdVariantSets sets = p.GetVariantSets();
    for (const auto& name : sets.GetNames()) {
        UsdVariantSet s = sets.GetVariantSet(name);
        j.beginObj().kv("set", name).kv("selection", s.GetVariantSelection());
        j.key("options").beginArr();
        for (const auto& o : s.GetVariantNames()) j.val(o);
        j.endArr().endObj();
    }
    j.endArr();

    j.key("references").beginArr();
    if (!p.IsPseudoRoot())
        for (const auto& s : p.GetPrimStack())
            writeReferences(j, s->GetLayer(), s->GetPath(), !ownPath.IsEmpty() &&
                            s->GetLayer() == target.GetLayer() && s->GetPath() == ownPath);
    j.endArr();

    j.key("attrs").beginArr();
    for (const UsdAttribute& a : p.GetAttributes()) {
        j.beginObj();
        j.kv("name", a.GetName()).kv("type", a.GetTypeName().GetAsToken());
        const UsdResolveInfo info = a.GetResolveInfo(time);
        VtValue v;
        a.Get(&v, time);
        j.kv("value", preview(v));
        if (v.IsArrayValued()) j.kv("size", v.GetArraySize());
        j.kv("source", sourceName(info.GetSource()));
        j.kv("authored", a.IsAuthored());
        if (const size_t n = a.GetNumTimeSamples()) j.kv("samples", n);
        for (const auto& spec : a.GetPropertyStack(time)) {
            if (specHasValue(spec)) {
                j.kv("layer", spec->GetLayer()->GetIdentifier());
                break;
            }
        }
        if (const auto own = ownSpec(ownPath.AppendProperty(a.GetName()))) {
            j.kv("own", true);
            if (own->HasField(SdfFieldKeys->TimeSamples)) j.kv("keyed", true);
        }
        VtTokenArray allowed;
        if (a.GetMetadata(SdfFieldKeys->AllowedTokens, &allowed)) writeOptions(j, allowed);
        SdfPathVector connections;
        if (a.GetConnections(&connections) && !connections.empty()) {
            j.key("connections");
            writePaths(j, connections);
        }
        j.endObj();
    }
    j.endArr();

    j.key("rels").beginArr();
    for (const UsdRelationship& r : p.GetRelationships()) {
        SdfPathVector targets;
        r.GetTargets(&targets);
        j.beginObj().kv("name", r.GetName()).kv("authored", r.IsAuthored());
        if (ownSpec(ownPath.AppendProperty(r.GetName()))) j.kv("own", true);
        for (const auto& spec : r.GetPropertyStack()) {
            if (!spec->HasField(SdfFieldKeys->TargetPaths)) continue;
            j.kv("layer", spec->GetLayer()->GetIdentifier());
            break;
        }
        j.key("targets");
        writePaths(j, targets);
        j.endObj();
    }
    j.endArr();

    // Opinions on the prim itself, strongest first.
    j.key("stack").beginArr();
    if (!p.IsPseudoRoot() && !p.IsInstanceProxy()) {
        for (const auto& arc : UsdPrimCompositionQuery(p).GetCompositionArcs()) {
            const PcpNodeRef node = arc.GetTargetNode();
            for (const auto& layer : node.GetLayerStack()->GetLayers()) {
                if (!layer->HasSpec(node.GetPath())) continue;
                j.beginObj();
                j.kv("arc", arcName(arc.GetArcType()));
                j.kv("layer", layer->GetIdentifier());
                j.kv("path", node.GetPath().GetString());
                j.endObj();
            }
        }
    } else if (!p.IsPseudoRoot()) {
        for (const auto& spec : p.GetPrimStack()) {
            j.beginObj().kv("arc", "instance");
            j.kv("layer", spec->GetLayer()->GetIdentifier());
            j.kv("path", spec->GetPath().GetString()).endObj();
        }
    }
    j.endArr();
    j.endObj();
    return j.out;
}

std::string materials() {
    Json j;
    j.beginArr();
    int n = 0;
    for (const UsdPrim& p : gStage->Traverse())
        if (p.IsA<UsdShadeMaterial>() && n++ < 2000) j.val(p.GetPath().GetString());
    j.endArr();
    return j.out;
}

/// Everything known about one property, including each layer's opinion.
std::string propertyInfo(const std::string& primPath, const std::string& name, double t) {
    const UsdTimeCode time = toTime(t);
    UsdPrim p = gStage->GetPrimAtPath(SdfPath(primPath));
    UsdProperty prop = p ? p.GetProperty(TfToken(name)) : UsdProperty();
    if (!prop) return "null";
    Json j;
    j.beginObj().kv("name", name);
    if (UsdAttribute a = prop.As<UsdAttribute>()) {
        VtValue v;
        a.Get(&v, time);
        j.kv("value", preview(v, 200));
        std::vector<double> times;
        a.GetTimeSamples(&times);
        j.kv("samples", times.size());
        j.key("times").beginArr();
        for (size_t i = 0; i < std::min<size_t>(times.size(), 2000); ++i) j.val(times[i]);
        j.endArr();
    }
    j.key("metadata");
    UsdEditTarget target;
    const SdfPath ownPath = lockOf(p, &target).empty() ? target.MapToSpecPath(prop.GetPath()) : SdfPath();
    writeMetadata(j, prop.GetAllMetadata(), prop.GetPropertyStack(time),
                  {SdfFieldKeys->Default, SdfFieldKeys->TimeSamples},
                  ownPath.IsEmpty() ? SdfSpecHandle() : target.GetLayer()->GetObjectAtPath(ownPath));
    j.key("stack").beginArr();
    for (const auto& spec : prop.GetPropertyStack(time)) {
        j.beginObj();
        j.kv("layer", spec->GetLayer()->GetIdentifier());
        j.kv("path", spec->GetPath().GetString());
        const size_t n = spec->GetLayer()->GetNumTimeSamplesForPath(spec->GetPath());
        if (n) j.kv("samples", n);
        if (spec->HasDefaultValue()) j.kv("value", preview(spec->GetDefaultValue()));
        for (const TfToken& f : {SdfFieldKeys->TargetPaths, SdfFieldKeys->ConnectionPaths})
            if (spec->HasField(f)) writeList(j, spec->GetField(f), spec->GetLayer());
        j.endObj();
    }
    j.endArr();
    j.endObj();
    return j.out;
}

// ---------------------------------------------------------------- single layer

/// Writes the fields authored on a spec, leaving out the structural ones.
/// @param own whether edits go to this layer.
static void writeFields(Json& j, const SdfLayerHandle& layer, const SdfPath& path, bool own,
                        const std::set<TfToken>& skip) {
    static const std::set<TfToken> structural = {
        SdfChildrenKeys->PrimChildren, SdfChildrenKeys->PropertyChildren,
        SdfChildrenKeys->VariantSetChildren, SdfChildrenKeys->VariantChildren,
        SdfChildrenKeys->ConnectionChildren, SdfChildrenKeys->RelationshipTargetChildren,
        SdfChildrenKeys->MapperChildren, SdfChildrenKeys->MapperArgChildren,
        SdfChildrenKeys->ExpressionChildren};
    j.beginArr();
    for (const TfToken& f : layer->ListFields(path)) {
        if (structural.count(f) || skip.count(f)) continue;
        const VtValue v = layer->GetField(path, f);
        // Every layer with sublayers has these; only real offsets are news.
        if (v.IsHolding<SdfLayerOffsetVector>()) {
            const auto& all = v.UncheckedGet<SdfLayerOffsetVector>();
            if (std::all_of(all.begin(), all.end(), [](const auto& o) { return o.IsIdentity(); }))
                continue;
        }
        eachEntry(f, v, [&](const std::string& k, const VtValue& x) {
            writeEntry(j, k, x, layer, own && (k != f.GetString() || !metaType(k, x).empty()));
            j.endObj();
        });
    }
    j.endArr();
}

/// The variants that a prim spec selects, and those there are to choose from: in
/// the spec itself, or in what its composed prim gets from elsewhere.
static void writeSpecVariants(Json& j, const SdfPrimSpecHandle& spec, const UsdPrim& prim) {
    const SdfVariantSelectionProxy selected = spec->GetVariantSelections();
    std::map<std::string, std::set<std::string>> sets;
    for (const auto& entry : selected) sets[entry.first];
    for (const auto& entry : spec->GetVariantSets()) {
        const SdfVariantSetSpecHandle set = entry.second;
        for (const auto& v : set->GetVariants()) sets[set->GetName()].insert(v->GetName());
    }
    j.key("variants").beginArr();
    for (auto& [name, options] : sets) {
        if (prim && options.empty())
            for (const auto& o : prim.GetVariantSet(name).GetVariantNames()) options.insert(o);
        const auto at = selected.find(name);
        const std::string selection = at == selected.end() ? std::string() : std::string(at->second);
        if (!selection.empty()) options.insert(selection);
        j.beginObj().kv("set", name).kv("selection", selection);
        j.key("options").beginArr();
        for (const auto& o : options) j.val(o);
        j.endArr().endObj();
    }
    j.endArr();
}

/// @param primPath the composed prim that the spec was selected through, or "".
/// If edits go to another layer, they are about that prim.
std::string specInfo(const std::string& id, const std::string& pathString,
                     const std::string& primPath) {
    SdfLayerHandle layer = SdfLayer::Find(id);
    const SdfPath path(pathString);
    SdfPrimSpecHandle p = layer ? layer->GetPrimAtPath(path) : SdfPrimSpecHandle();
    if (!p) return "null";
    const bool own = layer == targetLayer();
    const UsdPrim prim = primPath.empty() ? UsdPrim() : gStage->GetPrimAtPath(SdfPath(primPath));
    std::string locked;
    if (!own) {
        UsdEditTarget target;
        const std::string name = targetLayer()->GetDisplayName();
        locked = path.IsAbsoluteRootPath()
                     ? "Edits go to " + name + ", not to this layer."
                 : !prim ? "This is not part of the composed scene, so edits cannot go to " + name + "."
                         : lockOf(prim, &target);
    }
    Json j;
    j.beginObj();
    if (!locked.empty()) j.kv("locked", locked);
    j.kv("path", pathString).kv("name", p->GetName()).kv("type", p->GetTypeName());
    j.kv("spec", TfEnum::GetDisplayName(p->GetSpecifier()));
    j.key("metadata");
    writeFields(j, layer, path, own,
                {SdfFieldKeys->TypeName, SdfFieldKeys->Specifier, SdfFieldKeys->VariantSelection,
                 SdfFieldKeys->References, SdfFieldKeys->Payload});
    j.key("references").beginArr();
    writeReferences(j, layer, path, own);
    j.endArr();
    if (!path.IsAbsoluteRootPath()) writeSpecVariants(j, p, prim);
    j.key("attrs").beginArr();
    for (const auto& a : p->GetAttributes()) {
        j.beginObj();
        j.kv("name", a->GetName()).kv("type", a->GetTypeName().GetAsToken());
        j.kv("authored", true);
        if (own) j.kv("own", true);
        VtTokenArray allowed = a->GetAllowedTokens();
        const auto* schema = UsdSchemaRegistry::GetInstance().FindConcretePrimDefinition(p->GetTypeName());
        if (allowed.empty() && schema)
            if (const auto known = schema->GetSchemaAttributeSpec(a->GetNameToken()))
                allowed = known->GetAllowedTokens();
        if (!allowed.empty()) writeOptions(j, allowed);
        if (a->HasDefaultValue()) {
            const VtValue v = a->GetDefaultValue();
            j.kv("value", preview(v));
            if (v.IsArrayValued()) j.kv("size", v.GetArraySize());
        }
        if (const size_t n = layer->GetNumTimeSamplesForPath(a->GetPath())) j.kv("samples", n);
        if (a->HasConnectionPaths()) {
            j.key("connections").beginArr();
            for (const auto& c : a->GetConnectionPathList().GetAppliedItems()) j.val(c.GetString());
            j.endArr();
        }
        j.key("metadata");
        writeFields(j, layer, a->GetPath(), own,
                    {SdfFieldKeys->TypeName, SdfFieldKeys->Default, SdfFieldKeys->ConnectionPaths});
        j.endObj();
    }
    j.endArr();
    j.key("rels").beginArr();
    for (const auto& r : p->GetRelationships()) {
        j.beginObj().kv("name", r->GetName()).kv("authored", true);
        if (own) j.kv("own", true);
        j.key("targets").beginArr();
        for (const auto& t : r->GetTargetPathList().GetAppliedItems()) j.val(t.GetString());
        j.endArr().key("metadata");
        writeFields(j, layer, r->GetPath(), own, {SdfFieldKeys->TargetPaths});
        j.endObj();
    }
    j.endArr();
    j.endObj();
    return j.out;
}
