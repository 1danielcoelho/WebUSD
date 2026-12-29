#include "history.h"
#include "sublayers.h"

#include "pxr/usd/sdf/abstractData.h"
#include "pxr/usd/sdf/changeBlock.h"
#include "pxr/usd/sdf/layerStateDelegate.h"
#include "pxr/usd/sdf/schema.h"

#include <algorithm>
#include <functional>
#include <limits>
#include <map>
#include <optional>
#include <set>
#include <tuple>

namespace {

using Delegate = SdfLayerStateDelegateBase;

/// Names a field, or a single key of the time samples.
using Field = std::tuple<SdfLayerHandle, SdfPath, TfToken, double>;
constexpr double kWhole = std::numeric_limits<double>::infinity();

/// Takes back one change to a layer.
struct Inverse {
    SdfLayerHandle layer;
    std::function<void(Delegate&)> run;
    /// What it sets back, or nothing if it changes which specs there are.
    std::optional<Field> field;
};
struct Step {
    int id = 0;
    int gesture = 0;
    std::string label;
    std::vector<Inverse> inverses;     // in the order of the changes
    std::set<SdfLayerRefPtr> layers;   // also keeps these from being dropped

    /// Fields noted since the last change to the specs. Only the first old value
    /// of each matters, so that a long drag does not pile them up.
    std::set<Field> noted;

    void add(const Inverse& i) {
        if (!i.field) noted.clear();
        else if (!noted.insert(*i.field).second) return;
        inverses.push_back(i);
        layers.insert(SdfLayerRefPtr(i.layer));
    }
};

std::vector<Step> gDone, gUndone;
int gNextId = 1;
/// For each saved layer, the last step that is in the file.
std::map<std::string, int> gSaved;
/// The step being recorded. Changes are not recorded without one.
Step* gStep = nullptr;

/// Notes the inverse of each change to its layer.
class Recorder final : public SdfSimpleLayerStateDelegate {
    bool _dirty = false;
    bool _IsDirty() override { return _dirty; }
    void _MarkCurrentStateAsClean() override { _dirty = false; }
    void _MarkCurrentStateAsDirty() override { _dirty = true; }
    void _OnSetLayer(const SdfLayerHandle&) override {}

    /// Whether to note a change. All of them make the layer dirty.
    bool isRecording() { _dirty = true; return gStep; }
    bool isNews(const Field& f) { return isRecording() && !gStep->noted.count(f); }
    void note(std::function<void(Delegate&)> run, std::optional<Field> field = {}) {
        gStep->add({_GetLayer(), std::move(run), std::move(field)});
    }

    void field(const SdfPath& path, const TfToken& name) {
        const Field key{_GetLayer(), path, name, kWhole};
        if (!isNews(key)) return;
        note([=, old = _GetLayer()->GetField(path, name)](Delegate& d) {
            d.SetField(path, name, old);
        }, key);
    }
    void _OnSetField(const SdfPath& p, const TfToken& f, const VtValue&) override { field(p, f); }
    void _OnSetField(const SdfPath& p, const TfToken& f,
                     const SdfAbstractDataConstValue&) override { field(p, f); }
    void _OnSetFieldDictValueByKey(const SdfPath& p, const TfToken& f, const TfToken&,
                                   const VtValue&) override { field(p, f); }
    void _OnSetFieldDictValueByKey(const SdfPath& p, const TfToken& f, const TfToken&,
                                   const SdfAbstractDataConstValue&) override { field(p, f); }

    void sample(const SdfPath& path, double time) {
        // The first key of an attribute brings the field with it.
        if (!_GetLayer()->HasField(path, SdfFieldKeys->TimeSamples))
            return field(path, SdfFieldKeys->TimeSamples);
        const Field key{_GetLayer(), path, SdfFieldKeys->TimeSamples, time};
        if (!isNews(key)) return;
        VtValue old;
        _GetLayer()->QueryTimeSample(path, time, &old);
        note([=](Delegate& d) { d.SetTimeSample(path, time, old); }, key);
    }
    void _OnSetTimeSample(const SdfPath& p, double t, const VtValue&) override { sample(p, t); }
    void _OnSetTimeSample(const SdfPath& p, double t,
                          const SdfAbstractDataConstValue&) override { sample(p, t); }

