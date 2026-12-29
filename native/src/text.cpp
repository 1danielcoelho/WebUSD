#include "text.h"
#include "history.h"
#include "place.h"

#include "pxr/usd/sdf/changeBlock.h"
#include "pxr/usd/sdf/layerStateDelegate.h"
#include "pxr/usd/sdf/primSpec.h"
#include "pxr/usd/sdf/schema.h"
#include "pxr/usd/usd/primDefinition.h"
#include "pxr/usd/usd/schemaRegistry.h"

#include <set>

// ---------------------------------------------------------------- reading

static std::vector<SdfPath> pathsIn(const SdfLayerHandle& layer) {
    std::vector<SdfPath> out;
    layer->Traverse(SdfPath::AbsoluteRootPath(), [&](const SdfPath& p) { out.push_back(p); });
    return out;
}

double textSize(const std::string& id) {
    const SdfLayerHandle layer = SdfLayer::Find(id);
    if (!layer) return 0;
    double size = 0;
    auto add = [&](const VtValue& v, size_t times) {
        if (!v.IsArrayValued()) { size += 20.0 * times; return; }
        size_t numbers = 1;
        const SdfTupleDimensions dims = SdfSchema::GetInstance().FindType(v).GetDimensions();
        for (size_t i = 0; i < dims.size; ++i) numbers *= dims.d[i];
        size += 9.0 * v.GetArraySize() * numbers * times;
    };
    for (const SdfPath& p : pathsIn(layer)) {
        size += 40;
        if (!p.IsPropertyPath()) continue;
        VtValue v;
        if (layer->HasField(p, SdfFieldKeys->Default, &v)) add(v, 1);
        // Reading all keys would take as long as writing them, so look at one.
        double lower, upper;
        const size_t n = layer->GetNumTimeSamplesForPath(p);
        if (n && layer->GetBracketingTimeSamplesForPath(p, 0, &lower, &upper) && layer->QueryTimeSample(p, lower, &v)) add(v, n);
    }
    return size;
}

std::string layerText(const std::string& id) {
    std::string text;
    if (const SdfLayerHandle layer = SdfLayer::Find(id)) layer->ExportToString(&text);
    return text;
}

// ---------------------------------------------------------------- changing

/// Changes a layer into another one. SdfLayer::TransferContent() does the same, but
/// replaces binary layers as a whole, without telling the delegate that records it.
static void become(const SdfLayerHandle& layer, const SdfLayerHandle& next) {
    const std::vector<SdfPath> wanted = pathsIn(next);
    const std::set<SdfPath> stay(wanted.begin(), wanted.end());
    std::set<SdfPath> gone;
    for (const SdfPath& p : pathsIn(layer))
        if (!stay.count(p) || next->GetSpecType(p) != layer->GetSpecType(p)) gone.insert(p);
    SdfChangeBlock block;
    SdfLayerStateDelegateBase& edit = *get_pointer(layer->GetStateDelegate());
    // Both are sorted, so that parents come before their children. These go away with them.
    for (const SdfPath& p : gone) if (layer->HasSpec(p)) edit.DeleteSpec(p, false);
    for (const SdfPath& p : stay) {
        const bool isNew = !layer->HasSpec(p);
        if (isNew) edit.CreateSpec(p, next->GetSpecType(p), false);
        std::set<TfToken> fields;
        for (const TfToken& f : next->ListFields(p)) fields.insert(f);
        if (!isNew) for (const TfToken& f : layer->ListFields(p)) fields.insert(f);
        for (const TfToken& f : fields) {
            const VtValue v = next->GetField(p, f);
            if (layer->GetField(p, f) != v) edit.SetField(p, f, v);
        }
    }
}

std::string setLayerText(const std::string& id, const std::string& text) {
    const SdfLayerHandle layer = SdfLayer::Find(id);
    if (!layer) return fail("This layer is not in use any more.");
    if (isLocked(layer)) return fail("Layers inside of a .usdz cannot be edited.");
    Complaints complaints;
    const SdfLayerRefPtr next = SdfLayer::CreateAnonymous("text.usda");
    if (!next->ImportFromString(text) || !complaints.mark.IsClean())
        return fail(complaints.take("USD cannot read this. The first line has to be #usda 1.0."));
    Transaction step("Edit the text of " + (layer->IsAnonymous() ? "the session layer" : layer->GetDisplayName()));
    become(layer, next);
    if (!complaints.mark.IsClean()) return fail(complaints.take(""));
    Answer answer;
    answer.layers = step.layers();
    step.commit();
    checkTarget();
    return done(answer);
}

// ---------------------------------------------------------------- documentation

std::string schemaDocumentation(const std::string& type) {
    const auto& registry = UsdSchemaRegistry::GetInstance();
    const TfToken name(type);
    if (const UsdPrimDefinition* d = registry.FindConcretePrimDefinition(name)) return d->GetDocumentation();
    // "CollectionAPI:lights" is the one called "lights" of many.
    if (const UsdPrimDefinition* d = registry.FindAppliedAPIPrimDefinition(UsdSchemaRegistry::GetTypeNameAndInstance(name).first))
        return d->GetDocumentation();
    return "";
}

std::string documentation(const std::string& id, const std::string& primPath, const std::string& name) {
    const SdfPath path(primPath);
    const TfToken prop(name);
    if (id.empty()) {
        const UsdPrim prim = gStage->GetPrimAtPath(path);
        if (!prim) return "";
        if (name.empty()) {
            const std::string own = prim.GetDocumentation();
            return own.empty() ? prim.GetPrimDefinition().GetDocumentation() : own;
        }
        const UsdProperty p = prim.GetProperty(prop);
        const std::string own = p ? p.GetDocumentation() : "";
        return own.empty() ? prim.GetPrimDefinition().GetPropertyDocumentation(prop) : own;
    }
    const SdfLayerHandle layer = SdfLayer::Find(id);
    const SdfPrimSpecHandle prim = layer ? layer->GetPrimAtPath(path) : SdfPrimSpecHandle();
    if (!prim) return "";
    std::string own;
    if (layer->HasField(name.empty() ? path : path.AppendProperty(prop), SdfFieldKeys->Documentation, &own)) return own;
    if (name.empty()) return schemaDocumentation(prim->GetTypeName());
    const UsdPrimDefinition* d = UsdSchemaRegistry::GetInstance().FindConcretePrimDefinition(prim->GetTypeName());
    return d ? d->GetPropertyDocumentation(prop) : "";
}
