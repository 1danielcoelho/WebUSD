#include "transform.h"
#include "history.h"
#include "place.h"

#include "pxr/base/gf/math.h"
#include "pxr/base/gf/matrix3d.h"
#include "pxr/base/gf/matrix4d.h"
#include "pxr/base/gf/quatd.h"
#include "pxr/base/gf/quatf.h"
#include "pxr/base/gf/quath.h"
#include "pxr/base/gf/rotation.h"
#include "pxr/base/gf/vec3d.h"
#include "pxr/base/tf/stringUtils.h"
#include "pxr/usd/sdf/primSpec.h"
#include "pxr/usd/sdf/propertySpec.h"
#include "pxr/usd/usd/editContext.h"
#include "pxr/usd/usdGeom/xformCache.h"
#include "pxr/usd/usdGeom/xformOp.h"
#include "pxr/usd/usdGeom/xformable.h"

#include <algorithm>
#include <optional>

namespace {

using Op = UsdGeomXformOp;
using Ops = std::vector<Op>;

struct Tool {
    const char* name;
    const char* label;
    Op::Type type;              // of an op to add
    Op::Precision precision;
    bool (*fits)(Op::Type);     // whether an op that is there will do
};
const Tool kTools[] = {
    {"move", "Move ", Op::TypeTranslate, Op::PrecisionDouble,
     [](Op::Type t) { return t == Op::TypeTranslate; }},
    {"rotate", "Rotate ", Op::TypeRotateXYZ, Op::PrecisionFloat,
     [](Op::Type t) { return Op::TypeRotateXYZ <= t && t <= Op::TypeOrient; }},
    {"scale", "Scale ", Op::TypeScale, Op::PrecisionFloat,
     [](Op::Type t) { return t == Op::TypeScale; }}};
const Tool& kMove = kTools[0];
const Tool& kRotate = kTools[1];
const Tool& kScale = kTools[2];

/// What a tool changes, and how that relates to the stage.
struct Plan {
    TfToken op;             // the name of its attribute
    Op::Type type;
    bool isNew = false;
    size_t index = 0;       // in the list of ops, if it is new
    VtValue value;
    GfMatrix4d outer;       // from right outside of the op to the stage
};

bool isTranslate(const Op& op) { return Op::TypeTranslateX <= op.GetOpType() && op.GetOpType() <= Op::TypeTranslate; }
bool isRotation(const Op& op) { return Op::TypeRotateX <= op.GetOpType() && op.GetOpType() <= Op::TypeOrient; }

/// The op that a tool should change, or null.
const Op* choose(const Ops& ops, const Tool& tool) {
    // A pivot is a translate that a later op takes back. It moves nothing.
    auto isPaired = [&](const Op& op) {
        return std::any_of(ops.begin(), ops.end(), [&](const Op& o) {
            return o.IsInverseOp() != op.IsInverseOp() && o.GetName() == op.GetName();
        });
    };
    const Op* best = nullptr;
    auto rank = [&](const Op& op) {
        if (op.IsInverseOp() || isPaired(op)) return 0;
        if (tool.fits(op.GetOpType())) return op.GetOpName().GetString().find(':', 8) == std::string::npos ? 3 : 2;
        return op.GetOpType() == Op::TypeTransform ? 1 : 0;
    };
    for (const Op& op : ops)
        if (rank(op) > (best ? rank(*best) : 0)) best = &op;
    return best;
}

/// Where a new op goes. The outermost op comes first.
size_t placeFor(const Ops& ops, const Tool& tool) {
    if (tool.type == Op::TypeTranslate) return 0;
    if (tool.type == Op::TypeScale) {
        size_t i = ops.size();
        while (i && ops[i - 1].IsInverseOp()) --i;
        return i;
    }
    for (size_t i = 0; i < ops.size(); ++i)
        if (isRotation(ops[i]) && !ops[i].IsInverseOp()) return i;
    size_t i = 0;
    while (i < ops.size() && isTranslate(ops[i]) && !ops[i].IsInverseOp()) ++i;
    return i;
}

Plan planFor(const UsdGeomXformable& prim, const Tool& tool, UsdTimeCode time) {
    bool resets = false;
    const Ops ops = prim.GetOrderedXformOps(&resets);
    Plan plan;
    if (const Op* op = choose(ops, tool)) {
        plan.op = op->GetName();
        plan.type = op->GetOpType();
        plan.index = op - ops.data();
        op->GetAttr().Get(&plan.value, time);
        if (plan.value.IsEmpty()) plan.value = op->GetAttr().GetTypeName().GetDefaultValue();
    } else {
        plan.isNew = true;
        plan.type = tool.type;
        plan.index = placeFor(ops, tool);
        plan.value = tool.type == Op::TypeTranslate ? VtValue(GfVec3d(0))
                   : tool.type == Op::TypeScale ? VtValue(GfVec3f(1)) : VtValue(GfVec3f(0));
        // The usual name, unless something else in the list already has it.
        auto taken = [&](const TfToken& n) {
            return std::any_of(ops.begin(), ops.end(), [&](const Op& o) { return o.GetName() == n; });
        };
        plan.op = Op::GetOpName(tool.type);
        for (int n = 1; taken(plan.op); ++n)
            plan.op = Op::GetOpName(tool.type, TfToken("offset" + std::to_string(n)));
    }
    plan.outer.SetIdentity();
    for (size_t i = 0; i < plan.index; ++i) plan.outer = ops[i].GetOpTransform(time) * plan.outer;
    if (!resets) plan.outer *= UsdGeomXformCache(time).GetParentToWorldTransform(prim.GetPrim());
    return plan;
}

template <class T> T as(const VtValue& v, T fallback = T()) {
    const VtValue cast = VtValue::Cast<T>(v);
    return cast.IsEmpty() ? fallback : cast.UncheckedGet<T>();
}

/// The space whose origin a tool turns and scales around.
GfMatrix4d frameOf(const Plan& plan) {
    return plan.type == Op::TypeTransform ? as(plan.value, GfMatrix4d(1)) * plan.outer : plan.outer;
}

bool isFlat(const GfMatrix4d& m) { return std::abs(m.GetDeterminant3()) < 1e-30; }

double roundTo(double v, double step) {
    // Dividing by a power of ten gives the double that prints as few digits.
    const double p = std::round(-std::log10(step));
    return p >= 0 ? std::round(v * std::pow(10, p)) / std::pow(10, p)
                  : std::round(v * std::pow(10, p)) * std::pow(10, -p);
}
double powerBelow(double x) { return std::pow(10, std::floor(std::log10(std::max(x, 1e-12)) + 1e-9)); }
/// Rounds, but leaves alone what did not really change.
double settle(double v, double old, double step) {
    return std::abs(v - old) < step / 2 ? old : roundTo(v, step);
}

/// The axes of an op like rotateXYZ, in the order in which it applies them.
GfVec3i axesOf(Op::Type t) {
    switch (t) {
        case Op::TypeRotateXZY: return {0, 2, 1};
        case Op::TypeRotateYXZ: return {1, 0, 2};
        case Op::TypeRotateYZX: return {1, 2, 0};
        case Op::TypeRotateZXY: return {2, 0, 1};
        case Op::TypeRotateZYX: return {2, 1, 0};
        default: return {0, 1, 2};
    }
}

/// The angles that make up a rotation, as close as possible to the `last` ones.
GfVec3d anglesOf(const GfRotation& rotation, Op::Type type, const GfVec3d& last) {
    const GfVec3i axis = axesOf(type);
    const GfVec3d a = rotation.Decompose(GfVec3d::Axis(axis[2]), GfVec3d::Axis(axis[1]), GfVec3d::Axis(axis[0]));
    // Each rotation can be written in two ways, and with any number of full turns.
    GfVec3d best;
    double least = HUGE_VAL;
    for (const GfVec3d& way : {GfVec3d(a[2], a[1], a[0]), GfVec3d(a[2] + 180, 180 - a[1], a[0] + 180)}) {
        GfVec3d v;
        double off = 0;
        for (int i = 0; i < 3; ++i) {
            const double old = last[axis[i]];
            v[axis[i]] = way[i] + 360 * std::round((old - way[i]) / 360);
            off += std::abs(v[axis[i]] - old);
        }
        if (off < least) { least = off; best = v; }
    }
    return best;
}

/// A drag of one of the tools.
struct Grab {
    int gesture = 0;
    std::string prim, tool;
    Plan plan;
    VtValue last;
};
Grab gGrab;

/// The value of the op after the tool did its part.
VtValue applied(const Tool& tool, const Grab& grab, const std::vector<double>& by, double step) {
    const Plan& plan = grab.plan;
    const GfVec3d v(by[0], by[1], by[2]);
    const bool isMatrix = plan.type == Op::TypeTransform;
    GfMatrix4d m = isMatrix ? as(plan.value, GfMatrix4d(1)) : GfMatrix4d(1);
    if (&tool == &kMove) {
        const GfVec3d old = isMatrix ? m.ExtractTranslation() : as<GfVec3d>(plan.value);
        GfVec3d now = old + plan.outer.GetInverse().TransformDir(v);
        for (int i = 0; i < 3; ++i)
            now[i] = settle(now[i], old[i], powerBelow(step / std::max(plan.outer.GetRow3(i).GetLength(), 1e-12)));
        return isMatrix ? VtValue(m.SetTranslateOnly(now)) : VtValue(now);
    }
    if (&tool == &kRotate) {
        GfMatrix3d outer = plan.outer.ExtractRotationMatrix();
        outer.Orthonormalize(false);
        const GfMatrix3d turn = outer * GfMatrix3d(GfRotation(v, by[3])) * outer.GetTranspose();
        if (isMatrix) {
            const GfMatrix3d now = m.ExtractRotationMatrix() * turn;
            return VtValue(GfMatrix4d(now, m.ExtractTranslation()));
        }
        const GfMatrix3d old = Op::GetOpTransform(plan.type, plan.value).ExtractRotationMatrix();
        const GfRotation now = (old * turn).GetOrthonormalized(false).ExtractRotation();
        if (plan.type == Op::TypeOrient) return VtValue(now.GetQuat());
        const GfVec3d last = as<GfVec3d>(grab.last), before = as<GfVec3d>(plan.value);
        GfVec3d angles = anglesOf(now, plan.type, last);
        for (int i = 0; i < 3; ++i) angles[i] = settle(angles[i], before[i], 0.01);
        return VtValue(angles);
    }
    if (isMatrix) {
        for (int i = 0; i < 3; ++i) m.SetRow3(i, m.GetRow3(i) * by[i]);
        return VtValue(m);
    }
    const GfVec3d old = as(plan.value, GfVec3d(1));
    GfVec3d now;
    for (int i = 0; i < 3; ++i)
        now[i] = by[i] == 1 ? old[i] : roundTo(old[i] * by[i], powerBelow(std::abs(old[i] * by[i])) / 1000);
    return VtValue(now);
}

/// USD cannot cast from one kind of quaternion to another.
VtValue castTo(const VtValue& v, const VtValue& like) {
    if (v.IsHolding<GfQuatd>()) {
        if (like.IsHolding<GfQuatf>()) return VtValue(GfQuatf(v.UncheckedGet<GfQuatd>()));
        if (like.IsHolding<GfQuath>()) return VtValue(GfQuath(v.UncheckedGet<GfQuatd>()));
    }
    return VtValue::CastToTypeOf(v, like);
}

void writeMatrix(Json& j, const GfMatrix4d& m) {
    j.beginArr();
    for (int i = 0; i < 16; ++i) j.val(m.GetArray()[i]);
    j.endArr();
}

/// Why a prim cannot be moved, or "".
std::string lockOf(const UsdPrim& prim) {
    UsdEditTarget target;
    const std::string why = editTargetFor(prim, &target);
    if (!why.empty()) return why;
    if (!prim.IsA<UsdGeomXformable>())
        return "A " + (prim.GetTypeName().IsEmpty() ? "prim without a type" : prim.GetTypeName().GetString()) +
               " has no position, so it cannot be moved.";
    return "";
}

}  // namespace

