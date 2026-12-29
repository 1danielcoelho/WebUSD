#include "prims.h"
#include "history.h"
#include "place.h"
#include "transform.h"

#include "pxr/base/tf/pathUtils.h"
#include "pxr/base/tf/stringUtils.h"
#include "pxr/usd/pcp/layerStack.h"
#include "pxr/usd/pcp/node.h"
#include "pxr/usd/pcp/primIndex.h"
#include "pxr/usd/sdf/layerUtils.h"
#include "pxr/usd/sdf/listOp.h"
#include "pxr/usd/sdf/namespaceEdit.h"
#include "pxr/usd/sdf/payload.h"
#include "pxr/usd/sdf/primSpec.h"
#include "pxr/usd/sdf/reference.h"
#include "pxr/usd/usd/editContext.h"
#include "pxr/usd/usd/namespaceEditor.h"
#include "pxr/usd/usdGeom/xformCache.h"

namespace {

std::string badName(const std::string& name) {
    return SdfPath::IsValidIdentifier(name) ? "" :
        "“" + name + "” cannot be the name of a prim. Use letters, digits and _, and no digit at the start.";
}

SdfLayerHandleVector layersOf(const std::vector<std::string>& ids) {
    SdfLayerHandleVector out;
    for (const auto& id : ids) out.push_back(SdfLayer::Find(id));
    return out;
}

/// `path` relative to the file of a layer, the way that USD resolves it from there.
std::string relativeTo(const SdfLayerHandle& layer, const std::string& path) {
    if (path.empty() || path[0] != '/' || layer->IsAnonymous()) return path;
    const auto from = TfStringSplit(TfGetPathName(layer->GetIdentifier()), "/");
    const auto to = TfStringSplit(path, "/");
    size_t same = 0;
    while (same + 1 < from.size() && same + 1 < to.size() && from[same] == to[same]) ++same;
    if (same < 2) return path;   // nothing in common but the root
    std::string out = same + 1 == from.size() ? "./" : "";
    for (size_t i = same; i + 1 < from.size(); ++i) out += "../";
    return out + TfStringJoin(std::vector<std::string>(to.begin() + same, to.end()), "/");
}

template <class Arc>
void prepend(const SdfLayerHandle& layer, const SdfPath& prim, const TfToken& field, const Arc& arc) {
    using List = SdfListOp<Arc>;
    List list = layer->GetFieldAs<List>(prim, field);
    const SdfListOpType part = list.IsExplicit() ? SdfListOpTypeExplicit : SdfListOpTypePrepended;
    auto items = list.GetItems(part);
    items.erase(std::remove(items.begin(), items.end(), arc), items.end());
    items.insert(items.begin(), arc);
    list.SetItems(items, part);
    layer->SetField(prim, field, VtValue(list));
}

template <class Arc>
bool erase(const SdfLayerHandle& layer, const SdfPath& prim, const TfToken& field,
           const std::string& op, int index) {
    using List = SdfListOp<Arc>;
    static const std::map<std::string, SdfListOpType> parts = {
        {"explicit", SdfListOpTypeExplicit}, {"delete", SdfListOpTypeDeleted}, {"add", SdfListOpTypeAdded},
        {"prepend", SdfListOpTypePrepended}, {"append", SdfListOpTypeAppended}, {"reorder", SdfListOpTypeOrdered}};
    const auto part = parts.find(op);
    List list = layer->GetFieldAs<List>(prim, field);
    if (part == parts.end()) return false;
    auto items = list.GetItems(part->second);
    if (index < 0 || size_t(index) >= items.size()) return false;
    items.erase(items.begin() + index);
    list.SetItems(items, part->second);
    // An empty explicit list would also remove what weaker layers say.
    if (!list.HasKeys() || (list.IsExplicit() && items.empty())) layer->EraseField(prim, field);
    else layer->SetField(prim, field, VtValue(list));
    return true;
}

bool isPayload(const std::string& list) { return list == "payload"; }

void refer(const SdfLayerHandle& layer, const SdfPath& prim, const std::string& list,
           const std::string& asset, const SdfPath& target) {
    if (!layer->HasSpec(prim)) SdfJustCreatePrimInLayer(layer, prim);
    if (isPayload(list)) prepend(layer, prim, SdfFieldKeys->Payload, SdfPayload(asset, target));
    else prepend(layer, prim, SdfFieldKeys->References, SdfReference(asset, target));
}

/// A stage that a prim can be renamed in, with its old and new path there.
struct Home {
    UsdStageRefPtr stage;
    SdfPath from, to;
};
/// The open stage, and one of the layer that edits go to, if the prim comes from
/// there through a reference.
std::vector<Home> homesOf(const UsdPrim& prim, const SdfPath& to) {
    std::vector<Home> out = {{gStage, prim.GetPath(), to}};
    const SdfLayerHandle layer = targetLayer();
    if (gStage->HasLocalLayer(layer)) return out;
    for (const PcpNodeRef& node : prim.GetPrimIndex().GetNodeRange()) {
        if (!node.GetLayerStack()->HasLayer(layer) || !node.HasSpecs()) continue;
        const PcpMapExpression& map = node.GetMapToRoot();
        const SdfPath there = to.IsEmpty() ? to : map.MapTargetToSource(to).StripAllVariantSelections();
        const SdfPath from = node.GetPath().StripAllVariantSelections();
        // The prim that has the reference does not get its name from there.
        if (from.GetName() != prim.GetName() || (there.IsEmpty() && !to.IsEmpty())) break;
        out.push_back({UsdStage::Open(node.GetLayerStack()->GetIdentifier().rootLayer), from, there});
        break;
    }
    return out;
}

/// Which layer has the strongest spec that makes the prim more than an "over".
SdfLayerHandle definedIn(const UsdPrim& prim) {
    for (const auto& s : prim.GetPrimStack())
        if (SdfIsDefiningSpecifier(s->GetSpecifier())) return s->GetLayer();
    return {};
}

/// Renames a composed prim or moves it below another one. Deletes it if `to` is empty.
std::string moveComposed(const UsdPrim& prim, const SdfPath& to, UsdTimeCode time = UsdTimeCode::Default()) {
    const std::string old = prim.GetName().GetString();
    const bool isDelete = to.IsEmpty(), isMove = !isDelete && to.GetParentPath() != prim.GetPath().GetParentPath();
    const char* what = isDelete ? "deleted" : isMove ? "moved" : "renamed";
    if (prim.IsInstanceProxy() || prim.IsInPrototype())
        return fail("This prim is part of an instance. Edit it in a layer that it comes from.");
    if (isMove) {
        const UsdPrim parent = gStage->GetPrimAtPath(to.GetParentPath());
        if (!parent) return fail("There is no such prim to move it to.");
        if (to.HasPrefix(prim.GetPath())) return fail("A prim cannot go below itself.");
        if (parent.IsInstance() || parent.IsInstanceProxy())
            return fail(parent.GetName().GetString() + " is an instance. All of these share the same prims, so nothing can be added to only one.");
    }
    if (!isDelete && gStage->GetPrimAtPath(to))
        return fail("There already is a prim called " + to.GetName() + (isMove ? " there." : " here."));
    UsdNamespaceEditor::EditOptions options;
    options.allowRelocatesAuthoring = false;
    const auto homes = homesOf(prim, to);
    std::string why;
    for (const auto& [stage, from, there] : homes) {
        const UsdPrim here = stage ? stage->GetPrimAtPath(from) : UsdPrim();
        if (!here) continue;
        UsdNamespaceEditor editor(stage, options);
        if (stage != gStage) editor.AddDependentStage(gStage);
        if (isDelete) editor.DeletePrimAtPath(from);
        else editor.MovePrimAtPath(from, there);
        Complaints complaints;
        std::string no;
        if (!editor.CanApplyEdits(&no)) {
            why = no; // the last one is about the layer that edits go to
            complaints.take("");
            continue;
        }
        for (const auto& l : editor.GetLayersToEdit())
            if (isLocked(l)) return fail(l->GetDisplayName() + " is inside of a .usdz, so it cannot be changed.");
        UsdGeomXformCache xforms(time);
        const GfMatrix4d before = xforms.GetParentToWorldTransform(here);
        Transaction step(isDelete ? "Delete " + old
                         : isMove ? "Move " + old + " to " + (to.IsRootPrimPath() ? "the top" : to.GetParentPath().GetName())
                                  : "Rename " + old + " to " + to.GetName());
        if (!editor.ApplyEdits()) return fail(complaints.take("USD could not do this."));
        if (isMove) {
            xforms.Clear();
            const GfMatrix4d after = xforms.GetParentToWorldTransform(stage->GetPrimAtPath(there));
            if (std::abs(after.GetDeterminant3()) > 1e-30) keepInPlace(stage, there, before * after.GetInverse(), time);
        }
        Answer answer;
        answer.layers = step.layers();
        if (from.IsRootPrimPath())
            for (const auto& l : layersOf(answer.layers))
                if (l && l->GetDefaultPrim() == old) {
                    if (there.IsRootPrimPath()) l->SetDefaultPrim(there.GetNameToken());
                    else l->ClearDefaultPrim();
                }
        answer.layers = step.layers();
        step.commit();
        if (!isDelete) answer.prim = to.GetString();
        return done(answer);
    }
    const SdfLayerHandle from = definedIn(prim);
    if (from && !gStage->HasLocalLayer(from) && homes.size() < 2)
        return fail(old + " comes from " + from->GetDisplayName() + " through a reference, so it can only be " +
                    what + " in there.");
    // USD's reason, in words for those who do not know what it would take.
    if (why.empty() || why.find("relocates") != std::string::npos)
        return fail(old + " cannot be " + what + ", because a variant or a reference above it also says something about it.");
    return fail(why);
}

}  // namespace

