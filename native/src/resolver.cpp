// Asset resolver for a file system that is filled in on demand.
//
// USD asks for files synchronously, while the browser hands them out
// asynchronously. So a path that is not in the in-memory file system yet is
// only noted here. The page then fetches it and opens the stage again.
#include "core.h"

#include "pxr/base/tf/pathUtils.h"
#include "pxr/usd/ar/defaultResolver.h"
#include "pxr/usd/ar/defineResolver.h"

#include <algorithm>
#include <set>

static std::set<std::string> gMisses;

std::vector<std::string> takeMisses() {
    std::vector<std::string> out(gMisses.begin(), gMisses.end());
    gMisses.clear();
    return out;
}

/// Turns Windows-style and file: paths into the POSIX form used in here:
/// "F:\a\b.usd" becomes "/F:/a/b.usd".
static std::string toPosix(std::string p) {
    std::replace(p.begin(), p.end(), '\\', '/');
    if (p.rfind("file:", 0) == 0) {
        p.erase(0, 5);
        while (p.rfind("//", 0) == 0) p.erase(0, 1);
    }
    if (p.size() > 2 && isalpha((unsigned char)p[0]) && p[1] == ':' && p[2] == '/')
        p.insert(0, "/");
    return p;
}

class WebResolver final : public ArDefaultResolver {
protected:
    std::string _CreateIdentifier(
        const std::string& path, const ArResolvedPath& anchor) const override {
        return ArDefaultResolver::_CreateIdentifier(toPosix(path), anchor);
    }

    ArResolvedPath _Resolve(const std::string& path) const override {
        const std::string p = toPosix(path);
        ArResolvedPath found = ArDefaultResolver::_Resolve(p);
        if (!found && !p.empty()) gMisses.insert(p);
        return found;
    }
};

PXR_NAMESPACE_OPEN_SCOPE
AR_DEFINE_RESOLVER(WebResolver, ArDefaultResolver);
PXR_NAMESPACE_CLOSE_SCOPE
