#include "meta.h"
#include "history.h"
#include "place.h"

#include "pxr/base/plug/registry.h"
#include "pxr/base/tf/stringUtils.h"
#include "pxr/base/vt/dictionary.h"
#include "pxr/usd/sdf/attributeSpec.h"
#include "pxr/usd/sdf/primSpec.h"
#include "pxr/usd/sdf/relationshipSpec.h"
#include "pxr/usd/sdf/schema.h"
#include "pxr/usd/sdf/types.h"
#include "pxr/usd/usd/editContext.h"
#include "pxr/usd/usd/relationship.h"
#include "pxr/usd/usd/schemaRegistry.h"
#include "pxr/usd/usd/typed.h"

#include <algorithm>
#include <set>

// ---------------------------------------------------------------- reading

void eachEntry(const std::string& key, const VtValue& value,
               const std::function<void(const std::string&, const VtValue&)>& f) {
    if (value.IsHolding<VtDictionary>()) {
        const VtDictionary& all = value.UncheckedGet<VtDictionary>();
        // A colon in a name could not be told from the one before it.
        const bool clear = std::none_of(all.begin(), all.end(), [](const auto& e) {
            return e.first.find(':') != std::string::npos;
        });
        if (clear && !all.empty()) {
            for (const auto& [k, v] : all) eachEntry(key + ":" + k, v, f);
            return;
        }
    }
    f(key, value);
}

std::string metaType(const std::string& key, const VtValue& v) {
    // These are part of what a thing is, and USD would not cope with a change.
    static const std::set<std::string> fixed = {
        SdfFieldKeys->TypeName, SdfFieldKeys->Variability, SdfFieldKeys->Specifier,
        SdfFieldKeys->VariantSetNames, SdfFieldKeys->SubLayers};
    if (fixed.count(key)) return "";
    if (v.IsHolding<SdfUnregisteredValue>())
        return v.UncheckedGet<SdfUnregisteredValue>().GetValue().IsHolding<std::string>() ? "raw" : "";
    if (v.IsArrayValued() && v.GetArraySize() > 2000) return "";
    const SdfValueTypeName type = SdfSchema::GetInstance().FindType(v);
    return type ? type.GetAsToken().GetString() : "";
}

std::string metaText(const VtValue& v) {
    if (v.IsHolding<SdfUnregisteredValue>()) {
        const VtValue& inner = v.UncheckedGet<SdfUnregisteredValue>().GetValue();
        if (inner.IsHolding<std::string>()) return inner.UncheckedGet<std::string>();
    } else if (!v.IsHolding<bool>() && !v.IsHolding<double>() && !v.IsHolding<int>()) {
        if (const SdfValueTypeName type = SdfSchema::GetInstance().FindType(v)) return print(type, v);
    }
    return preview(v);
}

/// The two parts of a key: the field, and the entry in its dictionary or "".
static std::pair<TfToken, TfToken> split(const std::string& key) {
    const size_t at = key.find(':');
    return at == std::string::npos ? std::pair(TfToken(key), TfToken())
                                   : std::pair(TfToken(key.substr(0, at)), TfToken(key.substr(at + 1)));
}

static bool has(const SdfLayerHandle& layer, const SdfPath& path, const TfToken& field, const TfToken& entry) {
    return entry.IsEmpty() ? layer->HasField(path, field) : layer->HasFieldDictKey(path, field, entry);
}
bool hasMeta(const SdfSpecHandle& spec, const std::string& key) {
    if (!spec) return false;
    const auto [field, entry] = split(key);
    return has(spec->GetLayer(), spec->GetPath(), field, entry);
}

// ---------------------------------------------------------------- editing

/// Reads the text of a field that no program has declared. USD keeps it as it is.
static bool parseRaw(const std::string& name, const std::string& text, VtValue* out) {
    TfErrorMark mark;
    SdfLayerRefPtr layer = SdfLayer::CreateAnonymous("value.usda");
    const bool read = layer->ImportFromString("#usda 1.0\nover \"x\" (\n    " + name + " = " + text + "\n)\n{\n}\n");
    mark.Clear();
    const SdfPath path("/x");
    if (!read || !layer->HasField(path, TfToken(name))) return false;
    // More fields, or prims, would mean that the text was more than a value.
    if (layer->ListFields(path).size() != 2 || layer->GetRootPrims().size() != 1) return false;
    *out = layer->GetField(path, TfToken(name));
    return true;
}

/// @param like a value of the type that is wanted.
static bool parseLike(const VtValue& like, const std::string& text, VtValue* out) {
    if (like.IsHolding<bool>()) {
        if (text != "true" && text != "false") return false;
        *out = VtValue(text == "true");
        return true;
    }
    const SdfValueTypeName type = SdfSchema::GetInstance().FindType(like);
    if (!type || !parse(type, text, out)) return false;
    const VtValue number = VtValue::Cast<double>(*out);
    return number.IsEmpty() || std::isfinite(number.UncheckedGet<double>());
}

