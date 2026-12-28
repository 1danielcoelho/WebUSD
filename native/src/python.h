// The Python interpreter of the console. Its `pxr` modules are USD's own, and
// work on the same stage and layers as everything else here.
#pragma once

#include "core.h"

/// Starts Python. Its library has to be at /python.zip in the core's file system.
/// Returns what went wrong, or "".
std::string startPython();

/// Runs code as one step to undo. See `run` in native/python/webusd_console.py for
/// what it returns.
/// @param prims the selected ones, the first of which is `prim`.
/// @param edited set to true if layers changed, or which of them edits go to.
std::string runPython(const std::string& code, const std::string& file,
                      const std::vector<std::string>& prims, double time, bool* edited);

/// What a name or a path that was typed so far could become, as JSON.
std::string completePython(const std::string& text);

/// Lets go of the stage and of everything that was assigned to a variable.
void forgetPython();