std::string gizmoInfo(const std::string& path, double t) {
    const UsdPrim prim = gStage->GetPrimAtPath(SdfPath(path));
    if (!prim || prim.IsPseudoRoot()) return "null";
    Json j;
    j.beginObj();
    std::string locked = lockOf(prim);
    if (locked.empty()) {
        const UsdGeomXformable xform(prim);
        const GfMatrix4d world = UsdGeomXformCache(toTime(t)).GetLocalToWorldTransform(prim);
        const GfRotation axes = world.RemoveScaleShear().ExtractRotation();
        const GfMatrix4d turn = frameOf(planFor(xform, kRotate, toTime(t)));
        const GfMatrix4d scale = frameOf(planFor(xform, kScale, toTime(t)));
        if (isFlat(turn) || isFlat(scale)) locked = "Something above this prim is scaled to zero.";
        else {
            j.key("axes");
            writeMatrix(j, GfMatrix4d(axes, GfVec3d(0)));
            j.key("scale");
            writeMatrix(j, scale);
            const GfVec3d pivot = turn.ExtractTranslation();
            j.key("pivot").beginArr().val(pivot[0]).val(pivot[1]).val(pivot[2]).endArr();
        }
    }
    if (!locked.empty()) j.kv("locked", locked);
    return j.endObj().out;
}