/// What a thing at this path is called.
static const char* kindOf(const SdfPath& path) {
    return path.IsAbsoluteRootPath() ? "a layer" : path.IsPropertyPath() ? "a property" : "a prim";
}

/// Makes sure that the layer has something to put metadata on.
static bool ensureSpec(const Place& at, const std::string& prop, const SdfPath& path) {
    if (at.layer->HasSpec(path)) return true;
    if (prop.empty()) return SdfJustCreatePrimInLayer(at.layer, path);
    if (!at.prim) return false;
    if (const UsdAttribute a = at.prim.GetAttribute(TfToken(prop)))
        return SdfJustCreatePrimAttributeInLayer(at.layer, path, a.GetTypeName(), a.GetVariability(), a.IsCustom());
    const UsdRelationship r = at.prim.GetRelationship(TfToken(prop));
    return r && SdfJustCreatePrimInLayer(at.layer, at.path) &&
           SdfRelationshipSpec::New(at.layer->GetPrimAtPath(at.path), prop, r.IsCustom());
}

static std::string editMetadata(const std::string& id, const std::string& primPath, const std::string& prop,
                                const std::string& key, const std::string& type, const std::string* text,
                                int gesture) {
    const Place at(id, primPath);
    if (!at) return fail(at.why);
    const bool ofStage = at.path.IsAbsoluteRootPath();
    if (at.prim && ofStage && at.layer != gStage->GetRootLayer() && at.layer != gStage->GetSessionLayer())
        return fail("Metadata of the stage can only be set in its root layer.");
    const SdfPath path = prop.empty() ? at.path : at.path.AppendProperty(TfToken(prop));
    const auto [field, entry] = split(key);
    const SdfSchema& schema = SdfSchema::GetInstance();
    VtValue v;
    if (text) {
        if (!SdfPath::IsValidIdentifier(field.GetString()) || (key.back() == ':') || key.find("::") != std::string::npos)
            return fail("“" + key + "” cannot be a name here. Use letters, digits and _, and no digit at the start.");
        VtValue like;
        const bool isKnown = schema.IsRegistered(field, &like);
        if (isKnown && !schema.IsValidFieldForSpec(field, path.IsAbsoluteRootPath() ? SdfSpecTypePseudoRoot
                : !path.IsPropertyPath() ? SdfSpecTypePrim
                : (at.prim ? bool(at.prim.GetRelationship(TfToken(prop))) : bool(at.layer->GetRelationshipAtPath(path)))
                    ? SdfSpecTypeRelationship : SdfSpecTypeAttribute))
            return fail(field.GetString() + " is not something that " + kindOf(path) + " can have.");
        if (!entry.IsEmpty()) {
            if (!like.IsHolding<VtDictionary>()) return fail(field.GetString() + " has no entries of its own.");
            const SdfValueTypeName name = schema.FindType(type);
            if (!name) return fail("There is no type called " + type + ".");
            if (!parse(name, *text, &v)) return fail("This is not a valid " + type + ".");
            if (at.layer->GetFieldDictValueByKey(path, field, entry).IsHolding<VtDictionary>())
                return fail(entry.GetString() + " already has entries of its own.");
            for (size_t colon = entry.GetString().find(':'); colon != std::string::npos; colon = entry.GetString().find(':', colon + 1)) {
                const std::string group = entry.GetString().substr(0, colon);
                const VtValue there = at.layer->GetFieldDictValueByKey(path, field, TfToken(group));
                if (!there.IsEmpty() && !there.IsHolding<VtDictionary>())
                    return fail(group + " is a value, so it cannot have entries.");
            }
        } else if (!isKnown) {
            if (!parseRaw(key, *text, &v))
                return fail("USD cannot read this. It has to look like in a .usda file: \"text\", 1.5, (1, 2, 3) or { string a = \"b\" }.");
        } else if (!parseLike(like, *text, &v)) {
            return fail("This is not a valid " + key + ".");
        }
    }
    const std::string of = ofStage ? at.layer->GetDisplayName() : prop.empty() ? at.path.GetName() : at.path.GetName() + "." + prop;
    Complaints complaints;
    Transaction step((text ? "Set " : "Remove ") + key + (ofStage ? " of " : " on ") + of, gesture);
    if (text && !ensureSpec(at, prop, path)) return fail(complaints.take("The layer has no such thing."));
    if (!text && !has(at.layer, path, field, entry)) return fail("The layer says nothing about this.");
    if (entry.IsEmpty()) {
        if (text) at.layer->SetField(path, field, v);
        else at.layer->EraseField(path, field);
    } else if (text) {
        at.layer->SetFieldDictValueByKey(path, field, entry, v);
    } else {
        at.layer->EraseFieldDictValueByKey(path, field, entry);
        // Dictionaries that are left empty go as well.
        for (std::string up = entry; ; ) {
            const size_t colon = up.rfind(':');
            up = colon == std::string::npos ? "" : up.substr(0, colon);
            const VtValue left = up.empty() ? at.layer->GetField(path, field)
                                            : at.layer->GetFieldDictValueByKey(path, field, TfToken(up));
            if (!left.IsHolding<VtDictionary>() || !left.UncheckedGet<VtDictionary>().empty()) break;
            if (up.empty()) { at.layer->EraseField(path, field); break; }
            at.layer->EraseFieldDictValueByKey(path, field, TfToken(up));
        }
    }
    if (!complaints.mark.IsClean()) return fail(complaints.take(""));
    step.commit();
    const UsdPrim prim = at.prim && text ? gStage->GetPrimAtPath(SdfPath(primPath)) : UsdPrim();
    if (!prim) return done();
    if (prop.empty()) return done({winnerOver(at.layer, prim, [&](const auto& s) { return hasMeta(s, key); })});
    Answer answer;
    for (const auto& s : prim.GetProperty(TfToken(prop)).GetPropertyStack())
        if (hasMeta(s, key)) {
            if (s->GetLayer() != at.layer) answer.winner = s->GetLayer();
            break;
        }
    return done(answer);
}
std::string setMetadata(const std::string& id, const std::string& prim, const std::string& prop,
                        const std::string& key, const std::string& type, const std::string& text, int gesture) {
    return editMetadata(id, prim, prop, key, type, &text, gesture);
}
std::string removeMetadata(const std::string& id, const std::string& prim, const std::string& prop,
                           const std::string& key) {
    return editMetadata(id, prim, prop, key, "", nullptr, 0);
}

