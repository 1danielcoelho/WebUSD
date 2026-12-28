// Calls the C functions of Python's modules with as many arguments as they take. Python
// does that in a detour through JavaScript, but no file can be waited for across that.
#include <stddef.h>

typedef void* (*Three)(void*, void*, void*);
typedef void* (*Two)(void*, void*);
typedef void* (*One)(void*);
typedef void* (*None)(void);

static void* call(int* success, void* function, void* a, void* b, void* c) {
#define IS(type) __builtin_wasm_test_function_pointer_signature((type)function)
    *success = 1;
    if (IS(Three)) return ((Three)function)(a, b, c);
    if (IS(Two)) return ((Two)function)(a, b);
    if (IS(One)) return ((One)function)(a);
    if (IS(None)) return ((None)function)();
    *success = 0;
    return NULL;
}

extern char _PyRuntime[];
extern const int _PyEM_EMSCRIPTEN_TRAMPOLINE_OFFSET;

void callWithoutJavaScript(void) { *(void**)(_PyRuntime + _PyEM_EMSCRIPTEN_TRAMPOLINE_OFFSET) = (void*)call; }
