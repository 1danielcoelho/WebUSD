#include "python.h"
#include "history.h"
#include "place.h"

#include "pxr/base/tf/pyInterpreter.h"
#include "pxr/base/tf/pyLock.h"
#include "pxr/base/tf/pyUtils.h"
#include "pxr/external/boost/python.hpp"
#include "pxr/usd/usd/editTarget.h"

namespace py = pxr_boost::python;

#define MODULES(DO) DO(Ar, ar) DO(Gf, gf) DO(Kind, kind) DO(Pcp, pcp) DO(Plug, plug) DO(Sdf, sdf) \
    DO(Sdr, sdr) DO(Tf, tf) DO(Trace, trace) DO(Ts, ts) DO(Usd, usd) DO(UsdGeom, usdGeom) \
    DO(UsdHydra, usdHydra) DO(UsdLod, usdLod) DO(UsdLux, usdLux) DO(UsdMedia, usdMedia) \
    DO(UsdPhysics, usdPhysics) DO(UsdProc, usdProc) DO(UsdProfiles, usdProfiles) \
    DO(UsdRender, usdRender) DO(UsdRi, usdRi) DO(UsdSemantics, usdSemantics) DO(UsdShade, usdShade) \
    DO(UsdSkel, usdSkel) DO(UsdUI, usdUI) DO(UsdUtils, usdUtils) DO(UsdVol, usdVol) DO(Vt, vt) \
    DO(Work, work)
#define DECLARE(Name, lib) extern "C" PyObject* PyInit__##lib();
MODULES(DECLARE)

extern "C" void callWithoutJavaScript();

/// The module webusd_console. Null until Python was started.
static PyObject* gConsole = nullptr;

std::string startPython() {
    if (gConsole) return "";
    // These would be shared libraries elsewhere.
#define ADD(Name, lib) PyImport_AppendInittab("pxr." #Name "._" #lib, &PyInit__##lib);
    MODULES(ADD)
    callWithoutJavaScript();
    PyConfig config;
    PyConfig_InitIsolatedConfig(&config);
    config.install_signal_handlers = 0;
    config.write_bytecode = 0;
    config.site_import = 0;
    config.module_search_paths_set = 1;
    PyConfig_SetString(&config, &config.program_name, L"python");
    PyConfig_SetString(&config, &config.home, L"/");
    PyWideStringList_Append(&config.module_search_paths, L"/python.zip");
    const PyStatus status = Py_InitializeFromConfig(&config);
    PyConfig_Clear(&config);
    if (PyStatus_Exception(status)) return status.err_msg ? status.err_msg : "Python did not start";
    PyEval_SaveThread();
    // Notices the interpreter from above, and loads the modules.
    TfPyInitialize();
    TfPyLock lock;
    gConsole = PyImport_ImportModule("webusd_console");
    if (gConsole) return "";
    PyObject* error = PyErr_GetRaisedException();
    PyObject* text = PyObject_Str(error);
    const std::string why = text ? PyUnicode_AsUTF8(text) : "Python did not start";
    Py_XDECREF(text);
    Py_XDECREF(error);
    return why;
}

std::string runPython(const std::string& code, const std::string& file,
                      const std::vector<std::string>& prims, double time, bool* edited) {
    TfPyLock lock;
    // Scripts edit the layer with the pencil, and may pick another one.
    const SdfLayerHandle target = targetLayer();
    const bool local = target && gStage->HasLocalLayer(target);
    if (local) gStage->SetEditTarget(gStage->GetEditTargetForLocalLayer(target));
    const SdfLayerHandle before = gStage->GetEditTarget().GetLayer();

    Transaction step(file.empty() ? "Run " + code.substr(0, std::min(code.find('\n'), size_t(60)))
                                  : "Run " + file);
    std::string out = "null";
    try {
        py::list selected;
        for (const std::string& p : prims) selected.append(gStage->GetPrimAtPath(SdfPath(p)));
        const py::object console{py::handle<>(py::borrowed(gConsole))};
        out = py::extract<std::string>(
            console.attr("run")(code, file, gStage, selected, std::isnan(time) ? UsdTimeCode::Default() : UsdTimeCode(time),
                                local || !target ? "" : target->GetDisplayName()));
    } catch (const py::error_already_set&) {
        PyErr_Print();
    }
    *edited = !step.layers().empty();
    step.commit();
    const SdfLayerHandle after = gStage->GetEditTarget().GetLayer();
    if (after && after != before) {
        setTarget(after->GetIdentifier());
        *edited = true;
    }
    return out;
}

std::string completePython(const std::string& text) {
    TfPyLock lock;
    try {
        const py::object console{py::handle<>(py::borrowed(gConsole))};
        return py::extract<std::string>(console.attr("complete")(text, gStage));
    } catch (const py::error_already_set&) {
        PyErr_Clear();
        return "[]";
    }
}

void forgetPython() {
    if (!gConsole) return;
    TfPyLock lock;
    PyObject* r = PyObject_CallMethod(gConsole, "forget", nullptr);
    if (!r) PyErr_Clear();
    Py_XDECREF(r);
}
