// Asset resolver for files that the page hands out.
//
// The page keeps the files and reads the parts that are asked for, so that even
// huge ones never have to fit into memory (src/core/disk.ts). It may first have
// to look for a file, which takes a while. Where the browser can suspend
// WebAssembly (JSPI), USD simply waits for that. Elsewhere, the path is noted as
// a miss, and the page finds the file and opens the stage again.
#include "core.h"

#include "pxr/base/tf/pathUtils.h"
#include "pxr/base/tf/stringUtils.h"
#include "pxr/usd/ar/asset.h"
#include "pxr/usd/ar/defaultResolver.h"
#include "pxr/usd/ar/defineResolver.h"

#include <emscripten/em_js.h>

#include <algorithm>
#include <set>

// Module.disk is only there in the page. The tests put whole files into the
// file system of the core instead.
EM_JS(int, diskOpen, (const char* path), {
    return Module['disk'] ? Module['disk'].open(UTF8ToString(path)) : -1;
});
EM_JS(double, diskSize, (int id), { return Module['disk'].size(id); });
EM_JS(double, diskRead, (int id, void* to, size_t count, double offset), {
    return Module['disk'].read(id, HEAPU8, to >>> 0, count >>> 0, offset);
});
EM_JS(void, diskClose, (int id), { Module['disk'].close(id); });
EM_JS(bool, diskKnows, (const char* path), {
    return !Module['disk'] || Module['disk'].knows(UTF8ToString(path));
});
EM_ASYNC_JS(int, diskFetch, (const char* path), {
    return (await Module['disk'].fetch(UTF8ToString(path))) ? 1 : 0;
});

static std::set<std::string> gMisses;
bool gMayWait = false;
bool gInScript = false;
bool gAssumeFiles = false;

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

static bool isLayer(const std::string& path) {
    const std::string ext = TfStringToLower(TfGetExtension(path));
    return ext == "usd" || ext == "usda" || ext == "usdc" || ext == "usdz";
}

namespace {

/// A file of the page, read piece by piece.
class DiskAsset final : public ArAsset {
public:
    explicit DiskAsset(int id) : _id(id) {}
    ~DiskAsset() override { diskClose(_id); }
    size_t GetSize() const override { return (size_t)diskSize(_id); }
    size_t Read(void* buffer, size_t count, size_t offset) const override {
        return (size_t)diskRead(_id, buffer, count, (double)offset);
    }
    std::shared_ptr<const char> GetBuffer() const override {
        const size_t size = GetSize();
        std::shared_ptr<char> buffer(new char[size], std::default_delete<char[]>());
        return Read(buffer.get(), size, 0) == size ? buffer : nullptr;
    }
    std::pair<FILE*, size_t> GetFileUnsafe() const override { return {nullptr, 0}; }

private:
    int _id;
};

}  // namespace

class WebResolver final : public ArDefaultResolver {
protected:
    std::string _CreateIdentifier(
        const std::string& path, const ArResolvedPath& anchor) const override {
        return ArDefaultResolver::_CreateIdentifier(toPosix(path), anchor);
    }

    ArResolvedPath _Resolve(const std::string& path) const override {
        const std::string p = toPosix(path);
        ArResolvedPath found = ArDefaultResolver::_Resolve(p);
        if (found || p.empty()) return found;
        if (gAssumeFiles && !isLayer(p)) return ArResolvedPath(p);
        if (gMayWait && !diskKnows(p.c_str()) && diskFetch(p.c_str()))
            found = ArDefaultResolver::_Resolve(p);
        if (!found) gMisses.insert(p);
        return found;
    }

    bool _CanWriteAssetToPath(const ArResolvedPath& path, std::string* whyNot) const override {
        if (!gInScript) return ArDefaultResolver::_CanWriteAssetToPath(path, whyNot);
        if (whyNot) *whyNot = "Scripts cannot write to your disk. Save with Ctrl+S or File > Save instead";
        return false;
    }

    std::shared_ptr<ArAsset> _OpenAsset(const ArResolvedPath& path) const override {
        const int id = diskOpen(path.GetPathString().c_str());
        if (id >= 0) return std::make_shared<DiskAsset>(id);
        return ArDefaultResolver::_OpenAsset(path);
    }
};

PXR_NAMESPACE_OPEN_SCOPE
AR_DEFINE_RESOLVER(WebResolver, ArDefaultResolver);
PXR_NAMESPACE_CLOSE_SCOPE