std::string addPrim(const std::string& id, const std::string& parentPath, const std::string& name,
                    const std::string& type, const std::string& asset) {
    if (const std::string why = badName(name); !why.empty()) return fail(why);
    // USD takes any type, also those that no schema has.
    if (!type.empty() && !SdfPath::IsValidIdentifier(type))
        return fail("“" + type + "” cannot be a type. Use letters, digits and _, and no digit at the start.");
    const Place at(id, parentPath);
    if (id.empty() && SdfPath(parentPath).IsAbsoluteRootPath() && !gStage->HasLocalLayer(targetLayer()))
        return fail("Edits go to " + targetLayer()->GetDisplayName() +
                    ". The scene only references parts of it, so a prim at its top would not show up.");
    if (!at) return fail(at.why);
    if (at.prim && at.prim.IsInstance())
        return fail(at.prim.GetName().GetString() + " is an instance. All of these share the same prims, so nothing can be added to only one.");
    const SdfPrimSpecHandle parent = at.layer->GetPrimAtPath(at.path);
    if (!at.prim && !parent) return fail("The layer has no such prim.");

    auto isTaken = [&](const TfToken& n) {
        return (at.prim && gStage->GetPrimAtPath(at.prim.GetPath().AppendChild(n))) ||
               at.layer->HasSpec(at.path.AppendChild(n));
    };
    TfToken free(name);
    for (int n = 1; isTaken(free); ++n) free = TfToken(name + std::to_string(n));

    Complaints complaints;
    Transaction step("Add " + free.GetString());
    const SdfPath path = at.path.AppendChild(free);
    Answer answer;
    if (at.prim) {
        UsdEditContext context(gStage, at.target);
        answer.prim = at.prim.GetPath().AppendChild(free).GetString();
        if (!gStage->DefinePrim(SdfPath(answer.prim), TfToken(type)))
            return fail(complaints.take("USD could not add a prim here."));
    } else {
        SdfPrimSpec::New(parent, free, SdfSpecifierDef, type);
    }
    if (!asset.empty()) refer(at.layer, path, "references", relativeTo(at.layer, asset), SdfPath());
    if (!at.layer->HasSpec(path)) return fail(complaints.take("USD could not add a prim here."));
    step.commit();
    answer.spec = path.GetString();
    return done(answer);
}

