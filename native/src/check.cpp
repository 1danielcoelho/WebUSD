#include "check.h"
#include "history.h"
#include "place.h"

#include "pxr/base/plug/plugin.h"
#include "pxr/base/tf/pathUtils.h"
#include "pxr/base/tf/stringUtils.h"
#include "pxr/usd/sdf/assetPath.h"
#include "pxr/usd/sdf/fileFormat.h"
#include "pxr/usd/sdf/layerUtils.h"
#include "pxr/usd/usd/editContext.h"
#include "pxr/usd/usd/primRange.h"
#include "pxr/usd/usdShade/materialBindingAPI.h"
#include "pxr/usd/usdSkel/bindingAPI.h"
#include "pxr/usdValidation/usdValidation/context.h"
#include "pxr/usdValidation/usdValidation/error.h"
#include "pxr/usdValidation/usdValidation/registry.h"
#include "pxr/usdValidation/usdValidation/validator.h"

#include <emscripten.h>

#include <map>
#include <memory>
#include <set>

namespace {

struct Finding { std::string path, layer, text; };
/// Findings of one kind.
struct Group {
    std::string rule, name, docs, level;
    size_t count = 0;
    std::vector<Finding> first;
    SdfPathVector prims;   // all of them, to repair
};
/// The files that prims use, other than layers. Only the page can tell whether they are there.
struct File { std::string prim, name; size_t count = 0; };

struct Check {
    std::vector<const UsdValidationValidator*> rules;
    std::unique_ptr<UsdValidationContext> context;
    std::vector<UsdPrim> prims;
    size_t at = 0;
    std::map<std::string, Group> groups;
    std::map<std::string, File> files;

    void add(const UsdValidationErrorVector& errors) {
        for (const UsdValidationError& e : errors) {
            if (e.HasNoError()) continue;
            const UsdValidationValidator* rule = e.GetValidator();
            const std::string name = e.GetName().GetString(), id = (rule ? rule->GetMetadata().name.GetString() : "") + name;
            Group& g = groups[id];
            if (!g.count++) {
                if (rule) g.rule = rule->GetMetadata().name, g.docs = rule->GetMetadata().doc;
                g.name = name;
                g.level = e.GetType() == UsdValidationErrorType::Error ? "error" : e.GetType() == UsdValidationErrorType::Warn ? "warning" : "info";
            }
            const UsdValidationErrorSite site = e.GetSites().empty() ? UsdValidationErrorSite() : e.GetSites()[0];
            SdfPath path = site.IsPrim() ? site.GetPrim().GetPath() : site.IsProperty() ? site.GetProperty().GetPath()
                : site.IsValidSpecInLayer() && site.GetPropertySpec() ? site.GetPropertySpec()->GetPath() : SdfPath();
            // Some only name the layer, and the rest is in the text.
            if (const std::string& text = e.GetMessage(); path.IsEmpty() && text.find("</") != text.npos) {
                const size_t at = text.find("</") + 1;
                const std::string name = text.substr(at, text.find('>', at) - at);
                if (SdfPath::IsValidPathString(name) && gStage->GetObjectAtPath(SdfPath(name))) path = SdfPath(name);
            }
            if (!path.IsEmpty()) g.prims.push_back(path.GetPrimPath());
            if (g.first.size() < 200)
                g.first.push_back({path.IsAbsoluteRootPath() ? "" : path.GetString(), site.GetLayer() ? site.GetLayer()->GetIdentifier() : "", e.GetMessage()});
        }
    }
    void note(const UsdPrim& prim) {
        for (const UsdAttribute& a : prim.GetAuthoredAttributes()) {
            const SdfValueTypeName type = a.GetTypeName();
            if (type != SdfValueTypeNames->Asset && type != SdfValueTypeNames->AssetArray) continue;
            const UsdTimeCode time = UsdTimeCode::EarliestTime();
            if (type == SdfValueTypeNames->Asset) {
                noteFile(assetPathOf(a, time), a);
                continue;
            }
            VtArray<SdfAssetPath> all;
            a.Get(&all, time);
            const auto stack = a.GetPropertyStack(time);
            if (!stack.empty())
                for (const SdfAssetPath& p : all)
                    if (!p.GetAssetPath().empty()) noteFile(SdfComputeAssetPathRelativeToLayer(stack[0]->GetLayer(), p.GetAssetPath()), a);
        }
    }
    void noteFile(const std::string& path, const UsdAttribute& a) {
        if (path.empty()) return;
        File& f = files[path];
        if (f.count++) return;
        f.prim = a.GetPrim().GetPath().GetString();
        f.name = a.GetName();
    }
};
Check gCheck;

/// Rules that cannot be used in here.
bool isApart(const UsdValidationValidatorMetadata& m) {
    const std::string name = m.name.GetString().substr(m.name.GetString().rfind(':') + 1);
    // Looks for files on its own, in all variants, and would load everything. See Check::note().
    if (name == "MissingReferenceValidator") return true;
    // These only make sense for packages. The page reads other files piece by piece.
    const bool isPackage = gStage->GetRootLayer()->GetFileFormat()->IsPackage();
    static const TfToken usdz("UsdzValidators");
    return !isPackage && std::find(m.keywords.begin(), m.keywords.end(), usdz) != m.keywords.end();
}

void start() {
    gCheck = {};
    auto& registry = UsdValidationRegistry::GetInstance();
    UsdValidationValidatorMetadataVector all;
    for (const auto& m : registry.GetAllValidatorMetadata()) {
        if (m.isSuite || isApart(m)) continue;
        if (const auto* rule = registry.GetOrLoadValidatorByName(m.name)) gCheck.rules.push_back(rule);
    }
    gCheck.context = std::make_unique<UsdValidationContext>(gCheck.rules);
    // These do nothing if they are about prims.
    for (const auto* rule : gCheck.rules) gCheck.add(rule->Validate(gStage));
    std::set<SdfPath> seen;
    const UsdPrimRange range = gStage->Traverse(UsdTraverseInstanceProxies(UsdPrimDefaultPredicate));
    for (auto p = range.begin(); p != range.end(); ++p) {
        gCheck.prims.push_back(*p);
        const UsdPrim shared = p->IsInstance() ? p->GetPrototype() : UsdPrim();
        // The first instance stands for all of them. In there, prims still know what is above them.
        if (shared && !seen.insert(shared.GetPath()).second) p.PruneChildren();
    }
}

}  // namespace

