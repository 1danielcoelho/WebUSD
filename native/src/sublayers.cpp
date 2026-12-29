#include "sublayers.h"
#include "history.h"
#include "place.h"

#include "pxr/base/tf/pathUtils.h"
#include "pxr/usd/sdf/changeBlock.h"
#include "pxr/usd/sdf/layerUtils.h"

#include <algorithm>
#include <functional>
#include <set>

static std::set<std::string> gNew;

void noteNew(const std::string& id) { gNew.insert(id); }
void noteHasFile(const std::string& id) { gNew.erase(id); }
void forgetNewLayers() { gNew.clear(); }

static bool isUsed(const SdfLayerHandle& layer) {
    const auto used = gStage->GetUsedLayers();
    return std::find(used.begin(), used.end(), layer) != used.end() || gStage->IsLayerMuted(layer->GetIdentifier());
}
bool isAbandoned(const SdfLayerHandle& layer) { return gNew.count(layer->GetIdentifier()) && !isUsed(layer); }

std::vector<std::string> newLayers() {
    std::vector<std::string> out;
    for (const std::string& id : gNew)
        if (const SdfLayerHandle l = SdfLayer::Find(id); l && isUsed(l)) out.push_back(id);
    return out;
}

namespace {

/// A list of sublayers that can be changed.
struct List {
    SdfLayerHandle layer;
    std::string why;

    explicit List(const std::string& id) : layer(SdfLayer::Find(id)) {
        if (!layer) why = "That layer is not loaded.";
        else if (isLocked(layer)) why = "Layers inside of a .usdz cannot be edited.";
    }
    std::vector<std::string> paths() const { return layer->GetSubLayerPaths(); }
    std::string idAt(size_t i) const { return SdfComputeAssetPathRelativeToLayer(layer, paths()[i]); }
    bool has(int i) const { return i >= 0 && size_t(i) < paths().size(); }
    bool hasLayer(const std::string& id) const {
        for (size_t i = 0; i < paths().size(); ++i) if (idAt(i) == id) return true;
        return false;
    }
    std::string name() const { return layer->IsAnonymous() ? "the session layer" : layer->GetDisplayName(); }
    void insert(const std::string& id, int at, const SdfLayerOffset& offset = SdfLayerOffset()) const {
        at = std::clamp(at, 0, (int)paths().size());
        layer->InsertSubLayerPath(relativeTo(layer, id), at);
        if (!offset.IsIdentity()) layer->SetSubLayerOffset(offset, at);
    }
};

/// Whether `id` is `layer` itself, or somewhere below it.
bool contains(const SdfLayerHandle& layer, const std::string& id) {
    std::set<std::string> seen;
    std::function<bool(const SdfLayerHandle&)> look = [&](const SdfLayerHandle& l) {
        if (!l || !seen.insert(l->GetIdentifier()).second) return false;
        if (l->GetIdentifier() == id) return true;
        for (const std::string& path : std::vector<std::string>(l->GetSubLayerPaths()))
            if (look(SdfLayer::Find(SdfComputeAssetPathRelativeToLayer(l, path)))) return true;
        return false;
    };
    return look(layer);
}

std::string add(const List& list, int index, const std::string& id) {
    if (contains(SdfLayer::Find(id), list.layer->GetIdentifier()))
        return fail("A layer cannot be a sublayer of itself.");
    if (list.hasLayer(id)) return fail(TfGetBaseName(id) + " already is a sublayer of " + list.name() + ".");
    list.insert(id, index);
    return "";
}

std::string finish(Transaction& step, const std::string& value = "") {
    Answer answer;
    answer.layers = step.layers();
    answer.value = value;
    step.commit();
    checkTarget();
    return done(answer);
}

}  // namespace

std::string addSublayer(const std::string& parent, int index, const std::string& path) {
    const List list(parent);
    if (!list.why.empty()) return fail(list.why);
    Complaints complaints;
    Transaction step("Add sublayer " + TfGetBaseName(path) + " to " + list.name());
    if (const std::string why = add(list, index, path); !why.empty()) return why;
    return finish(step);
}