std::string renamePrim(const std::string& id, const std::string& path, const std::string& name) {
    if (const std::string why = badName(name); !why.empty()) return fail(why);
    if (id.empty()) {
        const UsdPrim prim = gStage->GetPrimAtPath(SdfPath(path));
        return prim && !prim.IsPseudoRoot() ? moveComposed(prim, prim.GetPath().ReplaceName(TfToken(name))) : fail("There is no such prim.");
    }
    const Place at(id, path);
    if (!at) return fail(at.why);
    const SdfPrimSpecHandle spec = at.layer->GetPrimAtPath(at.path);
    if (!spec || !at.path.IsPrimPath()) return fail("The layer has no such prim.");
    // What nothing else depends on only has to change in here.
    const SdfPath to = at.path.ReplaceName(TfToken(name));
    if (at.layer->HasSpec(to)) return fail("There already is a prim called " + name + " here.");
    Complaints complaints;
    Transaction step("Rename " + spec->GetName() + " to " + name);
    SdfBatchNamespaceEdit edits;
    edits.Add(SdfNamespaceEdit::Rename(at.path, TfToken(name)));
    if (!at.layer->Apply(edits)) return fail(complaints.take("USD could not rename this."));
    step.commit();
    Answer answer;
    answer.spec = to.GetString();
    return done(answer);
}