std::string addProperty(const std::string& id, const std::string& primPath, const std::string& name,
                        const std::string& typeName, bool isUniform, const std::string& text) {
    const Place at(id, primPath);
    if (!at) return fail(at.why);
    if (at.path.IsAbsoluteRootPath()) return fail("Only prims have properties.");
    if (!SdfPath::IsValidNamespacedIdentifier(name))
        return fail("“" + name + "” cannot be the name of a property. Use letters, digits and _, with a colon between groups, as in primvars:st.");
    const SdfPath path = at.path.AppendProperty(TfToken(name));
    if (at.prim ? at.prim.HasProperty(TfToken(name)) : at.layer->HasSpec(path))
        return fail(at.path.GetName() + " already has a property called " + name + ".");
    const bool isRelationship = typeName == "relationship";
    const SdfValueTypeName type = isRelationship ? SdfValueTypeName() : SdfSchema::GetInstance().FindType(typeName);
    if (!isRelationship && !type) return fail("There is no type called " + typeName + ".");
    VtValue v;
    if (type && !text.empty() && !parse(type, text, &v)) return fail("This is not a valid " + typeName + ".");
    // By convention, properties that a schema has an opinion about are not custom.
    static const char* const known[] = {"primvars:", "inputs:", "outputs:", "xformOp:"};
    const bool isCustom = std::none_of(std::begin(known), std::end(known), [&](const char* p) { return TfStringStartsWith(name, p); });
    const SdfVariability variability = isUniform ? SdfVariabilityUniform : SdfVariabilityVarying;

    Complaints complaints;
    Transaction step("Add " + name + " to " + at.path.GetName());
    bool ok;
    if (at.prim) {
        UsdEditContext context(gStage, at.target);
        if (isRelationship) ok = bool(at.prim.CreateRelationship(TfToken(name), isCustom));
        else {
            const UsdAttribute a = at.prim.CreateAttribute(TfToken(name), type, isCustom, variability);
            ok = a && (v.IsEmpty() || a.Set(v));
        }
    } else {
        const SdfPrimSpecHandle prim = at.layer->GetPrimAtPath(at.path);
        if (!prim) return fail("The layer has no such prim.");
        if (isRelationship) ok = bool(SdfRelationshipSpec::New(prim, name, isCustom));
        else {
            const auto a = SdfAttributeSpec::New(prim, name, type, variability, isCustom);
            ok = a && (v.IsEmpty() || a->SetDefaultValue(v));
        }
    }
    if (!ok || !complaints.mark.IsClean()) return fail(complaints.take("USD could not add this."));
    step.commit();
    return done();
}

// ---------------------------------------------------------------- types

std::string typeNames() {
    Json j;
    j.beginObj().key("values").beginArr();
    std::set<std::string> values;
    for (const SdfValueTypeName& t : SdfSchema::GetInstance().GetAllTypes())
        if (t.IsScalar()) values.insert(t.GetAsToken().GetString());
    for (const auto& t : values) j.val(t);
    j.endArr().key("prims").beginArr();
    std::set<TfType> types;
    PlugRegistry::GetAllDerivedTypes(TfType::Find<UsdTyped>(), &types);
    std::set<std::string> prims;
    for (const TfType& t : types)
        if (UsdSchemaRegistry::IsConcrete(t)) prims.insert(UsdSchemaRegistry::GetSchemaTypeName(t).GetString());
    for (const auto& t : prims) j.val(t);
    j.endArr().endObj();
    return j.out;
}