std::string checkStage(bool restart, double ms) {
    const double end = emscripten_get_now() + ms;
    Complaints complaints;
    gAssumeFiles = true;
    if (restart) start();
    while (gCheck.at < gCheck.prims.size() && emscripten_get_now() < end) {
        std::vector<UsdPrim> some;
        for (; gCheck.at < gCheck.prims.size() && some.size() < 200; ++gCheck.at)
            if (gCheck.prims[gCheck.at]) some.push_back(gCheck.prims[gCheck.at]);
        gCheck.add(gCheck.context->Validate(some));
        for (const UsdPrim& p : some) gCheck.note(p);
    }
    gAssumeFiles = false;
    complaints.mark.Clear();
    Json j;
    j.beginObj().kv("done", gCheck.at).kv("total", gCheck.prims.size()).kv("rules", gCheck.rules.size());
    if (gCheck.at == gCheck.prims.size()) {
        gCheck.prims.clear();
        gCheck.at = 0;
        j.key("groups").beginArr();
        for (const auto& [id, g] : gCheck.groups) {
            j.beginObj().kv("rule", g.rule).kv("name", g.name).kv("docs", g.docs).kv("level", g.level).kv("count", g.count);
            j.key("first").beginArr();
            for (const Finding& f : g.first) j.beginObj().kv("path", f.path).kv("layer", f.layer).kv("text", f.text).endObj();
            j.endArr().endObj();
        }
        j.endArr().key("files").beginArr();
        for (const auto& [path, f] : gCheck.files)
            j.beginObj().kv("file", path).kv("prim", f.prim).kv("name", f.name).kv("count", f.count).endObj();
        j.endArr();
    }
    return j.endObj().out;
}

std::string fixAll(const std::string& name) {
    const Group* group = nullptr;
    for (const auto& [id, g] : gCheck.groups) if (g.name == name) group = &g;
    if (!group) return fail("There is nothing to fix.");
    Complaints complaints;
    Transaction step("Fix " + name);
    size_t n = 0;
    std::string why;
    if (name == "MissingDefaultPrim") {
        const auto roots = gStage->GetPseudoRoot().GetChildren();
        if (roots.empty() || isLocked(gStage->GetRootLayer())) return fail("There is no prim that could be the default one.");
        UsdEditContext context(gStage, gStage->GetRootLayer());
        gStage->SetDefaultPrim(*roots.begin());
        n = 1;
    } else {
        for (const SdfPath& path : group->prims) {
            const UsdPrim prim = gStage->GetPrimAtPath(path);
            UsdEditTarget target;
            const std::string no = editTargetFor(prim, &target);
            if (!no.empty()) { why = no; continue; }
            UsdEditContext context(gStage, target);
            if (name == "MissingMaterialBindingAPI") n += bool(UsdShadeMaterialBindingAPI::Apply(prim));
            else if (name == "MissingSkelBindingAPI") n += bool(UsdSkelBindingAPI::Apply(prim));
        }
    }
    if (!n) return fail(complaints.take(why.empty() ? "USD could not fix this." : why));
    complaints.mark.Clear();
    Answer answer;
    answer.value = std::to_string(n);
    answer.layers = step.layers();
    step.commit();
    return done(answer);
}