std::string reparentPrim(const std::string& id, const std::string& path, const std::string& parent, double t) {
    if (id.empty()) {
        const UsdPrim prim = gStage->GetPrimAtPath(SdfPath(path));
        if (!prim || prim.IsPseudoRoot()) return fail("There is no such prim.");
        const SdfPath to = SdfPath(parent).AppendChild(prim.GetName());
        return to == prim.GetPath() ? fail("It already is there.") : moveComposed(prim, to, toTime(t));
    }
    const Place at(id, path);
    if (!at) return fail(at.why);
    const SdfPrimSpecHandle spec = at.layer->GetPrimAtPath(at.path);
    if (!spec || !at.path.IsPrimPath() || !at.layer->HasSpec(SdfPath(parent))) return fail("The layer has no such prim.");
    const SdfPath to = SdfPath(parent).AppendChild(at.path.GetNameToken());
    if (to.HasPrefix(at.path)) return fail(to == at.path ? "It already is there." : "A prim cannot go below itself.");
    if (at.layer->HasSpec(to)) return fail("There already is a prim called " + to.GetName() + " there.");
    Complaints complaints;
    Transaction step("Move " + spec->GetName() + " to " + (to.IsRootPrimPath() ? "the top" : to.GetParentPath().GetName()));
    SdfBatchNamespaceEdit edits;
    edits.Add(SdfNamespaceEdit(at.path, to));
    if (!at.layer->Apply(edits)) return fail(complaints.take("USD could not move this."));
    step.commit();
    Answer answer;
    answer.spec = to.GetString();
    return done(answer);
}

std::string deletePrim(const std::string& path) {
    const UsdPrim prim = gStage->GetPrimAtPath(SdfPath(path));
    if (!prim || prim.IsPseudoRoot()) return fail("There is no such prim.");
    return moveComposed(prim, SdfPath());
}

std::string removePrim(const std::string& id, const std::string& path) {
    const Place at(id, path);
    if (!at) return fail(at.why);
    const SdfPrimSpecHandle spec = at.layer->GetPrimAtPath(at.path);
    if (!spec || !at.path.IsPrimPath()) return fail("The layer has no such prim.");
    Complaints complaints;
    Transaction step("Remove " + spec->GetName() + " from " + at.layer->GetDisplayName());
    SdfBatchNamespaceEdit edits;
    edits.Add(SdfNamespaceEdit::Remove(at.path));
    if (!at.layer->Apply(edits)) return fail(complaints.take("USD could not remove this."));
    step.commit();
    return done();
}

std::string addReference(const std::string& id, const std::string& path, const std::string& list,
                         const std::string& asset, const std::string& target) {
    const Place at(id, path);
    if (!at) return fail(at.why);
    if (at.path.IsAbsoluteRootPath()) return fail("Only prims can reference something.");
    std::string why;
    if (!target.empty() && !SdfPath::IsValidPathString(target, &why)) return fail("“" + target + "” is not the path of a prim.");
    const SdfPath to = target.empty() ? SdfPath() : SdfPath(target);
    if (!to.IsEmpty() && !(to.IsAbsolutePath() && to.IsPrimPath()))
        return fail("“" + target + "” is not the path of a prim. It has to look like /World/Tree.");
    const std::string file = relativeTo(at.layer, asset);
    if (file.empty() && to.IsEmpty()) return fail("Choose a file, or a prim of this layer.");
    if (file.empty() || asset == at.layer->GetIdentifier())
        if (at.path.HasPrefix(to.IsEmpty() ? SdfPath("/" + at.layer->GetDefaultPrim().GetString()) : to))
            return fail("A prim cannot reference itself or something above it.");
    Complaints complaints;
    Transaction step(std::string(isPayload(list) ? "Add a payload to " : "Add a reference to ") + at.path.GetName());
    refer(at.layer, at.path, list, file, to);
    if (!complaints.mark.IsClean()) return fail(complaints.take(""));
    step.commit();
    Answer answer;
    answer.value = "@" + file + "@" + (to.IsEmpty() ? "" : "<" + to.GetString() + ">");
    return done(answer);
}

std::string removeReference(const std::string& id, const std::string& path, const std::string& list,
                            const std::string& op, int index) {
    const Place at(id, path);
    if (!at) return fail(at.why);
    Transaction step(std::string(isPayload(list) ? "Remove a payload from " : "Remove a reference from ") + at.path.GetName());
    if (!(isPayload(list) ? erase<SdfPayload>(at.layer, at.path, SdfFieldKeys->Payload, op, index)
                          : erase<SdfReference>(at.layer, at.path, SdfFieldKeys->References, op, index)))
        return fail("The layer has no such reference.");
    step.commit();
    return done();
}