    void _OnCreateSpec(const SdfPath& path, SdfSpecType, bool inert) override {
        if (!isRecording()) return;
        note([=](Delegate& d) { d.DeleteSpec(path, inert); });
    }
    void _OnDeleteSpec(const SdfPath& path, bool inert) override {
        if (!isRecording()) return;
        struct Spec {
            SdfPath path;
            SdfSpecType type;
            std::vector<std::pair<TfToken, VtValue>> fields;
        };
        std::vector<Spec> specs;
        const SdfLayerHandle layer = _GetLayer();
        layer->Traverse(path, [&](const SdfPath& p) {
            Spec s{p, layer->GetSpecType(p), {}};
            for (const TfToken& f : layer->ListFields(p)) s.fields.emplace_back(f, layer->GetField(p, f));
            specs.push_back(std::move(s));
        });
        note([=, specs = std::move(specs)](Delegate& d) {
            // Traverse() gives the children first.
            for (auto s = specs.rbegin(); s != specs.rend(); ++s) {
                d.CreateSpec(s->path, s->type, inert);
                for (const auto& [f, v] : s->fields) d.SetField(s->path, f, v);
            }
        });
    }
    void _OnMoveSpec(const SdfPath& from, const SdfPath& to) override {
        if (!isRecording()) return;
        note([=](Delegate& d) { d.MoveSpec(to, from); });
    }

    template <class T> void push(const SdfPath& parent, const TfToken& field, const T& value) {
        if (!isRecording()) return;
        note([=](Delegate& d) { d.PopChild(parent, field, value); });
    }
    template <class T> void pop(const SdfPath& parent, const TfToken& field, const T& value) {
        if (!isRecording()) return;
        note([=](Delegate& d) { d.PushChild(parent, field, value); });
    }
    void _OnPushChild(const SdfPath& p, const TfToken& f, const TfToken& v) override { push(p, f, v); }
    void _OnPushChild(const SdfPath& p, const TfToken& f, const SdfPath& v) override { push(p, f, v); }
    void _OnPopChild(const SdfPath& p, const TfToken& f, const TfToken& v) override { pop(p, f, v); }
    void _OnPopChild(const SdfPath& p, const TfToken& f, const SdfPath& v) override { pop(p, f, v); }
};

/// Takes the changes of a step back. They are recorded in turn if gStep is set.
void revert(const Step& step) {
    SdfChangeBlock block;
    for (auto i = step.inverses.rbegin(); i != step.inverses.rend(); ++i)
        if (i->layer) i->run(*get_pointer(i->layer->GetStateDelegate()));
}

bool move(std::vector<Step>& from, std::vector<Step>& to) {
    if (from.empty()) return false;
    const Step step = std::move(from.back());
    from.pop_back();
    Step back;
    back.id = step.id;
    back.label = step.label;
    gStep = &back;
    revert(step);
    gStep = nullptr;
    back.noted.clear();
    to.push_back(std::move(back));
    return true;
}

int lastStepIn(const std::string& layerId) {
    for (auto s = gDone.rbegin(); s != gDone.rend(); ++s)
        for (const auto& l : s->layers) if (l->GetIdentifier() == layerId) return s->id;
    return 0;
}

Step gCurrent;

/// More would only slow down the page. Older ones can still be undone.
constexpr size_t kListed = 300;

void writeStep(Json& j, const Step& s, bool isUndone) {
    j.beginObj().kv("id", s.id).kv("label", s.label).key("layers").beginArr();
    for (const auto& l : s.layers) j.val(l->GetIdentifier());
    j.endArr();
    if (isUndone) j.kv("undone", true);
    j.key("saved").beginArr();
    for (const auto& [layer, id] : gSaved) if (id == s.id) j.val(layer);
    j.endArr().endObj();
}
}  // namespace

/// What each new layer gets for a delegate. The linker puts this in the place of
/// SdfSimpleLayerStateDelegate::New() (CMakeLists.txt), so that also the layers that a
/// script opens are recorded, from their first change on.
extern "C" SdfSimpleLayerStateDelegateRefPtr
__wrap__ZN35pxrInternal_v0_26_11__pxrReserved__27SdfSimpleLayerStateDelegate3NewEv() {
    return TfCreateRefPtr(new Recorder);
}