std::string transformPrim(const std::string& path, const std::string& name,
                          const std::vector<double>& by, double step, double t, int gesture) {
    const Tool* tool = std::find_if(std::begin(kTools), std::end(kTools),
                                    [&](const Tool& k) { return k.name == name; });
    if (tool == std::end(kTools) || by.size() != (tool == &kRotate ? 4 : 3) ||
        !std::all_of(by.begin(), by.end(), [](double x) { return std::isfinite(x); }))
        return fail("This is not something a prim can be moved by.");
    const Place at("", path);
    if (!at) return fail(at.why);
    if (const std::string why = lockOf(at.prim); !why.empty()) return fail(why);
    const UsdGeomXformable xform(at.prim);
    const UsdTimeCode time = toTime(t);
    if (!gesture || gGrab.gesture != gesture || gGrab.prim != path || gGrab.tool != name) {
        gGrab = {gesture, path, name, planFor(xform, *tool, time), {}};
        gGrab.last = gGrab.plan.value;
    }
    const Plan& plan = gGrab.plan;
    if (isFlat(plan.outer)) return fail("Something above this prim is scaled to zero.");

    Complaints complaints;
    Transaction change(tool->label + at.prim.GetName().GetString(), gesture);
    Answer answer;
    bool resets = false;
    const Ops ops = xform.GetOrderedXformOps(&resets);
    const bool isThere = std::any_of(ops.begin(), ops.end(), [&](const Op& o) { return o.GetName() == plan.op; });
    UsdAttribute attr = at.prim.GetAttribute(plan.op);
    if (!isThere) {
        UsdEditContext context(gStage, at.target);
        if (!attr) attr = at.prim.CreateAttribute(plan.op, Op::GetValueTypeName(tool->type, tool->precision), false);
        VtTokenArray order;
        if (resets) order.push_back(UsdGeomXformOpTypes->resetXformStack);
        for (const Op& op : ops) order.push_back(op.GetOpName());
        order.insert(order.begin() + plan.index + resets, plan.op);
        if (!attr || !assign(at, xform.CreateXformOpOrderAttr(), VtValue(order), NAN, &answer))
            return fail(complaints.take("USD did not accept a new transform op."));
    }
    gGrab.last = applied(*tool, gGrab, by, step);
    // The op may store floats or halves.
    const VtValue value = castTo(gGrab.last, attr.GetTypeName().GetDefaultValue());
    if (value.IsEmpty() || !assign(at, attr, value, t, &answer))
        return fail(complaints.take("USD did not accept the new transform."));
    change.commit();
    answer.value = plan.op.GetString() + " " + print(attr.GetTypeName(), value);
    return done(answer);
}

