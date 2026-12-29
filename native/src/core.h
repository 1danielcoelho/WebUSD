// Shared helpers of the WebUSD core: the open stage and a small JSON writer.
#pragma once

#include "pxr/pxr.h"
#include "pxr/base/tf/token.h"
#include "pxr/base/vt/value.h"
#include "pxr/usd/usd/stage.h"
#include "pxr/usd/usd/timeCode.h"

#include <cmath>
#include <string>
#include <vector>

PXR_NAMESPACE_USING_DIRECTIVE

/// Appends JSON to a string. Commas are handled; callers balance the brackets.
class Json {
public:
    Json& beginObj() { comma(); out += '{'; fresh = true; return *this; }
    Json& endObj() { out += '}'; fresh = false; return *this; }
    Json& beginArr() { comma(); out += '['; fresh = true; return *this; }
    Json& endArr() { out += ']'; fresh = false; return *this; }

    Json& key(const std::string& k) {
        comma(); quote(k); out += ':'; fresh = true; return *this;
    }
    Json& val(const std::string& s) { comma(); quote(s); return *this; }
    Json& val(const char* s) { return val(std::string(s)); }
    Json& val(const TfToken& t) { return val(t.GetString()); }
    Json& val(bool b) { comma(); out += b ? "true" : "false"; return *this; }
    Json& val(int i) { comma(); out += std::to_string(i); return *this; }
    Json& val(size_t i) { comma(); out += std::to_string(i); return *this; }
    Json& val(double d) {
        comma();
        if (!std::isfinite(d)) { out += "null"; return *this; }
        char buf[32];
        snprintf(buf, sizeof buf, "%.9g", d);
        out += buf;
        return *this;
    }
    template <class T> Json& kv(const std::string& k, const T& v) {
        key(k); return val(v);
    }

    std::string out;

private:
    void comma() { if (!fresh) out += ','; fresh = false; }
    void quote(const std::string& s);
    bool fresh = true;
};

/// The one open stage. Null until openStage() succeeds.
extern UsdStageRefPtr gStage;

/// Maps the page's time to a time code; NaN stands for the default time.
inline UsdTimeCode toTime(double t) {
    return std::isnan(t) ? UsdTimeCode::Default() : UsdTimeCode(t);
}

/// Short, human-readable form of a value. Long arrays are cut after a few items.
std::string preview(const VtValue& value, size_t maxItems = 12);

/// Identifier or path an asset-valued attribute points at, anchored to the
/// layer that authored it. Not resolved, so it is set for missing files too.
std::string assetPathOf(const UsdAttribute& attr, UsdTimeCode time);

/// Set while a call may wait for the page to find a file.
extern bool gMayWait;

/// Set while a script runs. Its files would only end up in memory, so it may not write any.
extern bool gInScript;

/// Set while files other than layers count as found. Only the page knows about those.
extern bool gAssumeFiles;

/// Takes the paths USD asked for and did not find since the last call.
std::vector<std::string> takeMisses();