Transaction::Transaction(const std::string& label, int gesture) : _gesture(gesture) {
    gCurrent = Step();
    gCurrent.label = label;
    gCurrent.gesture = _gesture;
    gStep = &gCurrent;
}

Transaction::~Transaction() {
    gStep = nullptr;
    if (!_done) revert(gCurrent);
    gCurrent = Step();
}

void Transaction::settle() {
    // Layers that only served to work something out are gone once nobody else has them.
    // Python makes it impossible to tell from their reference count, so let go and see.
    std::vector<SdfLayerHandle> scratch;
    for (const auto& l : gCurrent.layers) if (l->IsAnonymous()) scratch.emplace_back(l);
    for (const SdfLayerHandle& l : scratch) {
        gCurrent.layers.erase(SdfLayerRefPtr(l));
        if (l) gCurrent.layers.insert(SdfLayerRefPtr(l));
    }
    // USD reads the definitions of its schemas once it needs them, which can be right now.
    if (!scratch.empty() && gStage) {
        const auto used = gStage->GetUsedLayers();
        for (const SdfLayerHandle& l : scratch) {
            if (!l || !l->GetDisplayName().empty() || std::find(used.begin(), used.end(), l) != used.end()) continue;
            std::erase_if(gCurrent.inverses, [&](const Inverse& i) { return i.layer == l; });
            gCurrent.layers.erase(SdfLayerRefPtr(l));
        }
    }
    if (!scratch.empty()) std::erase_if(gCurrent.inverses, [](const Inverse& i) { return !i.layer; });
}

void Transaction::commit() {
    _done = true;
    gStep = nullptr;
    settle();
    if (gCurrent.inverses.empty()) return;
    gUndone.clear();
    gCurrent.id = gNextId++;
    if (_gesture && !gDone.empty() && gDone.back().gesture == _gesture) {
        Step& last = gDone.back();
        last.id = gCurrent.id;
        for (const Inverse& i : gCurrent.inverses) last.add(i);
        return;
    }
    gDone.push_back(std::move(gCurrent));
}

std::vector<std::string> Transaction::layers() {
    settle();
    std::vector<std::string> out;
    for (const auto& l : gCurrent.layers) out.push_back(l->GetIdentifier());
    return out;
}

bool jumpToStep(int id) {
    auto has = [&](const std::vector<Step>& steps) {
        return std::any_of(steps.begin(), steps.end(), [&](const Step& s) { return s.id == id; });
    };
    if (has(gUndone)) {
        while (gDone.empty() || gDone.back().id != id) redoStep();
        return true;
    }
    if (id && !has(gDone)) return false;
    while (!gDone.empty() && gDone.back().id != id) undoStep();
    return true;
}

bool undoStep() { return move(gDone, gUndone); }
bool redoStep() { return move(gUndone, gDone); }

void clearHistory() {
    gDone.clear();
    gUndone.clear();
    gSaved.clear();
}

void noteSaved(const std::string& id) { gSaved[id] = lastStepIn(id); }

void writeHistory(Json& j) {
    j.kv("undo", gDone.empty() ? std::string() : gDone.back().label);
    j.kv("redo", gUndone.empty() ? std::string() : gUndone.back().label);
    j.key("steps").beginArr();
    for (size_t i = gDone.size() - std::min(gDone.size(), kListed); i < gDone.size(); ++i)
        writeStep(j, gDone[i], false);
    for (size_t i = 0; i < std::min(gUndone.size(), kListed); ++i)
        writeStep(j, gUndone[gUndone.size() - 1 - i], true);
    j.endArr();
    std::set<std::string> edited;
    for (const auto* list : {&gDone, &gUndone})
        for (const Step& s : *list)
            for (const auto& l : s.layers) if (!l->IsAnonymous() && !isAbandoned(l)) edited.insert(l->GetIdentifier());
    const std::vector<std::string> without = newLayers();
    std::set<std::string> unsaved(without.begin(), without.end());
    j.key("unsaved").beginArr();
    for (const std::string& id : edited) {
        const auto saved = gSaved.find(id);
        if (lastStepIn(id) != (saved == gSaved.end() ? 0 : saved->second)) unsaved.insert(id);
    }
    for (const std::string& id : unsaved) j.val(id);
    j.endArr();
}