/// Splits a matrix into the translate, rotation and scale of ops of these kinds.
/// Fails if there is more to it than that.
static bool split(const GfMatrix4d& m, Op::Type rotation, const GfVec3d& lastAngles, const GfVec3d& lastScale,
                  GfVec3d* angles, GfVec3d* scale) {
    GfMatrix3d turn;
    for (int i = 0; i < 3; ++i) {
        const double length = m.GetRow3(i).GetLength();
        if (length < 1e-12) return false;
        (*scale)[i] = lastScale[i] < 0 ? -length : length;
        turn.SetRow(i, m.GetRow3(i) / (*scale)[i]);
    }
    if (turn.GetDeterminant() < 0) return false;
    for (int i = 0; i < 3; ++i)
        if (std::abs(turn.GetRow(i) * turn.GetRow((i + 1) % 3)) > 1e-5) return false;
    *angles = anglesOf(turn.GetOrthonormalized(false).ExtractRotation(), rotation, lastAngles);
    for (int i = 0; i < 3; ++i) (*angles)[i] = settle((*angles)[i], lastAngles[i], 1e-5);
    for (int i = 0; i < 3; ++i) (*scale)[i] = settle((*scale)[i], lastScale[i], powerBelow(std::abs((*scale)[i])) * 1e-6);
    return true;
}