std::string newSublayer(const std::string& parent, int index, const std::string& path) {
    const List list(parent);
    if (!list.why.empty()) return fail(list.why);
    Complaints complaints;
    Transaction step("New layer " + TfGetBaseName(path));
    SdfLayerRefPtr layer = SdfLayer::Find(path);
    // One that was made here before and is gone since then, such as after an undo.
    if (layer && !isAbandoned(layer)) return fail("There already is a layer called " + layer->GetDisplayName() + ".");
    if (layer) layer->Clear();
    else layer = SdfLayer::CreateNew(path);
    if (!layer) return fail(complaints.take("USD could not make this layer."));
    // Without these, USD would take other times and units for the ones that are meant.
    const SdfLayerHandle root = gStage->GetRootLayer();
    for (const char* name : {"upAxis", "metersPerUnit", "timeCodesPerSecond", "framesPerSecond"}) {
        const VtValue v = root->GetField(SdfPath::AbsoluteRootPath(), TfToken(name));
        if (!v.IsEmpty()) layer->SetField(SdfPath::AbsoluteRootPath(), TfToken(name), v);
    }
    if (const std::string why = add(list, index, layer->GetIdentifier()); !why.empty()) return why;
    noteNew(layer->GetIdentifier());
    return finish(step, layer->GetIdentifier());
}

std::string removeSublayer(const std::string& parent, int index) {
    const List list(parent);
    if (!list.why.empty()) return fail(list.why);
    if (!list.has(index)) return fail("The layer has no such sublayer.");
    Transaction step("Remove sublayer " + TfGetBaseName(list.idAt(index)) + " from " + list.name());
    list.layer->RemoveSubLayerPath(index);
    return finish(step);
}

std::string swapSublayer(const std::string& parent, int index, const std::string& path) {
    const List list(parent);
    if (!list.why.empty()) return fail(list.why);
    if (!list.has(index)) return fail("The layer has no such sublayer.");
    if (contains(SdfLayer::Find(path), parent)) return fail("A layer cannot be a sublayer of itself.");
    if (list.hasLayer(path)) return fail(TfGetBaseName(path) + " already is a sublayer of " + list.name() + ".");
    Transaction step("Use " + TfGetBaseName(path) + " instead of " + TfGetBaseName(list.idAt(index)));
    const SdfLayerOffset offset = list.layer->GetSubLayerOffset(index);
    {
        SdfChangeBlock block;
        list.layer->RemoveSubLayerPath(index);
        list.insert(path, index, offset);
    }
    return finish(step);
}

std::string moveSublayer(const std::string& from, int index, const std::string& to, int at) {
    const List a(from), b(to);
    if (!a.why.empty() || !b.why.empty()) return fail(a.why.empty() ? b.why : a.why);
    if (!a.has(index)) return fail("The layer has no such sublayer.");
    const std::string id = a.idAt(index), path = a.paths()[index], name = TfGetBaseName(id);
    const SdfLayerOffset offset = a.layer->GetSubLayerOffset(index);
    const bool isSame = a.layer == b.layer;
    if (!isSame && contains(SdfLayer::Find(id), to)) return fail("A layer cannot go below itself.");
    if (!isSame && b.hasLayer(id)) return fail(name + " already is a sublayer of " + b.name() + ".");
    if (isSame && at > index) --at;
    Transaction step(isSame ? "Make " + name + (at < index ? " stronger" : " weaker") : "Move " + name + " to " + b.name());
    if (isSame && at == index) return done();
    {
        SdfChangeBlock block;
        a.layer->RemoveSubLayerPath(index);
        if (isSame) {
            a.layer->InsertSubLayerPath(path, at);
            a.layer->SetSubLayerOffset(offset, at);
        } else b.insert(id, at, offset);
    }
    return finish(step);
}

std::string setSublayerOffset(const std::string& parent, int index, double offset, double scale) {
    const List list(parent);
    if (!list.why.empty()) return fail(list.why);
    if (!list.has(index)) return fail("The layer has no such sublayer.");
    if (!std::isfinite(offset) || !std::isfinite(scale) || scale <= 0) return fail("The scale has to be more than 0.");
    Transaction step("Set the times of " + TfGetBaseName(list.idAt(index)));
    list.layer->SetSubLayerOffset(SdfLayerOffset(offset, scale), index);
    return finish(step);
}