void keepInPlace(const UsdStageRefPtr& stage, const SdfPath& path, const GfMatrix4d& change, UsdTimeCode time) {
    const UsdGeomXformable prim(stage->GetPrimAtPath(path));
    if (!prim || GfIsClose(change, GfMatrix4d(1), 1e-9)) return;
    bool resets = false;
    const Ops ops = prim.GetOrderedXformOps(&resets);
    if (resets) return;

    // The new values go where the current ones are, so that they have an effect.
    SdfLayerHandle layer = stage->HasLocalLayer(targetLayer()) ? targetLayer() : stage->GetRootLayer();
    for (const auto& spec : prim.GetPrim().GetPrimStack()) {
        const auto props = spec->GetProperties();
        if (!stage->HasLocalLayer(spec->GetLayer()) || std::none_of(props.begin(), props.end(), [](const auto& p) {
                return TfStringStartsWith(p->GetName(), "xformOp");
            })) continue;
        layer = spec->GetLayer();
        break;
    }
    UsdEditContext context(stage, stage->GetEditTargetForLocalLayer(layer));
    auto set = [](const Op& op, const VtValue& v) {
        op.GetAttr().Set(castTo(v, op.GetAttr().GetTypeName().GetDefaultValue()));
    };
    const bool moves = std::any_of(ops.begin(), ops.end(), [](const Op& op) { return op.GetNumTimeSamples() > 0; });
    const TfToken extra = Op::GetOpName(Op::TypeTransform, TfToken("parent"));

    // A matrix can take anything. So can the one that an earlier move has added.
    if (!ops.empty() && ops[0].GetOpType() == Op::TypeTransform && !ops[0].IsInverseOp() &&
        !ops[0].GetNumTimeSamples() && (ops.size() == 1 || ops[0].GetName() == extra))
        return set(ops[0], VtValue(ops[0].GetOpTransform(time) * change));

    // The usual three can change without adding anything.
    const Op* found[3] = {};
    int next = 0;
    bool isUsual = !moves;
    for (const Op& op : ops) {
        const int kind = op.GetOpType() == Op::TypeTranslate ? 0 : op.GetOpType() == Op::TypeScale ? 2
                       : Op::TypeRotateXYZ <= op.GetOpType() && op.GetOpType() <= Op::TypeRotateZYX ? 1 : -1;
        if (kind < next || op.IsInverseOp()) { isUsual = false; break; }
        found[kind] = &op;
        next = kind + 1;
    }
    auto read = [&](int i, double otherwise) {
        VtValue v;
        if (found[i]) found[i]->GetAttr().Get(&v, time);
        return as(v, GfVec3d(otherwise));
    };
    if (isUsual) {
        const Op::Type turning = found[1] ? found[1]->GetOpType() : Op::TypeRotateXYZ;
        GfMatrix4d now(1);
        for (const Op& op : ops) now = op.GetOpTransform(time) * now;
        now *= change;
        const GfVec3d before[] = {read(0, 0), read(1, 0), read(2, 1)};
        GfVec3d after[3] = {now.ExtractTranslation()};
        if (split(now, turning, before[1], before[2], &after[1], &after[2])) {
            const double size = std::max({std::abs(after[0][0]), std::abs(after[0][1]), std::abs(after[0][2]), 1e-3});
            for (int i = 0; i < 3; ++i) after[0][i] = settle(after[0][i], before[0][i], powerBelow(size) * 1e-7);
            Ops order;
            for (int i = 0; i < 3; ++i) {
                if (!found[i] && after[i] == before[i]) continue;
                Op op = found[i] ? *found[i] : prim.AddXformOp(kTools[i].type, kTools[i].precision);
                if (after[i] != before[i]) set(op, VtValue(after[i]));
                order.push_back(op);
            }
            if (order.size() != ops.size()) prim.SetXformOpOrder(order);
            return;
        }
    }
    // Anything else keeps its ops, and gets one more around them.
    Ops order = ops;
    order.insert(order.begin(), prim.AddTransformOp(Op::PrecisionDouble, TfToken("parent")));
    set(order[0], VtValue(change));
    prim.SetXformOpOrder(order);
}
